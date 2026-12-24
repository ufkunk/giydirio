// K8 hesap silme: 6.7 (uygulama içi), 5.8 (şifreyle, oturumsuz) ve W-04 `/hesap/sil` (18.3) gerçek
// Postgres ile. Odak: silinen hesabın verisi gider, kullanıcı adı kilitlenir, hakkındaki açık kayıtlar
// `CONTENT_DELETED` olur; askıdaki hesabın e-postası 1 yıl engelde; yanlış şifre/biçim veri silmez.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { emailBlockHmac, targetEmailHmac } from '../src/auth/keys.ts';
import type { PrismaClient } from '../src/db.ts';
import { purgeDeletedMedia } from '../src/jobs/media-purge.ts';
import { JOBS } from '../src/jobs/queues.ts';
import { outfitKey } from '../src/outfits/outfit.ts';
import {
  PASSWORD,
  buildAuthApp,
  nextIp,
  post,
  registerAndVerify,
  registerBody,
  type AuthHarness,
} from './auth-helpers.ts';
import {
  FakeClock,
  K8_TABLES,
  TEST_CONFIG,
  createTestMediaStorage,
  createTestPrisma,
  describeDb,
  truncate,
} from './helpers.ts';
import {
  cutoutPng,
  insertItem,
  mediaDeps,
  multipart,
  putCutout,
  request,
  runQueued,
  silentLog,
  solidJpeg,
  upload,
} from './wardrobe-helpers.ts';

const NOW = new Date('2026-12-15T09:10:00.000Z');

describeDb('hesap silme (Postgres, K8)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K8_TABLES);
    h = await buildAuthApp(prisma, { clock: new FakeClock(NOW) });
  });
  afterEach(async () => {
    await h.app.close();
  });

  const userExists = async (id: string) =>
    (await prisma.user.findUnique({ where: { id }, select: { id: true } })) !== null;

  async function openUserCaseAbout(targetId: string, targetUsername: string): Promise<string> {
    const [row] = await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO moderation_cases (target_type, target_user_id, target_username, first_report_at)
      VALUES ('USER', ${targetId}::uuid, ${targetUsername}, ${NOW}) RETURNING id`;
    return row!.id;
  }

  describe('uçtan uca (şema bölüm 5 "Silme sonrası test sorguları")', () => {
    it('parça + kesik görüntü + paylaşım + başkası hakkında şikayet: veri, dosya ve bağlar gider', async () => {
      const storage = createTestMediaStorage();
      const m = await buildAuthApp(prisma, { clock: new FakeClock(NOW), media: storage });
      try {
        const deps = mediaDeps(prisma, m.clock, storage);
        const me = await registerAndVerify(m);
        const other = await registerAndVerify(m);
        await prisma.$executeRaw`
          INSERT INTO friendships (user_low_id, user_high_id, created_at)
          VALUES (LEAST(${me.userId}::uuid, ${other.userId}::uuid),
                  GREATEST(${me.userId}::uuid, ${other.userId}::uuid), ${NOW})`;
        await prisma.$executeRaw`
          INSERT INTO user_preferences (user_id, last_activity, updated_at)
          VALUES (${me.userId}::uuid, 'CASUAL', ${NOW})`;

        // Parça (fotoğraf) + kesik görüntü (DONE).
        const install = randomUUID();
        const up = await upload(m.app, me.token, await solidJpeg(), { install });
        expect(up.statusCode, up.body).toBe(202);
        await runQueued(m.jobs, deps, JOBS.itemProcess);
        const itemId = up.json().item.id as string;
        await prisma.wardrobeItem.update({ where: { id: itemId }, data: { category: 'TOP' } });
        const cut = await putCutout(m.app, me.token, itemId, await cutoutPng(), install);
        expect(cut.statusCode, cut.body).toBe(202);
        await runQueued(m.jobs, deps, JOBS.itemCutout);
        expect(
          (await prisma.wardrobeItem.findUnique({ where: { id: itemId } }))?.cleanupStatus,
        ).toBe('DONE');

        // Paylaşım (fotoğraf + parça kopyası).
        const bottom = await insertItem(prisma, me.userId, { category: 'BOTTOM' });
        const items = [
          { id: itemId, category: 'TOP' as const },
          { id: bottom.id, category: 'BOTTOM' as const },
        ];
        const log = await prisma.wearLog.create({
          data: {
            userId: me.userId,
            localDate: new Date('2026-12-15T00:00:00.000Z'),
            outfitKey: new Uint8Array(outfitKey(items)),
            activity: 'WORK_SCHOOL',
            tempMaxC: 13.8,
            precipitation: true,
            createdAt: NOW,
          },
        });
        await prisma.wearLogItem.createMany({
          data: items.map((i) => ({ wearLogId: log.id, wardrobeItemId: i.id, slot: i.category })),
        });
        const body = multipart(
          { wearLogId: log.id, caption: 'Silinecek', itemIds: JSON.stringify([itemId]) },
          { field: 'photo', data: await solidJpeg() },
        );
        const share = await m.app.inject({
          method: 'POST',
          url: '/api/v1/shares',
          payload: body.payload,
          headers: {
            authorization: `Bearer ${me.token}`,
            'x-forwarded-for': nextIp(),
            'content-type': body.contentType,
            'idempotency-key': randomUUID(),
          },
        });
        expect(share.statusCode, share.body).toBe(202);
        await runQueued(m.jobs, deps, JOBS.shareProcess);

        // Karşı tarafın paylaşımını ve kendisini şikayet (hidden_shares + iki rapor).
        const otherLog = await prisma.wearLog.create({
          data: {
            userId: other.userId,
            localDate: new Date('2026-12-15T00:00:00.000Z'),
            outfitKey: new Uint8Array(outfitKey([{ id: randomUUID(), category: 'TOP' }])),
            activity: 'CASUAL',
            manualSeason: 'SUMMER',
            createdAt: NOW,
          },
        });
        const [otherShare] = await prisma.$queryRaw<{ id: string }[]>`
          INSERT INTO shares (author_id, client_request_id, wear_log_id, activity, manual_season,
                              status, created_at, updated_at)
          VALUES (${other.userId}::uuid, gen_random_uuid(), ${otherLog.id}::uuid, 'CASUAL', 'SUMMER',
                  'READY', ${NOW}, ${NOW}) RETURNING id`;
        const r1 = await request(m.app, 'POST', '/api/v1/reports', me.token, {
          targetType: 'SHARE',
          shareId: otherShare!.id,
          reason: 'SPAM',
        });
        expect(r1.statusCode, r1.body).toBe(201);
        const r2 = await request(m.app, 'POST', '/api/v1/reports', me.token, {
          targetType: 'USER',
          userId: other.userId,
          reason: 'OTHER',
        });
        expect(r2.statusCode, r2.body).toBe(201);

        // Bekleyen sıfırlama kodu (tuzağa çevrilecek).
        expect(
          (await post(m.app, '/api/v1/auth/password-reset/request', { email: me.email }))
            .statusCode,
        ).toBe(202);
        const emailH = targetEmailHmac(TEST_CONFIG, me.email);
        // Tüketilmiş satırlar (doğrulama kodu) silinir; tüketilmemişler tuzak olarak kalır (şema 3.2).
        const codesBefore = await prisma.verificationCode.count({
          where: { targetEmailHmac: emailH, consumedAt: null },
        });
        expect(codesBefore).toBeGreaterThan(0);
        expect(
          await prisma.verificationCode.count({ where: { userId: me.userId } }),
        ).toBeGreaterThan(0);

        const media = await prisma.mediaFile.findMany({ where: { ownerId: me.userId } });
        expect(new Set(media.map((f) => f.kind))).toEqual(
          new Set(['ITEM_PHOTO', 'ITEM_CUTOUT', 'SHARE_PHOTO', 'SHARE_ITEM_COPY']),
        );
        const files = media.flatMap((f) =>
          (['large', 'small'] as const).map((size) => storage.variantPath(f.storageKey, size)),
        );
        const existing = [];
        for (const f of files) if (await storage.exists(f)) existing.push(f);
        expect(existing.length).toBeGreaterThanOrEqual(media.length);

        const del = await request(m.app, 'POST', '/api/v1/me/account-deletion', me.token, {
          password: PASSWORD,
          confirm: true,
        });
        expect(del.statusCode, del.body).toBe(204);

        const u = me.userId;
        const left = await prisma.$queryRaw<Record<string, number>[]>`
          SELECT (SELECT count(*)::int FROM users WHERE id = ${u}::uuid) AS users,
                 (SELECT count(*)::int FROM wardrobe_items WHERE owner_id = ${u}::uuid) AS items,
                 (SELECT count(*)::int FROM shares WHERE author_id = ${u}::uuid) AS shares,
                 (SELECT count(*)::int FROM media_files WHERE owner_id = ${u}::uuid) AS media,
                 (SELECT count(*)::int FROM hidden_shares WHERE user_id = ${u}::uuid) AS hidden,
                 (SELECT count(*)::int FROM user_preferences WHERE user_id = ${u}::uuid) AS prefs,
                 (SELECT count(*)::int FROM legal_acceptances WHERE user_id = ${u}::uuid) AS legal,
                 (SELECT count(*)::int FROM location_consent_events WHERE user_id = ${u}::uuid)
                   AS consent,
                 (SELECT count(*)::int FROM verification_codes WHERE user_id = ${u}::uuid) AS codes,
                 (SELECT count(*)::int FROM sessions WHERE user_id = ${u}::uuid) AS sessions`;
        expect(left[0]).toEqual({
          users: 0,
          items: 0,
          shares: 0,
          media: 0,
          hidden: 0,
          prefs: 0,
          legal: 0,
          consent: 0,
          codes: 0,
          sessions: 0,
        });
        // Kodlar silinmedi, tuzağa çevrildi.
        const decoys = await prisma.verificationCode.findMany({
          where: { targetEmailHmac: emailH },
        });
        expect(decoys).toHaveLength(codesBefore);
        expect(decoys.every((c) => c.isDecoy && c.userId === null)).toBe(true);
        // Açtığı şikayetler kalır, anonim.
        const reports = await prisma.report.findMany();
        expect(reports).toHaveLength(2);
        expect(reports.every((r) => r.reporterId === null)).toBe(true);

        // Dosyalar giden kutusundan silinir.
        expect(await prisma.mediaDeletionQueue.count()).toBeGreaterThanOrEqual(media.length);
        await purgeDeletedMedia({ prisma, storage, log: silentLog });
        for (const f of files) expect(await storage.exists(f), f).toBe(false);
        expect(await prisma.mediaDeletionQueue.count()).toBe(0);
      } finally {
        await m.app.close();
      }
    });
  });

  describe('6.7 POST /me/account-deletion', () => {
    it('doğru şifre: 204, hesap ve oturum gider, ad kilitlenir, açık kayıt CONTENT_DELETED', async () => {
      const me = await registerAndVerify(h);
      const caseId = await openUserCaseAbout(me.userId, me.username);
      const res = await request(h.app, 'POST', '/api/v1/me/account-deletion', me.token, {
        password: PASSWORD,
        confirm: true,
      });
      expect(res.statusCode, res.body).toBe(204);
      expect(await userExists(me.userId)).toBe(false);
      const name = await prisma.username.findUnique({
        where: { usernameKey: me.username.toLowerCase() },
      });
      expect(name?.accountDeletedAt).toEqual(NOW);
      const kase = await prisma.moderationCase.findUnique({ where: { id: caseId } });
      expect(kase).toMatchObject({ status: 'RESOLVED', outcome: 'CONTENT_DELETED' });
      expect(kase?.targetUserId).toBeNull();
      // Askıda değildi: e-posta engel listesine girmez (S-223 = A).
      expect(await prisma.emailBlockListEntry.count()).toBe(0);
      const after = await request(h.app, 'GET', '/api/v1/me', me.token);
      expect(after.statusCode).toBe(401);
      // Ad yeniden alınamaz.
      const again = await post(
        h.app,
        '/api/v1/auth/register',
        registerBody({ username: me.username }),
      );
      expect(again.statusCode).toBe(409);
    });

    it('yanlış şifre: 400 WRONG_PASSWORD, hesap kalır; onay yoksa 400', async () => {
      const me = await registerAndVerify(h);
      const wrong = await request(h.app, 'POST', '/api/v1/me/account-deletion', me.token, {
        password: 'baska-bir-sifre',
        confirm: true,
      });
      expect(wrong.statusCode).toBe(400);
      expect(wrong.json().error.code).toBe('WRONG_PASSWORD');
      const noConfirm = await request(h.app, 'POST', '/api/v1/me/account-deletion', me.token, {
        password: PASSWORD,
      });
      expect(noConfirm.statusCode).toBe(400);
      expect(await userExists(me.userId)).toBe(true);
    });

    it('oturumsuz: 401', async () => {
      const res = await request(h.app, 'POST', '/api/v1/me/account-deletion', null, {
        password: PASSWORD,
        confirm: true,
      });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('5.8 POST /auth/account-deletion', () => {
    it('kullanıcı adıyla doğru şifre: 204, hesap silinir', async () => {
      const me = await registerAndVerify(h);
      const res = await post(h.app, '/api/v1/auth/account-deletion', {
        identifier: me.username,
        password: PASSWORD,
        confirm: true,
      });
      expect(res.statusCode, res.body).toBe(204);
      expect(await userExists(me.userId)).toBe(false);
    });

    it('askıdaki hesap e-postayla silinir; e-posta özeti 1 yıl engelde', async () => {
      const me = await registerAndVerify(h);
      await prisma.user.update({ where: { id: me.userId }, data: { suspendedAt: NOW } });
      const res = await post(h.app, '/api/v1/auth/account-deletion', {
        identifier: me.email,
        password: PASSWORD,
        confirm: true,
      });
      expect(res.statusCode, res.body).toBe(204);
      const block = await prisma.emailBlockListEntry.findUnique({
        where: { emailHmac: emailBlockHmac(TEST_CONFIG, me.email) },
      });
      expect(block?.expiresAt).toEqual(new Date(NOW.getTime() + 365 * 24 * 3600 * 1000));
    });

    it('yanlış şifre ve doğrulanmamış hesap: 401 INVALID_CREDENTIALS, hesap kalır', async () => {
      const me = await registerAndVerify(h);
      const wrong = await post(h.app, '/api/v1/auth/account-deletion', {
        identifier: me.email,
        password: 'baska-bir-sifre',
        confirm: true,
      });
      expect(wrong.statusCode).toBe(401);
      expect(wrong.json().error.code).toBe('INVALID_CREDENTIALS');
      expect(await userExists(me.userId)).toBe(true);

      const body = registerBody();
      expect((await post(h.app, '/api/v1/auth/register', body)).statusCode).toBe(202);
      const unverified = await post(h.app, '/api/v1/auth/account-deletion', {
        identifier: body.email,
        password: PASSWORD,
        confirm: true,
      });
      expect(unverified.statusCode).toBe(401);
      expect(unverified.json().error.code).toBe('INVALID_CREDENTIALS');
      expect(await prisma.user.count({ where: { email: String(body.email) } })).toBe(1);
    });

    it('biçim hatası (onay yok): 400, kilit sayacına deneme yazılmaz', async () => {
      const res = await post(h.app, '/api/v1/auth/account-deletion', {
        identifier: 'ayse@ornek.test',
        password: PASSWORD,
      });
      expect(res.statusCode).toBe(400);
      const rows = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM rate_limit_counters WHERE rule LIKE 'login_fail%'`;
      expect(rows[0]!.n).toBe(0);
    });
  });

  describe('W-04 /hesap/sil', () => {
    const form = (payload: string) =>
      h.app.inject({
        method: 'POST',
        url: '/hesap/sil',
        payload,
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': nextIp(),
        },
      });

    it('doğru bilgilerle: 200 "Hesabın silindi", hesap gider', async () => {
      const me = await registerAndVerify(h);
      const res = await form(
        `identifier=${encodeURIComponent(me.email)}&password=${PASSWORD}&confirm=on`,
      );
      expect(res.statusCode, res.body).toBe(200);
      expect(res.body).toContain('<h1>Hesabın silindi</h1>');
      expect(res.body).toContain(
        'Hesabın ve verilerin silindi. Yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir.',
      );
      expect(await userExists(me.userId)).toBe(false);
    });

    it('yanlış şifre: 401 sayfası, hata kutusu, şifre geri yazılmaz, hesap kalır', async () => {
      const me = await registerAndVerify(h);
      const res = await form(`identifier=${me.username}&password=yanlis-sifre-1&confirm=on`);
      expect(res.statusCode).toBe(401);
      expect(res.body).toContain('E-posta/kullanıcı adı veya şifre hatalı.');
      expect(res.body).not.toContain('yanlis-sifre-1');
      expect(await userExists(me.userId)).toBe(true);
    });

    it('onay kutusu işaretsiz 6 deneme: hep 400, kilit oluşmaz, sonra doğru bilgiyle silinir', async () => {
      const me = await registerAndVerify(h);
      const ip = nextIp();
      for (let i = 0; i < 6; i++) {
        const res = await h.app.inject({
          method: 'POST',
          url: '/hesap/sil',
          payload: `identifier=${me.username}&password=yanlis-sifre-1`,
          headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip },
        });
        expect(res.statusCode).toBe(400);
        // 18.3: hata onay kutusunun altında; 401 kutusu ve metni yok (şifrenin doğruluğu sızmaz).
        expect(res.body).toMatch(
          /<\/label>\s*<span class="w-err" id="[^"]+-e">Silmek için bu kutuyu işaretle\.<\/span>/,
        );
        // Tek `w-box-err` maketteki sabit "geri alınamaz" uyarısıdır; form hata kutusu yok.
        expect(res.body.match(/w-box-err/g)).toHaveLength(1);
        expect(res.body).toContain('<div class="w-box w-box-err"><b>Bu işlem geri alınamaz.</b>');
        expect(res.body).not.toContain('E-posta/kullanıcı adı veya şifre hatalı.');
      }
      const ok = await h.app.inject({
        method: 'POST',
        url: '/hesap/sil',
        payload: `identifier=${me.username}&password=${PASSWORD}&confirm=on`,
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip },
      });
      expect(ok.statusCode, ok.body).toBe(200);
      expect(await userExists(me.userId)).toBe(false);
    });

    it('5 hatalı şifreden sonra 429 sayfası (LOGIN_LOCKED metni, Retry-After); doğrulanmamış hesap 401', async () => {
      const me = await registerAndVerify(h);
      const ip = nextIp();
      const send = (password: string) =>
        h.app.inject({
          method: 'POST',
          url: '/hesap/sil',
          payload: `identifier=${me.username}&password=${password}&confirm=on`,
          headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip },
        });
      for (let i = 0; i < 5; i++) expect((await send('yanlis-sifre-1')).statusCode).toBe(401);
      const locked = await send(PASSWORD);
      expect(locked.statusCode).toBe(429);
      expect(locked.headers['retry-after']).toBeDefined();
      expect(locked.body).toContain('Çok fazla hatalı deneme. 15 dakika sonra tekrar dene.');
      expect(await userExists(me.userId)).toBe(true);

      const body = registerBody();
      expect((await post(h.app, '/api/v1/auth/register', body)).statusCode).toBe(202);
      const unverified = await form(
        `identifier=${String(body.username)}&password=${String(body.password)}&confirm=on`,
      );
      expect(unverified.statusCode).toBe(401);
      expect(unverified.body).toContain('E-posta/kullanıcı adı veya şifre hatalı.');
    });

    it('başka siteden gönderilen form: 403, hesap kalır', async () => {
      const me = await registerAndVerify(h);
      const res = await h.app.inject({
        method: 'POST',
        url: '/hesap/sil',
        payload: `identifier=${me.username}&password=${PASSWORD}&confirm=on`,
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://kotu.example',
          'x-forwarded-for': nextIp(),
        },
      });
      expect(res.statusCode).toBe(403);
      expect(await userExists(me.userId)).toBe(true);
    });
  });
});
