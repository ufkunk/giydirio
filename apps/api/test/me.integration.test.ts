// K4 oturumdaki kullanıcı uçları (sözleşme 6.1-6.4, 6.6), oturum doğrulaması (1.2) ve yasal kabul
// kapısı (1.4) gerçek Postgres ile.
import { meResponseSchema } from '@kombin/contract';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import { LEGAL_DOCUMENT_VERSIONS } from '../src/legal/documents.ts';
import { DAY_MS, HOUR_MS } from '../src/lib/clock.ts';
import { sessionTokenHash } from '../src/lib/tokens.ts';
import {
  PASSWORD,
  authed,
  buildAuthApp,
  post,
  registerAndVerify,
  type AuthHarness,
} from './auth-helpers.ts';
import { K4_TABLES, createTestPrisma, describeDb, truncate } from './helpers.ts';

describeDb('oturumdaki kullanıcı (Postgres, K4)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K4_TABLES);
    h = await buildAuthApp(prisma);
  });
  afterEach(async () => {
    await h.app.close();
  });

  describe('oturum (1.2)', () => {
    it('401: jeton yok, bozuk, bilinmeyen, süresi dolmuş; askıdaki hesabın jetonu', async () => {
      const { token, userId } = await registerAndVerify(h);
      const none = await h.app.inject({ method: 'GET', url: '/api/v1/me' });
      expect(none.statusCode).toBe(401);
      expect(none.json().error.code).toBe('UNAUTHORIZED');
      expect((await authed(h.app, 'GET', '/api/v1/me', 'kisa')).statusCode).toBe(401);
      expect((await authed(h.app, 'GET', '/api/v1/me', 'A'.repeat(43))).statusCode).toBe(401);
      expect((await authed(h.app, 'GET', '/api/v1/me', token)).statusCode).toBe(200);

      await prisma.user.update({ where: { id: userId }, data: { suspendedAt: h.clock.now() } });
      expect((await authed(h.app, 'GET', '/api/v1/me', token)).statusCode).toBe(401);
      await prisma.user.update({ where: { id: userId }, data: { suspendedAt: null } });

      h.clock.advance(91 * DAY_MS);
      expect((await authed(h.app, 'GET', '/api/v1/me', token)).statusCode).toBe(401);
    });

    it('kayan süre: son kullanım saatte en çok bir kez yazılır, bitiş 90 gün ileri kayar', async () => {
      const { token } = await registerAndVerify(h);
      const session = () =>
        prisma.session.findFirstOrThrow({ where: { tokenHash: sessionTokenHash(token) } });
      const created = await session();
      h.clock.advance(30 * 60 * 1000);
      await authed(h.app, 'GET', '/api/v1/me', token);
      expect((await session()).lastUsedAt).toEqual(created.lastUsedAt);
      h.clock.advance(31 * 60 * 1000);
      await authed(h.app, 'GET', '/api/v1/me', token);
      const touched = await session();
      expect(touched.lastUsedAt.getTime()).toBe(h.clock.now().getTime());
      expect(touched.expiresAt.getTime()).toBe(h.clock.now().getTime() + 90 * DAY_MS);
    });

    it('geçersiz jetonlu istek IP sınırına sayılır (60/dk → 429)', async () => {
      const ip = '192.0.2.77';
      let last = 0;
      for (let i = 0; i < 61; i++) {
        const r = await h.app.inject({
          method: 'GET',
          url: '/api/v1/me',
          headers: { authorization: `Bearer ${'B'.repeat(43)}`, 'x-forwarded-for': ip },
        });
        last = r.statusCode;
      }
      expect(last).toBe(429);
    });

    it('kullanıcı genel sayacı: dakikada 600 → 429', async () => {
      const { token } = await registerAndVerify(h);
      let status = 0;
      for (let i = 0; i < 601; i++) {
        status = (await authed(h.app, 'PUT', '/api/v1/me/location-consent', token, {})).statusCode;
      }
      expect(status).toBe(429);
    });
  });

  describe('6.1 GET /me ve yasal kabul kapısı (1.4)', () => {
    it('200 strict Me; bekleyen kabulde GET /me açık, PATCH /me 403; 6.4 sonrası açılır', async () => {
      const { token, userId } = await registerAndVerify(h);
      const me = await authed(h.app, 'GET', '/api/v1/me', token);
      expect(me.statusCode).toBe(200);
      expect(meResponseSchema.parse(me.json()).me.legal).toEqual({
        pendingDocuments: [],
        firstAcceptance: false,
      });

      await prisma.legalAcceptance.deleteMany({ where: { userId } });
      const pending = await authed(h.app, 'GET', '/api/v1/me', token);
      expect(pending.json().me.legal).toEqual({
        pendingDocuments: ['TERMS_OF_USE', 'COMMUNITY_GUIDELINES'],
        firstAcceptance: true,
      });
      const blocked = await authed(h.app, 'PATCH', '/api/v1/me', token, { displayName: 'Yeni Ad' });
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json().error.code).toBe('LEGAL_ACCEPTANCE_REQUIRED');

      const mismatch = await authed(h.app, 'POST', '/api/v1/me/legal-acceptances', token, {
        accepted: { TERMS_OF_USE: 2, COMMUNITY_GUIDELINES: 1 },
      });
      expect(mismatch.statusCode).toBe(409);
      const withBirth = await authed(h.app, 'POST', '/api/v1/me/legal-acceptances', token, {
        accepted: { TERMS_OF_USE: 1, COMMUNITY_GUIDELINES: 1 },
        birthDate: '2001-01-01',
      });
      expect(withBirth.statusCode).toBe(400);

      const ok = await authed(h.app, 'POST', '/api/v1/me/legal-acceptances', token, {
        accepted: { TERMS_OF_USE: 1, COMMUNITY_GUIDELINES: 1 },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().me.legal).toEqual({ pendingDocuments: [], firstAcceptance: false });
      // Aynı sürüm ikinci kez yazılmaz.
      await authed(h.app, 'POST', '/api/v1/me/legal-acceptances', token, {
        accepted: { TERMS_OF_USE: 1 },
      });
      expect(await prisma.legalAcceptance.count({ where: { userId } })).toBe(2);
      expect(
        (await authed(h.app, 'PATCH', '/api/v1/me', token, { displayName: 'Yeni Ad' })).statusCode,
      ).toBe(200);
    });

    it('6.4 boş `accepted: {}` → 200, hiçbir şey yazılmaz; bekleyen belge bekleyen kalır', async () => {
      const { token, userId } = await registerAndVerify(h);
      const none = await authed(h.app, 'POST', '/api/v1/me/legal-acceptances', token, {
        accepted: {},
      });
      expect(none.statusCode).toBe(200);
      expect(none.json().me.legal).toEqual({ pendingDocuments: [], firstAcceptance: false });
      expect(await prisma.legalAcceptance.count({ where: { userId } })).toBe(2);

      await prisma.legalAcceptance.deleteMany({ where: { userId } });
      const pending = await authed(h.app, 'POST', '/api/v1/me/legal-acceptances', token, {
        accepted: {},
      });
      expect(pending.statusCode).toBe(200);
      expect(pending.json().me.legal).toEqual({
        pendingDocuments: ['TERMS_OF_USE', 'COMMUNITY_GUIDELINES'],
        firstAcceptance: true,
      });
      expect(await prisma.legalAcceptance.count({ where: { userId } })).toBe(0);
    });

    it('6.1 (b) sürüm artırımı: bekleyen belge dolu, firstAcceptance false; yeni sürüm kabulü açar', async () => {
      const { token, userId } = await registerAndVerify(h);
      // Sürüm sabiti test süresince artırılır (kodda tek kaynak: LEGAL_DOCUMENT_VERSIONS).
      const versions = LEGAL_DOCUMENT_VERSIONS as Record<string, number>;
      const original = versions.TERMS_OF_USE!;
      versions.TERMS_OF_USE = original + 1;
      try {
        const me = await authed(h.app, 'GET', '/api/v1/me', token);
        expect(me.json().me.legal).toEqual({
          pendingDocuments: ['TERMS_OF_USE'],
          firstAcceptance: false,
        });
        const blocked = await authed(h.app, 'PATCH', '/api/v1/me', token, { displayName: 'Ad' });
        expect(blocked.json().error.code).toBe('LEGAL_ACCEPTANCE_REQUIRED');
        const old = await authed(h.app, 'POST', '/api/v1/me/legal-acceptances', token, {
          accepted: { TERMS_OF_USE: original },
        });
        expect(old.statusCode).toBe(409);
        const ok = await authed(h.app, 'POST', '/api/v1/me/legal-acceptances', token, {
          accepted: { TERMS_OF_USE: original + 1 },
        });
        expect(ok.statusCode).toBe(200);
        expect(ok.json().me.legal).toEqual({ pendingDocuments: [], firstAcceptance: false });
        expect(await prisma.legalAcceptance.count({ where: { userId } })).toBe(3);
      } finally {
        versions.TERMS_OF_USE = original;
      }
    });

    it('6.1 (e) başka kullanıcının kabul satırları sonucu etkilemez', async () => {
      const a = await registerAndVerify(h);
      const b = await registerAndVerify(h);
      await prisma.legalAcceptance.deleteMany({ where: { userId: b.userId } });
      const meA = await authed(h.app, 'GET', '/api/v1/me', a.token);
      const meB = await authed(h.app, 'GET', '/api/v1/me', b.token);
      expect(meA.json().me.legal).toEqual({ pendingDocuments: [], firstAcceptance: false });
      expect(meB.json().me.legal).toEqual({
        pendingDocuments: ['TERMS_OF_USE', 'COMMUNITY_GUIDELINES'],
        firstAcceptance: true,
      });
      // A'nın kabulleri B'nin kapısını açmaz; B'nin kabulü A'ya satır yazmaz.
      expect(
        (await authed(h.app, 'PATCH', '/api/v1/me', b.token, { displayName: 'Ad' })).statusCode,
      ).toBe(403);
      await authed(h.app, 'POST', '/api/v1/me/legal-acceptances', b.token, {
        accepted: { TERMS_OF_USE: 1, COMMUNITY_GUIDELINES: 1 },
      });
      expect(await prisma.legalAcceptance.count({ where: { userId: a.userId } })).toBe(2);
      expect(await prisma.legalAcceptance.count({ where: { userId: b.userId } })).toBe(2);
    });

    it('çıkış ucu yasal kabul beklerken de açık (izin listesi)', async () => {
      const { token, userId } = await registerAndVerify(h);
      await prisma.legalAcceptance.deleteMany({ where: { userId } });
      expect((await post(h.app, '/api/v1/auth/logout', undefined, { token })).statusCode).toBe(204);
    });

    it('friendCount: askıdaki arkadaş sayılmaz; başkalarının arkadaşlığı etkilemez', async () => {
      const a = await registerAndVerify(h);
      const b = await registerAndVerify(h);
      const c = await registerAndVerify(h);
      const pair = (x: string, y: string) =>
        x < y ? { userLowId: x, userHighId: y } : { userLowId: y, userHighId: x };
      await prisma.friendship.createMany({
        data: [pair(a.userId, b.userId), pair(a.userId, c.userId), pair(b.userId, c.userId)],
      });
      const count = async () =>
        (await authed(h.app, 'GET', '/api/v1/me', a.token)).json().me.friendCount;
      expect(await count()).toBe(2);
      await prisma.user.update({ where: { id: c.userId }, data: { suspendedAt: h.clock.now() } });
      expect(await count()).toBe(1);
    });
  });

  describe('6.2 PATCH /me', () => {
    it('200 görünen ad değişir; 400 biçim; 422 yasaklı kelime', async () => {
      await prisma.bannedWord.create({ data: { term: 'yasakli', matchMode: 'SUBSTRING' } });
      const { token } = await registerAndVerify(h);
      const ok = await authed(h.app, 'PATCH', '/api/v1/me', token, { displayName: '  Ayşe Kaya ' });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().me.displayName).toBe('Ayşe Kaya');
      expect(
        (await authed(h.app, 'PATCH', '/api/v1/me', token, { displayName: '' })).statusCode,
      ).toBe(400);
      expect(
        (await authed(h.app, 'PATCH', '/api/v1/me', token, { username: 'x' })).statusCode,
      ).toBe(400);
      const banned = await authed(h.app, 'PATCH', '/api/v1/me', token, {
        displayName: 'Yasaklıadam',
      });
      expect(banned.statusCode).toBe(422);
      expect(banned.json().error.details).toEqual({ field: 'displayName' });
    });
  });

  describe('6.3 PUT /me/password', () => {
    it('204: bu oturum açık, diğerleri kapanır; 400 WRONG_PASSWORD; saatte 10 yanlış → 429', async () => {
      const { token, email } = await registerAndVerify(h);
      const other = (
        await post(h.app, '/api/v1/auth/login', { identifier: email, password: PASSWORD })
      ).json().token;
      const res = await authed(h.app, 'PUT', '/api/v1/me/password', token, {
        currentPassword: PASSWORD,
        newPassword: 'yepyeni-sifre',
      });
      expect(res.statusCode).toBe(204);
      expect((await authed(h.app, 'GET', '/api/v1/me', token)).statusCode).toBe(200);
      expect((await authed(h.app, 'GET', '/api/v1/me', other)).statusCode).toBe(401);

      for (let i = 0; i < 10; i++) {
        const wrong = await authed(h.app, 'PUT', '/api/v1/me/password', token, {
          currentPassword: 'yanlis-sifre',
          newPassword: 'baska-sifre-1',
        });
        expect(wrong.statusCode).toBe(400);
        expect(wrong.json().error.code).toBe('WRONG_PASSWORD');
      }
      const over = await authed(h.app, 'PUT', '/api/v1/me/password', token, {
        currentPassword: 'yepyeni-sifre',
        newPassword: 'baska-sifre-1',
      });
      expect(over.statusCode).toBe(429);
      h.clock.advance(HOUR_MS);
      const later = await authed(h.app, 'PUT', '/api/v1/me/password', token, {
        currentPassword: 'yepyeni-sifre',
        newPassword: 'baska-sifre-1',
      });
      expect(later.statusCode).toBe(204);
    });
  });

  describe('6.6 PUT /me/location-consent', () => {
    it('200 GRANTED/WITHDRAWN; aynı durum olay yazmaz; GRANTED eski sürüm 409; 400 biçim', async () => {
      const { token, userId } = await registerAndVerify(h);
      // Güncel konum rızası metni sürümü 2 (KOMBIN-HAVA-01 rev. 16.23, "yaklaşık 2 km").
      const granted = await authed(h.app, 'PUT', '/api/v1/me/location-consent', token, {
        action: 'GRANTED',
        textVersion: 2,
      });
      expect(granted.statusCode).toBe(200);
      expect(granted.json().locationConsent).toEqual({
        status: 'GRANTED',
        textVersion: 2,
        updatedAt: h.clock.now().toISOString(),
      });
      await authed(h.app, 'PUT', '/api/v1/me/location-consent', token, {
        action: 'GRANTED',
        textVersion: 2,
      });
      expect(await prisma.locationConsentEvent.count({ where: { userId } })).toBe(1);
      for (const textVersion of [1, 3]) {
        const stale = await authed(h.app, 'PUT', '/api/v1/me/location-consent', token, {
          action: 'GRANTED',
          textVersion,
        });
        expect(stale.statusCode).toBe(409);
      }
      h.clock.advance(1000);
      const withdrawn = await authed(h.app, 'PUT', '/api/v1/me/location-consent', token, {
        action: 'WITHDRAWN',
        textVersion: 2,
      });
      expect(withdrawn.json().locationConsent.status).toBe('WITHDRAWN');
      const me = await authed(h.app, 'GET', '/api/v1/me', token);
      expect(me.json().me.locationConsent.status).toBe('WITHDRAWN');
      const bad = await authed(h.app, 'PUT', '/api/v1/me/location-consent', token, {
        action: 'MAYBE',
        textVersion: 2,
      });
      expect(bad.statusCode).toBe(400);
    });

    it('Y1f K-4: WITHDRAWN eski sürümle de kabul edilir (KVKK: rıza her zaman geri alınır); GRANTED yalnız güncel', async () => {
      const { token, userId } = await registerAndVerify(h);
      // Sürüm 1 metnine verilmiş rıza (güncel sürüm 2'den önceki uygulama).
      await prisma.locationConsentEvent.create({
        data: { userId, action: 'GRANTED', textVersion: 1, createdAt: h.clock.now() },
      });
      h.clock.advance(1000);
      const regrant = await authed(h.app, 'PUT', '/api/v1/me/location-consent', token, {
        action: 'GRANTED',
        textVersion: 1,
      });
      expect(regrant.statusCode).toBe(409);
      expect(regrant.json().error.code).toBe('LEGAL_VERSION_MISMATCH');

      const withdrawn = await authed(h.app, 'PUT', '/api/v1/me/location-consent', token, {
        action: 'WITHDRAWN',
        textVersion: 1,
      });
      expect(withdrawn.statusCode, withdrawn.body).toBe(200);
      expect(withdrawn.json().locationConsent).toMatchObject({
        status: 'WITHDRAWN',
        textVersion: 1,
      });
      const me = await authed(h.app, 'GET', '/api/v1/me', token);
      expect(me.json().me.locationConsent.status).toBe('WITHDRAWN');
      expect(await prisma.locationConsentEvent.count({ where: { userId } })).toBe(2);

      // Zaten geri alınmış: başka (geçerli) sürümle yinelemek olay yazmaz.
      h.clock.advance(1000);
      const again = await authed(h.app, 'PUT', '/api/v1/me/location-consent', token, {
        action: 'WITHDRAWN',
        textVersion: 2,
      });
      expect(again.statusCode).toBe(200);
      expect(await prisma.locationConsentEvent.count({ where: { userId } })).toBe(2);

      // Güncelden büyük sürüm WITHDRAWN'da da 409; 0 biçim hatası.
      const future = await authed(h.app, 'PUT', '/api/v1/me/location-consent', token, {
        action: 'WITHDRAWN',
        textVersion: 3,
      });
      expect(future.statusCode).toBe(409);
      const zero = await authed(h.app, 'PUT', '/api/v1/me/location-consent', token, {
        action: 'WITHDRAWN',
        textVersion: 0,
      });
      expect(zero.statusCode).toBe(400);
      expect(await prisma.locationConsentEvent.count({ where: { userId } })).toBe(2);
    });

    it('K-1: WITHDRAWN güncelden büyük sürümde 409; taşan sürüm 400 (500 değil), olay yazılmaz', async () => {
      const { token, userId } = await registerAndVerify(h);
      const stale = await authed(h.app, 'PUT', '/api/v1/me/location-consent', token, {
        action: 'WITHDRAWN',
        textVersion: 7,
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.code).toBe('LEGAL_VERSION_MISMATCH');
      for (const textVersion of [2 ** 31, 99_999_999_999, 10_001]) {
        const huge = await authed(h.app, 'PUT', '/api/v1/me/location-consent', token, {
          action: 'WITHDRAWN',
          textVersion,
        });
        expect(huge.statusCode).toBe(400);
        expect(huge.json().error.code).toBe('VALIDATION_ERROR');
      }
      const legal = await authed(h.app, 'POST', '/api/v1/me/legal-acceptances', token, {
        accepted: { TERMS_OF_USE: 2 ** 31 },
      });
      expect(legal.statusCode).toBe(400);
      expect(await prisma.locationConsentEvent.count({ where: { userId } })).toBe(0);
    });
  });
});
