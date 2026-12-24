// Bölüm 6: oturumdaki kullanıcı. K4: 6.1, 6.2, 6.3, 6.4, 6.6; K6: 6.5 (tercihler, şehir listesi);
// K8: 6.7 (hesap silme). 6.8 (rozetler) routes/social.ts'te (K7).
import {
  ACCEPTANCE_DOCUMENTS,
  changePasswordRequestSchema,
  findCity,
  legalAcceptancesRequestSchema,
  locationConsentRequestSchema,
  meAccountDeletionRequestSchema,
  updateMeRequestSchema,
  updatePreferencesRequestSchema,
  type LocationConsentResponse,
  type MeResponse,
  type PreferencesResponse,
} from '@kombin/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { deleteAccountTx } from '../account/deletion.ts';
import { advisoryXactLock } from '../auth/codes.ts';
import { buildMe, locationConsentOf } from '../auth/me.ts';
import type { AuthSession } from '../auth/session.ts';
import type { AppContext } from '../context.ts';
import { ApiError, parseOrThrow, rateLimitedError } from '../errors.ts';
import { LEGAL_DOCUMENT_VERSIONS, LOCATION_CONSENT_TEXT_VERSION } from '../legal/documents.ts';
import { withTx } from '../lib/tx.ts';
import { RULES } from '../rate-limit/rules.ts';

function sessionOf(request: FastifyRequest): AuthSession {
  if (!request.auth) throw new ApiError('UNAUTHORIZED');
  return request.auth;
}

export async function meRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const meOrUnauthorized = async (userId: string): Promise<MeResponse> => {
    const me = await buildMe(ctx.prisma, userId);
    if (!me) throw new ApiError('UNAUTHORIZED');
    return { me };
  };

  app.get('/me', { config: { auth: 'session' } }, async (request) =>
    meOrUnauthorized(sessionOf(request).userId),
  );

  app.patch('/me', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const body = parseOrThrow(updateMeRequestSchema, request.body);
    if (await ctx.bannedWords.isBanned(body.displayName)) {
      throw new ApiError('BANNED_CONTENT', { field: 'displayName' });
    }
    await ctx.prisma.user.update({
      where: { id: userId },
      data: { displayName: body.displayName, updatedAt: ctx.clock.now() },
    });
    return meOrUnauthorized(userId);
  });

  /**
   * Mevcut şifre denetimi (6.3, 6.7 ortak): saatte 10 yanlış şifre → `429`. Yer denetimden ÖNCE
   * koşullu ayrılır (K4 inceleme Ö-1): eşzamanlı tahminler saatte 10'u aşamaz. Doğru şifrede (veya
   * hata atılırsa) yer geri verilir; sayaç yalnız yanlış şifreleri sayar.
   */
  const assertCurrentPassword = async (userId: string, password: string): Promise<void> => {
    const slot = await ctx.limiter.reserve(RULES.passwordCheckUserHour, userId);
    if (!slot.allowed) {
      await ctx.limiter.recordRejection(RULES.passwordCheckUserHour.name);
      throw rateLimitedError(slot.retryAfterSeconds);
    }
    let passwordOk: boolean;
    try {
      const user = await ctx.prisma.user.findUnique({
        where: { id: userId },
        select: { passwordHash: true },
      });
      if (!user) throw new ApiError('UNAUTHORIZED');
      passwordOk = await ctx.passwords.verify(user.passwordHash, password);
    } catch (err) {
      await slot.release();
      throw err;
    }
    if (!passwordOk) throw new ApiError('WRONG_PASSWORD');
    await slot.release();
  };

  // 6.3: bu oturum açık kalır, diğerleri silinir. Saatte 10 yanlış mevcut şifre → 429.
  app.put('/me/password', { config: { auth: 'session' } }, async (request, reply) => {
    const { userId, sessionId } = sessionOf(request);
    const body = parseOrThrow(changePasswordRequestSchema, request.body);
    await assertCurrentPassword(userId, body.currentPassword);
    const passwordHash = await ctx.passwords.hash(body.newPassword);
    await withTx(ctx.prisma, async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash, updatedAt: ctx.clock.now() },
      });
      await tx.session.deleteMany({ where: { userId, id: { not: sessionId } } });
    });
    return reply.code(204).send();
  });

  // 6.4: gönderilen her belge güncel sürümde olmalı; aynı sürüm ikinci kez yazılmaz.
  app.post('/me/legal-acceptances', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const body = parseOrThrow(legalAcceptancesRequestSchema, request.body);
    const accepted = ACCEPTANCE_DOCUMENTS.flatMap((doc) => {
      const version = body.accepted[doc];
      return version === undefined ? [] : [{ document: doc, version }];
    });
    if (accepted.some((a) => a.version !== LEGAL_DOCUMENT_VERSIONS[a.document])) {
      throw new ApiError('LEGAL_VERSION_MISMATCH');
    }
    if (accepted.length > 0) {
      const now = ctx.clock.now();
      await ctx.prisma.legalAcceptance.createMany({
        data: accepted.map((a) => ({ userId, ...a, acceptedAt: now })),
        skipDuplicates: true,
      });
    }
    return meOrUnauthorized(userId);
  });

  // 6.5: gönderilmeyen alan değişmez; `cityId`/`lastActivity` için `null` = sil; `avatarId` `null`
  // kabul edilmez (zod). Şehir listede değilse veritabanına gitmeden `422 UNKNOWN_CITY` (K1 K-6).
  app.patch('/me/preferences', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const body = parseOrThrow(updatePreferencesRequestSchema, request.body);
    if (body.cityId !== undefined && body.cityId !== null && !findCity(body.cityId)) {
      throw new ApiError('UNKNOWN_CITY');
    }
    const data = {
      ...(body.cityId === undefined ? {} : { cityId: body.cityId }),
      ...(body.lastActivity === undefined ? {} : { lastActivity: body.lastActivity }),
      ...(body.avatarId === undefined ? {} : { avatarId: body.avatarId }),
    };
    const row = await ctx.prisma.userPreference.upsert({
      where: { userId },
      create: { userId, ...data, updatedAt: ctx.clock.now() },
      update: { ...data, updatedAt: ctx.clock.now() },
    });
    return {
      preferences: {
        cityId: row.cityId,
        lastActivity: row.lastActivity,
        avatarId: row.avatarId,
      },
    } satisfies PreferencesResponse;
  });

  // 6.6: son durumla aynıysa olay yazılmaz. GRANTED yalnız güncel sürümle (görülmemiş metne rıza
  // kaydedilmez). WITHDRAWN 1..güncel her sürümü kabul eder (sözleşme rev. 1.12.6, Y1f K-4: rıza her
  // zaman geri alınabilmeli, KVKK md. 5; eski metni görmüş istemci de geri alabilir). Güncelden büyük
  // sürüm yine 409 (rev. 1.9.2, K4 K-1: olay kaydına keyfi değer yazılmaz).
  app.put('/me/location-consent', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const body = parseOrThrow(locationConsentRequestSchema, request.body);
    const versionOk =
      body.action === 'GRANTED'
        ? body.textVersion === LOCATION_CONSENT_TEXT_VERSION
        : body.textVersion >= 1 && body.textVersion <= LOCATION_CONSENT_TEXT_VERSION;
    if (!versionOk) {
      throw new ApiError('LEGAL_VERSION_MISMATCH');
    }
    // K6 inceleme K-1: son olay `created_at DESC, id DESC` ile okunur; `id` rastgele olduğu için aynı
    // milisaniyedeki iki olayın sırası belirsizdi ve eşzamanlı iki istek aynı "son durumu" okuyup ikisi
    // de yazabiliyordu. Kullanıcı başına advisory kilitle oku-yaz sıraya girer; yeni olayın anı son
    // olaydan en az 1 ms sonradır (saat geri gitse de), böylece son olay her zaman tekildir. Şema değişmez.
    const locationConsent = await withTx(ctx.prisma, async (tx) => {
      await advisoryXactLock(tx, `kombin:location-consent:${userId}`);
      const current = await locationConsentOf(tx, userId);
      // GRANTED: durum veya sürüm değiştiyse yazılır (eski sürüme rıza → güncel sürüme rıza).
      // WITHDRAWN: zaten geri alınmışsa sürümü farklı olsa da yazılmaz.
      const changed =
        current.status !== body.action ||
        (body.action === 'GRANTED' && current.textVersion !== body.textVersion);
      if (changed) {
        const now = ctx.clock.now().getTime();
        const last = current.updatedAt === null ? -Infinity : Date.parse(current.updatedAt);
        await tx.locationConsentEvent.create({
          data: {
            userId,
            action: body.action,
            textVersion: body.textVersion,
            createdAt: new Date(Math.max(now, last + 1)),
          },
        });
        return locationConsentOf(tx, userId);
      }
      return current;
    });
    return { locationConsent } satisfies LocationConsentResponse;
  });

  // 6.7: şifreyle onaylı hesap silme (yasal kabul bekleyen dahil; sürüm kontrolünden muaf). Yanlış
  // şifre `400 WRONG_PASSWORD` (6.3 ile ortak saatlik sayaç). Silme şema bölüm 5'in tek transaction'ı.
  app.post('/me/account-deletion', { config: { auth: 'session' } }, async (request, reply) => {
    const { userId } = sessionOf(request);
    const body = parseOrThrow(meAccountDeletionRequestSchema, request.body);
    await assertCurrentPassword(userId, body.password);
    await withTx(ctx.prisma, (tx) => deleteAccountTx(tx, ctx.config, userId, ctx.clock.now()));
    return reply.code(204).send();
  });
}
