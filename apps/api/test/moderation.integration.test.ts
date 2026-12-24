// K8 şikayet ve moderasyon uçları gerçek Postgres ile: 15.1 şikayet (görünürlük, sıra, sınır,
// otomatik gizleme), 16.1-16.7 moderasyon (görünürlük, eylem yetkileri, `CASE_CLOSED`) ve 9.1
// moderatör medya dalı (`VIEW_CASE` olmadan medya yok). Şikayet edenin kimliği hiçbir yanıtta yok.
import { randomUUID } from 'node:crypto';
import {
  moderationCaseDetailResponseSchema,
  moderationCaseResultResponseSchema,
  moderationCasesResponseSchema,
  reportResponseSchema,
  shareResponseSchema,
  suspendedUsersResponseSchema,
  type Share,
} from '@kombin/contract';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteAccountTx } from '../src/account/deletion.ts';
import type { PrismaClient } from '../src/db.ts';
import { JOBS } from '../src/jobs/queues.ts';
import { DELETED_ACTOR_USERNAME } from '../src/moderation/cases.ts';
import { HOUR_MS } from '../src/lib/clock.ts';
import type { MediaStorage } from '../src/media/storage.ts';
import { outfitKey } from '../src/outfits/outfit.ts';
import { buildAuthApp, nextIp, registerAndVerify, type AuthHarness } from './auth-helpers.ts';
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
  insertItem,
  mediaDeps,
  multipart,
  opsCount,
  request,
  runQueued,
  solidJpeg,
  upload,
} from './wardrobe-helpers.ts';

const NOW = new Date('2026-12-15T09:10:00.000Z');
const ZERO = '00000000-0000-4000-8000-000000000000';

type User = { token: string; userId: string; email: string; username: string };

describeDb('şikayet ve moderasyon (Postgres, K8)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;
  let storage: MediaStorage;
  let red: Buffer;
  let author: User;
  let r1: User;
  let r2: User;
  let r3: User;
  let mod: User;
  let stranger: User;

  beforeAll(async () => {
    prisma = createTestPrisma();
    red = await solidJpeg();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K8_TABLES);
    storage = createTestMediaStorage();
    h = await buildAuthApp(prisma, {
      clock: new FakeClock(NOW),
      media: storage,
      capacity: { current: () => Promise.resolve({ registrationOpen: true, uploadsOpen: true }) },
    });
    author = await registerAndVerify(h);
    r1 = await registerAndVerify(h);
    r2 = await registerAndVerify(h);
    r3 = await registerAndVerify(h);
    mod = await registerAndVerify(h);
    stranger = await registerAndVerify(h);
    for (const u of [r1, r2, r3]) await befriend(author.userId, u.userId);
    await setRole(mod, 'MODERATOR');
  });
  afterEach(async () => {
    await h.app.close();
  });

  function befriend(a: string, b: string) {
    return prisma.$executeRaw`
      INSERT INTO friendships (user_low_id, user_high_id, created_at)
      VALUES (LEAST(${a}::uuid, ${b}::uuid), GREATEST(${a}::uuid, ${b}::uuid), ${NOW})`;
  }

  function setRole(u: User, role: 'USER' | 'MODERATOR' | 'OWNER') {
    return prisma.user.update({ where: { id: u.userId }, data: { role } });
  }

  /** Fotoğraflı READY paylaşım (gerçek medya dosyasıyla). */
  async function readyShare(owner: User = author): Promise<Share> {
    const top = await insertItem(prisma, owner.userId, { category: 'TOP' });
    const bottom = await insertItem(prisma, owner.userId, { category: 'BOTTOM' });
    const items = [
      { id: top.id, category: 'TOP' as const },
      { id: bottom.id, category: 'BOTTOM' as const },
    ];
    const log = await prisma.wearLog.create({
      data: {
        userId: owner.userId,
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
      { wearLogId: log.id, caption: 'Bugün ofiste', itemIds: '[]' },
      {
        field: 'photo',
        data: red,
      },
    );
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/shares',
      payload: body.payload,
      headers: {
        authorization: `Bearer ${owner.token}`,
        'x-forwarded-for': nextIp(),
        'content-type': body.contentType,
        'idempotency-key': randomUUID(),
      },
    });
    expect(res.statusCode, res.body).toBe(202);
    await runQueued(h.jobs, mediaDeps(prisma, h.clock, storage), JOBS.shareProcess);
    const get = await request(h.app, 'GET', `/api/v1/shares/${res.json().share.id}`, owner.token);
    const share = shareResponseSchema.parse(get.json()).share;
    expect(share.status).toBe('READY');
    return share;
  }

  const report = (u: User, payload: unknown) =>
    request(h.app, 'POST', '/api/v1/reports', u.token, payload);
  const reportShare = (u: User, shareId: string, reason = 'HARASSMENT') =>
    report(u, { targetType: 'SHARE', shareId, reason });
  const reportUser = (u: User, userId: string, reason = 'SPAM_OR_FAKE_ACCOUNT') =>
    report(u, { targetType: 'USER', userId, reason, description: 'Sürekli istek atıyor.' });

  async function caseIdOf(where: { shareId?: string; userId?: string }): Promise<string> {
    const row = await prisma.moderationCase.findFirst({
      where: {
        status: 'OPEN',
        ...(where.shareId ? { shareId: where.shareId } : {}),
        ...(where.userId ? { targetUserId: where.userId, targetType: 'USER' } : {}),
      },
    });
    expect(row).not.toBeNull();
    return row!.id;
  }

  const visibility = async (shareId: string) =>
    (await prisma.share.findUnique({ where: { id: shareId } }))?.visibility;

  describe('kimlik doğrulama ve rol', () => {
    it.each([
      ['POST', '/api/v1/reports'],
      ['GET', '/api/v1/moderation/cases'],
      ['GET', `/api/v1/moderation/cases/${ZERO}`],
      ['POST', `/api/v1/moderation/cases/${ZERO}/dismiss`],
      ['POST', `/api/v1/moderation/cases/${ZERO}/remove-share`],
      ['POST', `/api/v1/moderation/cases/${ZERO}/suspend`],
      ['GET', '/api/v1/moderation/suspended-users'],
      ['POST', `/api/v1/moderation/suspended-users/${ZERO}/unsuspend`],
    ] as const)('%s %s oturumsuz: 401', async (method, url) => {
      expect((await request(h.app, method, url, null)).statusCode).toBe(401);
    });

    it.each([
      ['GET', '/api/v1/moderation/cases'],
      ['GET', `/api/v1/moderation/cases/${ZERO}`],
      ['GET', '/api/v1/moderation/cases/bozuk-kimlik'],
      ['POST', `/api/v1/moderation/cases/${ZERO}/dismiss`],
      ['POST', `/api/v1/moderation/cases/${ZERO}/remove-share`],
      ['POST', `/api/v1/moderation/cases/${ZERO}/suspend`],
      ['GET', '/api/v1/moderation/suspended-users'],
      ['POST', `/api/v1/moderation/suspended-users/${ZERO}/unsuspend`],
    ] as const)('%s %s USER rolüyle: 403 FORBIDDEN', async (method, url) => {
      const res = await request(h.app, method, url, r1.token);
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('FORBIDDEN');
    });

    it.each([
      `/api/v1/moderation/cases/${ZERO}/dismiss`,
      `/api/v1/moderation/cases/${ZERO}/remove-share`,
      `/api/v1/moderation/cases/${ZERO}/suspend`,
      `/api/v1/moderation/suspended-users/${ZERO}/unsuspend`,
    ])('POST %s "gövde yok": dolu gövde 400 (rolden sonra, görünürlükten önce)', async (url) => {
      // USER: rol önce gelir (1.7) → 403.
      expect((await request(h.app, 'POST', url, r1.token, { reason: 'x' })).statusCode).toBe(403);
      const res = await request(h.app, 'POST', url, mod.token, { reason: 'x' });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_ERROR');
      // Gövdesiz: kayıt yok → 404.
      expect((await request(h.app, 'POST', url, mod.token)).statusCode).toBe(404);
    });
  });

  describe('15.1 paylaşım şikayeti', () => {
    it('201, paylaşım şikayet edenden hemen gizlenir, kayıt açılır; ikinci kez 409', async () => {
      const share = await readyShare();
      const res = await reportShare(r1, share.id);
      expect(res.statusCode, res.body).toBe(201);
      expect(reportResponseSchema.parse(res.json())).toEqual({
        status: 'RECEIVED',
        offerBlock: true,
      });
      expect((await request(h.app, 'GET', `/api/v1/shares/${share.id}`, r1.token)).statusCode).toBe(
        404,
      );
      expect(
        (await request(h.app, 'GET', `/api/v1/media/${share.photo!.mediaId}/small`, r1.token))
          .statusCode,
      ).toBe(404);
      // Diğer arkadaş hâlâ görür (tek şikayet gizlemez).
      expect((await request(h.app, 'GET', `/api/v1/shares/${share.id}`, r2.token)).statusCode).toBe(
        200,
      );
      const kase = await prisma.moderationCase.findFirst({ where: { shareId: share.id } });
      expect(kase).toMatchObject({
        targetType: 'SHARE',
        targetUserId: author.userId,
        targetUsername: author.username,
        status: 'OPEN',
      });
      const again = await reportShare(r1, share.id);
      expect(again.statusCode).toBe(409);
      expect(again.json().error.code).toBe('ALREADY_REPORTED');
    });

    it('sıra: görmeyen 404 → kendi paylaşımı 422 → nedeni türle uyuşmayan 400', async () => {
      const share = await readyShare();
      const notVisible = await reportShare(stranger, share.id);
      expect(notVisible.statusCode).toBe(404);
      const self = await reportShare(author, share.id);
      expect(self.statusCode).toBe(422);
      expect(self.json().error.code).toBe('CANNOT_TARGET_SELF');
      const bad = await report(r1, {
        targetType: 'SHARE',
        shareId: share.id,
        reason: 'INAPPROPRIATE_NAME',
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error.code).toBe('VALIDATION_ERROR');
      const extra = await report(r1, {
        targetType: 'SHARE',
        shareId: share.id,
        userId: author.userId,
        reason: 'SPAM',
      });
      expect(extra.statusCode).toBe(400);
      expect(await prisma.report.count()).toBe(0);
    });

    it('üçüncü farklı şikayetçide otomatik gizleme: AUTO_HIDDEN, AUTO_HIDE kaydı, sayı 3', async () => {
      const share = await readyShare();
      for (const u of [r1, r2]) expect((await reportShare(u, share.id)).statusCode).toBe(201);
      expect(await visibility(share.id)).toBe('NORMAL');
      expect((await reportShare(r3, share.id, 'OTHER')).statusCode).toBe(201);
      expect(await visibility(share.id)).toBe('AUTO_HIDDEN');
      const kase = await prisma.moderationCase.findFirst({ where: { shareId: share.id } });
      expect(kase?.autoHiddenAt).toEqual(NOW);
      const actions = await prisma.moderationAction.findMany({ where: { caseId: kase!.id } });
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({
        action: 'AUTO_HIDE',
        actorType: 'SYSTEM',
        reportCount: 3,
      });
      // Sahibi görür, `own.visibility` gizli.
      const own = await request(h.app, 'GET', `/api/v1/shares/${share.id}`, author.token);
      expect(own.json().share.own.visibility).toBe('AUTO_HIDDEN');
    });

    it('engellediğim yazarın paylaşımı zaten görünmez: 404', async () => {
      const share = await readyShare();
      await request(h.app, 'POST', '/api/v1/blocks', r1.token, { userId: author.userId });
      expect((await reportShare(r1, share.id)).statusCode).toBe(404);
    });
  });

  describe('15.1 kullanıcı şikayeti', () => {
    it('engellediğimi şikayet edebilirim (offerBlock false); istek sayısı ve görünen paylaşımlar', async () => {
      const share = await readyShare();
      await prisma.$executeRaw`
        INSERT INTO friend_requests (sender_id, recipient_id, status, created_at, resolved_at)
        VALUES (${author.userId}::uuid, ${r1.userId}::uuid, 'REJECTED', ${new Date(NOW.getTime() - 2 * HOUR_MS)}, ${NOW})`;
      const before = await reportUser(r1, author.userId);
      expect(before.statusCode, before.body).toBe(201);
      expect(before.json().offerBlock).toBe(true);
      const rep = await prisma.report.findFirst({ where: { reporterId: r1.userId } });
      expect(rep?.friendRequests30d).toBe(1);
      expect(rep?.description).toBe('Sürekli istek atıyor.');
      const shares = await prisma.reportShare.findMany({ where: { reportId: rep!.id } });
      expect(shares.map((s) => s.shareId)).toEqual([share.id]);
      expect((await reportUser(r1, author.userId)).json().error.code).toBe('ALREADY_REPORTED');

      // Engellediğimi şikayet: 201, offerBlock false.
      await request(h.app, 'POST', '/api/v1/blocks', r2.token, { userId: stranger.userId });
      const blocked = await reportUser(r2, stranger.userId, 'INAPPROPRIATE_NAME');
      expect(blocked.statusCode, blocked.body).toBe(201);
      expect(blocked.json().offerBlock).toBe(false);
    });

    it('beni engelleyen, askıdaki, olmayan: 404; kendim: 422', async () => {
      await request(h.app, 'POST', '/api/v1/blocks', stranger.token, { userId: r1.userId });
      expect((await reportUser(r1, stranger.userId)).statusCode).toBe(404);
      await prisma.user.update({ where: { id: r3.userId }, data: { suspendedAt: NOW } });
      expect((await reportUser(r1, r3.userId)).statusCode).toBe(404);
      expect((await reportUser(r1, ZERO)).statusCode).toBe(404);
      const self = await reportUser(r1, r1.userId);
      expect(self.statusCode).toBe(422);
    });

    it('yeni hesap kayan 24 saatte 5 şikayet: 6. → 429 REPORT_LIMIT, panel sayacı', async () => {
      const targets = [author, r2, r3, mod, stranger];
      for (const t of targets) expect((await reportUser(r1, t.userId)).statusCode).toBe(201);
      const extra = await registerAndVerify(h);
      const limited = await reportUser(r1, extra.userId);
      expect(limited.statusCode).toBe(429);
      expect(limited.json().error.code).toBe('REPORT_LIMIT');
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      expect(await opsCount(prisma, 'rate_limited:report_24h')).toBe(1);
      expect(await prisma.report.count({ where: { reporterId: r1.userId } })).toBe(5);
      // Hesap 7 günden eskiyse sınır 20.
      await prisma.user.update({
        where: { id: r1.userId },
        data: { createdAt: new Date(NOW.getTime() - 8 * 24 * HOUR_MS) },
      });
      expect((await reportUser(r1, extra.userId)).statusCode).toBe(201);
    });
  });

  describe('16.x moderasyon', () => {
    async function hiddenShareCase() {
      const share = await readyShare();
      for (const u of [r1, r2, r3]) expect((await reportShare(u, share.id)).statusCode).toBe(201);
      return { share, caseId: await caseIdOf({ shareId: share.id }) };
    }

    it('16.1 liste eskiden yeniye, nedenler sayılı; 16.2 VIEW_CASE yazar, şikayetçi kimliği yok', async () => {
      const { share, caseId } = await hiddenShareCase();
      h.clock.set(new Date(NOW.getTime() + HOUR_MS));
      expect((await reportUser(r1, stranger.userId)).statusCode).toBe(201);

      const list = await request(h.app, 'GET', '/api/v1/moderation/cases?limit=1', mod.token);
      expect(list.statusCode, list.body).toBe(200);
      const page1 = moderationCasesResponseSchema.parse(list.json());
      expect(page1.items).toHaveLength(1);
      expect(page1.items[0]).toMatchObject({
        id: caseId,
        targetType: 'SHARE',
        targetUsername: author.username,
        reportCount: 3,
        autoHidden: true,
        contentDeleted: false,
        conflictFlag: 'NONE',
        reasons: [{ reason: 'HARASSMENT', count: 3 }],
        deadlineAt: new Date(NOW.getTime() + 24 * HOUR_MS).toISOString(),
      });
      const page2 = moderationCasesResponseSchema.parse(
        (
          await request(
            h.app,
            'GET',
            `/api/v1/moderation/cases?limit=1&cursor=${page1.nextCursor!}`,
            mod.token,
          )
        ).json(),
      );
      expect(page2.items.map((c) => c.targetType)).toEqual(['USER']);
      expect(page2.nextCursor).toBeNull();
      expect(await prisma.moderationAction.count({ where: { action: 'VIEW_CASE' } })).toBe(0);

      const detail = await request(h.app, 'GET', `/api/v1/moderation/cases/${caseId}`, mod.token);
      expect(detail.statusCode, detail.body).toBe(200);
      const parsed = moderationCaseDetailResponseSchema.parse(detail.json()).case;
      expect(parsed.share?.id).toBe(share.id);
      expect(parsed.share?.photo?.mediaId).toBe(share.photo!.mediaId);
      expect(parsed.user).toBeNull();
      expect(parsed.reports).toHaveLength(3);
      expect(parsed.reports.every((r) => r.friendRequests30d === null)).toBe(true);
      expect(parsed.availableActions).toEqual(['DISMISS', 'REMOVE_SHARE', 'SUSPEND']);
      expect(parsed.targetIsModerator).toBe(false);
      for (const u of [r1, r2, r3]) {
        expect(detail.body).not.toContain(u.userId);
        expect(detail.body).not.toContain(u.username);
      }
      const views = await prisma.moderationAction.findMany({ where: { action: 'VIEW_CASE' } });
      expect(views).toHaveLength(1);
      expect(views[0]).toMatchObject({ actorId: mod.userId, actorUsername: mod.username });
    });

    it('9.1 moderatör medyası: VIEW_CASE öncesi 404, sonrası 200, kayıt kapanınca 404', async () => {
      const { share, caseId } = await hiddenShareCase();
      const url = `/api/v1/media/${share.photo!.mediaId}/large`;
      expect((await request(h.app, 'GET', url, mod.token)).statusCode).toBe(404);
      await request(h.app, 'GET', `/api/v1/moderation/cases/${caseId}`, mod.token);
      expect((await request(h.app, 'GET', url, mod.token)).statusCode).toBe(200);
      // Normal kullanıcıya gizli paylaşım hâlâ 404.
      expect((await request(h.app, 'GET', url, stranger.token)).statusCode).toBe(404);
      await request(h.app, 'POST', `/api/v1/moderation/cases/${caseId}/suspend`, mod.token);
      expect((await request(h.app, 'GET', url, mod.token)).statusCode).toBe(404);
    });

    it('kendi şikayet ettiği kaydı moderatör göremez (404)', async () => {
      const share = await readyShare();
      await befriend(author.userId, mod.userId);
      expect((await reportShare(mod, share.id)).statusCode).toBe(201);
      const caseId = await caseIdOf({ shareId: share.id });
      const list = moderationCasesResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/moderation/cases', mod.token)).json(),
      );
      expect(list.items).toHaveLength(0);
      expect(
        (await request(h.app, 'GET', `/api/v1/moderation/cases/${caseId}`, mod.token)).statusCode,
      ).toBe(404);
      expect(
        (await request(h.app, 'POST', `/api/v1/moderation/cases/${caseId}/dismiss`, mod.token))
          .statusCode,
      ).toBe(404);
    });

    it('16.3 reddet: otomatik gizli paylaşım NORMAL olur, şikayetçiden gizli kalır; ikinci kez 409', async () => {
      const { share, caseId } = await hiddenShareCase();
      const res = await request(
        h.app,
        'POST',
        `/api/v1/moderation/cases/${caseId}/dismiss`,
        mod.token,
      );
      expect(res.statusCode, res.body).toBe(200);
      expect(moderationCaseResultResponseSchema.parse(res.json()).case).toMatchObject({
        id: caseId,
        status: 'RESOLVED',
        outcome: 'DISMISSED',
      });
      expect(await visibility(share.id)).toBe('NORMAL');
      const action = await prisma.moderationAction.findFirst({ where: { action: 'DISMISS' } });
      expect(action?.shareRestored).toBe(true);
      expect((await request(h.app, 'GET', `/api/v1/shares/${share.id}`, r1.token)).statusCode).toBe(
        404,
      );
      const again = await request(
        h.app,
        'POST',
        `/api/v1/moderation/cases/${caseId}/dismiss`,
        mod.token,
      );
      expect(again.statusCode).toBe(409);
      expect(again.json().error.code).toBe('CASE_CLOSED');
    });

    it('16.4 paylaşımı kaldır: paylaşım silinir, SHARE_REMOVED bildirimi; kullanıcı kaydında 409', async () => {
      const { share, caseId } = await hiddenShareCase();
      const res = await request(
        h.app,
        'POST',
        `/api/v1/moderation/cases/${caseId}/remove-share`,
        mod.token,
      );
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().case.outcome).toBe('SHARE_REMOVED');
      expect(await prisma.share.count({ where: { id: share.id } })).toBe(0);
      const notes = await request(h.app, 'GET', '/api/v1/notifications', author.token);
      expect(notes.json().items.map((n: { type: string }) => n.type)).toContain('SHARE_REMOVED');

      expect((await reportUser(r1, stranger.userId)).statusCode).toBe(201);
      const userCase = await caseIdOf({ userId: stranger.userId });
      const na = await request(
        h.app,
        'POST',
        `/api/v1/moderation/cases/${userCase}/remove-share`,
        mod.token,
      );
      expect(na.statusCode).toBe(409);
      expect(na.json().error.code).toBe('ACTION_NOT_AVAILABLE');
    });

    it('sahip hakkındaki kayıt: moderatöre 404; sahip ABOUT_SELF görür, kendini askıya alamaz', async () => {
      await setRole(author, 'OWNER');
      const { caseId } = await hiddenShareCase();
      expect(
        (await request(h.app, 'GET', `/api/v1/moderation/cases/${caseId}`, mod.token)).statusCode,
      ).toBe(404);
      expect(
        (await request(h.app, 'POST', `/api/v1/moderation/cases/${caseId}/remove-share`, mod.token))
          .statusCode,
      ).toBe(404);
      const detail = moderationCaseDetailResponseSchema.parse(
        (await request(h.app, 'GET', `/api/v1/moderation/cases/${caseId}`, author.token)).json(),
      );
      expect(detail.case.conflictFlag).toBe('ABOUT_SELF');
      expect(detail.case.availableActions).toEqual(['DISMISS', 'REMOVE_SHARE']);
      // Hedef sahip: moderatör sayılmaz.
      expect(detail.case.targetIsModerator).toBe(false);
      const self = await request(
        h.app,
        'POST',
        `/api/v1/moderation/cases/${caseId}/suspend`,
        author.token,
      );
      expect(self.statusCode).toBe(403);
    });

    it('16.5 askıya al: oturumlar silinir, paylaşım SUSPENSION_HIDDEN; 16.6 listede; 16.7 kaldır', async () => {
      const { share, caseId } = await hiddenShareCase();
      const res = await request(
        h.app,
        'POST',
        `/api/v1/moderation/cases/${caseId}/suspend`,
        mod.token,
      );
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().case.outcome).toBe('ACCOUNT_SUSPENDED');
      expect((await request(h.app, 'GET', '/api/v1/me', author.token)).statusCode).toBe(401);
      expect(await visibility(share.id)).toBe('SUSPENSION_HIDDEN');
      const target = await prisma.user.findUnique({ where: { id: author.userId } });
      expect(target).toMatchObject({ suspendedAt: NOW, suspendedById: mod.userId });

      const list = suspendedUsersResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/moderation/suspended-users', mod.token)).json(),
      );
      expect(list.items).toEqual([
        {
          userId: author.userId,
          username: author.username,
          displayName: 'Ayşe K.',
          suspendedAt: NOW.toISOString(),
          suspendedByUsername: mod.username,
          suspendedByDeleted: false,
          canUnsuspend: true,
        },
      ]);

      const un = await request(
        h.app,
        'POST',
        `/api/v1/moderation/suspended-users/${author.userId}/unsuspend`,
        mod.token,
      );
      expect(un.statusCode, un.body).toBe(204);
      expect(
        (await prisma.user.findUnique({ where: { id: author.userId } }))?.suspendedAt,
      ).toBeNull();
      const actions = await prisma.moderationAction.findMany({
        where: {
          targetUserId: author.userId,
          action: { in: ['SUSPEND_ACCOUNT', 'UNSUSPEND_ACCOUNT'] },
        },
      });
      expect(actions).toHaveLength(2);
      expect(actions.every((a) => a.retentionStartsAt !== null)).toBe(true);
      // Paylaşım askı kalksa da arkadaşlara dönmez.
      expect(await visibility(share.id)).toBe('SUSPENSION_HIDDEN');
      const again = await request(
        h.app,
        'POST',
        `/api/v1/moderation/suspended-users/${author.userId}/unsuspend`,
        mod.token,
      );
      expect(again.statusCode).toBe(404);
    });

    it('16.6 askıya alan moderatör hesabını silince açık askı satırında adı kalmaz (Y1o K-1)', async () => {
      const mod2 = await registerAndVerify(h);
      await setRole(mod2, 'MODERATOR');
      // mod: açık askı (author) + kapalı eylem (DISMISS); mod2: açık askı (stranger).
      const { caseId } = await hiddenShareCase();
      const suspendByMod = `/api/v1/moderation/cases/${caseId}/suspend`;
      expect((await request(h.app, 'POST', suspendByMod, mod.token)).statusCode).toBe(200);
      expect((await reportUser(r1, stranger.userId)).statusCode).toBe(201);
      const strangerCase = await caseIdOf({ userId: stranger.userId });
      const suspendByMod2 = `/api/v1/moderation/cases/${strangerCase}/suspend`;
      expect((await request(h.app, 'POST', suspendByMod2, mod2.token)).statusCode).toBe(200);
      expect((await reportUser(r1, r2.userId)).statusCode).toBe(201);
      const dismissCaseId = await caseIdOf({ userId: r2.userId });
      const dismiss = `/api/v1/moderation/cases/${dismissCaseId}/dismiss`;
      expect((await request(h.app, 'POST', dismiss, mod.token)).statusCode).toBe(200);

      await prisma.$transaction((tx) => deleteAccountTx(tx, TEST_CONFIG, mod.userId, NOW));

      const openOfAuthor = await prisma.moderationAction.findMany({
        where: { targetUserId: author.userId, action: 'SUSPEND_ACCOUNT' },
      });
      expect(openOfAuthor).toHaveLength(1);
      expect(openOfAuthor[0]).toMatchObject({
        actorId: null,
        actorUsername: DELETED_ACTOR_USERNAME,
        retentionStartsAt: null,
      });
      // Diğer kayıtlar değişmez: başka moderatörün açık askısı ve silinenin kapalı eylemi.
      const strangerRow = await prisma.moderationAction.findFirst({
        where: { targetUserId: stranger.userId, action: 'SUSPEND_ACCOUNT' },
      });
      expect(strangerRow).toMatchObject({ actorId: mod2.userId, actorUsername: mod2.username });
      const dismissRow = await prisma.moderationAction.findFirst({
        where: { caseId: dismissCaseId, action: 'DISMISS' },
      });
      expect(dismissRow).toMatchObject({ actorId: null, actorUsername: mod.username });
      expect(
        await prisma.moderationAction.count({
          where: {
            actorUsername: mod.username,
            action: 'SUSPEND_ACCOUNT',
            retentionStartsAt: null,
          },
        }),
      ).toBe(0);

      const list = suspendedUsersResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/moderation/suspended-users', mod2.token)).json(),
      );
      const byId = new Map(list.items.map((i) => [i.userId, i]));
      expect(byId.get(author.userId)).toMatchObject({
        suspendedByUsername: null,
        suspendedByDeleted: true,
      });
      expect(byId.get(stranger.userId)).toMatchObject({
        suspendedByUsername: mod2.username,
        suspendedByDeleted: false,
      });
    });

    it('moderatörü yalnız sahip askıya alır; askısını da yalnız sahip kaldırır', async () => {
      const other = await registerAndVerify(h);
      await setRole(other, 'MODERATOR');
      expect((await reportUser(r1, other.userId)).statusCode).toBe(201);
      const caseId = await caseIdOf({ userId: other.userId });
      const detail = moderationCaseDetailResponseSchema.parse(
        (await request(h.app, 'GET', `/api/v1/moderation/cases/${caseId}`, mod.token)).json(),
      );
      expect(detail.case.availableActions).toEqual(['DISMISS']);
      // Moderatöre de döner: SUSPEND'in yokluğu bunu zaten gösteriyor (sızıntı değil).
      expect(detail.case.targetIsModerator).toBe(true);
      expect(detail.case.reports[0]!.friendRequests30d).toBe(0);
      const denied = await request(
        h.app,
        'POST',
        `/api/v1/moderation/cases/${caseId}/suspend`,
        mod.token,
      );
      expect(denied.statusCode).toBe(403);

      const owner = await registerAndVerify(h);
      await setRole(owner, 'OWNER');
      // Sahip açınca: askı onayında "Moderatörlük yetkisi de kalkar." (g6-ayarlar-10).
      const ownerDetail = moderationCaseDetailResponseSchema.parse(
        (await request(h.app, 'GET', `/api/v1/moderation/cases/${caseId}`, owner.token)).json(),
      );
      expect(ownerDetail.case.targetIsModerator).toBe(true);
      expect(ownerDetail.case.availableActions).toEqual(['DISMISS', 'SUSPEND']);
      const ok = await request(
        h.app,
        'POST',
        `/api/v1/moderation/cases/${caseId}/suspend`,
        owner.token,
      );
      expect(ok.statusCode, ok.body).toBe(200);
      const suspended = await prisma.user.findUnique({ where: { id: other.userId } });
      expect(suspended).toMatchObject({ role: 'USER', suspendedWasModerator: true });

      const list = suspendedUsersResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/moderation/suspended-users', mod.token)).json(),
      );
      expect(list.items[0]).toMatchObject({ userId: other.userId, canUnsuspend: false });
      const modUn = await request(
        h.app,
        'POST',
        `/api/v1/moderation/suspended-users/${other.userId}/unsuspend`,
        mod.token,
      );
      expect(modUn.statusCode).toBe(403);
      const ownerUn = await request(
        h.app,
        'POST',
        `/api/v1/moderation/suspended-users/${other.userId}/unsuspend`,
        owner.token,
      );
      expect(ownerUn.statusCode).toBe(204);
      // Rol geri gelmez.
      expect((await prisma.user.findUnique({ where: { id: other.userId } }))?.role).toBe('USER');
    });

    it('OWN_REPORT: sahibin şikayet ettiği kaydı başka moderatör görebiliyorsa sahip görmez', async () => {
      await setRole(r1, 'OWNER');
      const share = await readyShare();
      expect((await reportShare(r1, share.id)).statusCode).toBe(201);
      const caseId = await caseIdOf({ shareId: share.id });
      const detailUrl = `/api/v1/moderation/cases/${caseId}`;
      // `mod` görebiliyor: sahibe 404, listede yok.
      expect((await request(h.app, 'GET', detailUrl, r1.token)).statusCode).toBe(404);
      const list = moderationCasesResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/moderation/cases', r1.token)).json(),
      );
      expect(list.items).toHaveLength(0);
      expect((await request(h.app, 'GET', detailUrl, mod.token)).statusCode).toBe(200);

      // Tek moderatör de şikayetçi olunca kaydı görebilecek başka moderatör kalmaz: sahip görür.
      await befriend(author.userId, mod.userId);
      expect((await reportShare(mod, share.id)).statusCode).toBe(201);
      expect((await request(h.app, 'GET', detailUrl, mod.token)).statusCode).toBe(404);
      const own = await request(h.app, 'GET', detailUrl, r1.token);
      expect(own.statusCode, own.body).toBe(200);
      expect(moderationCaseDetailResponseSchema.parse(own.json()).case.conflictFlag).toBe(
        'OWN_REPORT',
      );

      // Kaydın hedefi olan moderatör "başka moderatör" sayılmaz.
      const other = await registerAndVerify(h);
      await setRole(other, 'MODERATOR');
      expect((await request(h.app, 'GET', detailUrl, r1.token)).statusCode).toBe(404);
      await setRole(other, 'USER');
      await setRole(author, 'MODERATOR');
      expect((await request(h.app, 'GET', detailUrl, r1.token)).statusCode).toBe(200);
      const dismissed = await request(h.app, 'POST', `${detailUrl}/dismiss`, r1.token);
      expect(dismissed.statusCode, dismissed.body).toBe(200);
      const action = await prisma.moderationAction.findFirst({ where: { action: 'DISMISS' } });
      expect(action?.conflictFlag).toBe('OWN_REPORT');
    });

    it('9.1 kullanıcı kaydı: report_shares dışındaki paylaşımın medyası moderatöre 404', async () => {
      const before = await readyShare();
      expect((await reportUser(r1, author.userId)).statusCode).toBe(201);
      h.clock.set(new Date(NOW.getTime() + 60_000));
      const after = await readyShare();
      const caseId = await caseIdOf({ userId: author.userId });
      const detail = moderationCaseDetailResponseSchema.parse(
        (await request(h.app, 'GET', `/api/v1/moderation/cases/${caseId}`, mod.token)).json(),
      );
      expect(detail.case.user?.shares.map((s) => s.id)).toEqual([before.id]);
      const media = (s: Share) => `/api/v1/media/${s.photo!.mediaId}/small`;
      expect((await request(h.app, 'GET', media(before), mod.token)).statusCode).toBe(200);
      expect((await request(h.app, 'GET', media(after), mod.token)).statusCode).toBe(404);
      // Paylaşımın sahibi ikisini de görür.
      expect((await request(h.app, 'GET', media(after), author.token)).statusCode).toBe(200);
    });

    it('engellediğimin şikayeti: report_shares boş kalır', async () => {
      await befriend(r2.userId, stranger.userId);
      await readyShare(stranger);
      const block = await request(h.app, 'POST', '/api/v1/blocks', r2.token, {
        userId: stranger.userId,
      });
      expect(block.statusCode, block.body).toBeLessThan(300);
      const res = await reportUser(r2, stranger.userId);
      expect(res.statusCode, res.body).toBe(201);
      const rep = await prisma.report.findFirst({ where: { reporterId: r2.userId } });
      expect(await prisma.reportShare.count({ where: { reportId: rep!.id } })).toBe(0);
      const caseId = await caseIdOf({ userId: stranger.userId });
      const detail = moderationCaseDetailResponseSchema.parse(
        (await request(h.app, 'GET', `/api/v1/moderation/cases/${caseId}`, mod.token)).json(),
      );
      expect(detail.case.user?.shares).toEqual([]);
    });

    it('9.1 moderatör dalı gardırop fotoğrafını kapsamaz: 404', async () => {
      const install = randomUUID();
      const up = await upload(h.app, author.token, red, { install });
      expect(up.statusCode, up.body).toBe(202);
      await runQueued(h.jobs, mediaDeps(prisma, h.clock, storage), JOBS.itemProcess);
      const photo = await prisma.mediaFile.findFirst({
        where: { ownerId: author.userId, kind: 'ITEM_PHOTO' },
      });
      expect(photo?.processedAt).not.toBeNull();
      const url = `/api/v1/media/${photo!.id}/small`;
      expect((await request(h.app, 'GET', url, author.token)).statusCode).toBe(200);
      expect((await reportUser(r1, author.userId)).statusCode).toBe(201);
      const caseId = await caseIdOf({ userId: author.userId });
      expect(
        (await request(h.app, 'GET', `/api/v1/moderation/cases/${caseId}`, mod.token)).statusCode,
      ).toBe(200);
      expect((await request(h.app, 'GET', url, mod.token)).statusCode).toBe(404);
    });

    it('7 günden eski hesap kayan 24 saatte 20 şikayet: 21. → 429 REPORT_LIMIT', async () => {
      await prisma.user.update({
        where: { id: r1.userId },
        data: { createdAt: new Date(NOW.getTime() - 8 * 24 * HOUR_MS) },
      });
      // Son 24 saatte kabul edilmiş 19 şikayet (sonuçlanmış kullanıcı kayıtlarında).
      await prisma.$executeRaw`
        WITH c AS (
          INSERT INTO moderation_cases (target_type, target_username, first_report_at, status,
                                        outcome, resolved_at)
          SELECT 'USER', 'eski' || g, ${new Date(NOW.getTime() - HOUR_MS)}, 'RESOLVED',
                 'DISMISSED', ${NOW}
            FROM generate_series(1, 19) g
          RETURNING id)
        INSERT INTO reports (case_id, target_type, reporter_id, reason, description,
                             friend_requests_30d, created_at)
        SELECT c.id, 'USER', ${r1.userId}::uuid, 'OTHER', '', 0,
               ${new Date(NOW.getTime() - HOUR_MS)} FROM c`;
      // Daha eski şikayet sayılmaz.
      await prisma.$executeRaw`
        WITH c AS (
          INSERT INTO moderation_cases (target_type, target_username, first_report_at, status,
                                        outcome, resolved_at)
          VALUES ('USER', 'cok-eski', ${new Date(NOW.getTime() - 25 * HOUR_MS)}, 'RESOLVED',
                  'DISMISSED', ${NOW})
          RETURNING id)
        INSERT INTO reports (case_id, target_type, reporter_id, reason, description,
                             friend_requests_30d, created_at)
        SELECT c.id, 'USER', ${r1.userId}::uuid, 'OTHER', '', 0,
               ${new Date(NOW.getTime() - 25 * HOUR_MS)} FROM c`;
      expect((await reportUser(r1, author.userId)).statusCode).toBe(201);
      const limited = await reportUser(r1, r2.userId);
      expect(limited.statusCode).toBe(429);
      expect(limited.json().error.code).toBe('REPORT_LIMIT');
      // En eski sayılan şikayet 1 saat önce: 23 saat sonra yer açılır.
      expect(Number(limited.headers['retry-after'])).toBe(23 * 3600);
      const share = await readyShare();
      expect((await reportShare(r1, share.id)).statusCode).toBe(429);
    });

    it('kapanıp yeniden açılan kayıt: ikinci açılış ikinci VIEW_CASE satırı', async () => {
      expect((await reportUser(r1, stranger.userId)).statusCode).toBe(201);
      const first = await caseIdOf({ userId: stranger.userId });
      expect(
        (await request(h.app, 'GET', `/api/v1/moderation/cases/${first}`, mod.token)).statusCode,
      ).toBe(200);
      expect(
        (await request(h.app, 'POST', `/api/v1/moderation/cases/${first}/dismiss`, mod.token))
          .statusCode,
      ).toBe(200);
      expect((await reportUser(r1, stranger.userId)).statusCode).toBe(201);
      const second = await caseIdOf({ userId: stranger.userId });
      expect(second).not.toBe(first);
      expect(
        (await request(h.app, 'GET', `/api/v1/moderation/cases/${second}`, mod.token)).statusCode,
      ).toBe(200);
      const views = await prisma.moderationAction.findMany({
        where: { action: 'VIEW_CASE', actorId: mod.userId },
        orderBy: { createdAt: 'asc' },
      });
      expect(views.map((v) => v.caseId).sort()).toEqual([first, second].sort());
    });

    it('sahibin otomatik gizlenen paylaşımını moderatör geri açamaz (404, AUTO_HIDDEN kalır)', async () => {
      await setRole(author, 'OWNER');
      const { share, caseId } = await hiddenShareCase();
      expect(await visibility(share.id)).toBe('AUTO_HIDDEN');
      const res = await request(
        h.app,
        'POST',
        `/api/v1/moderation/cases/${caseId}/dismiss`,
        mod.token,
      );
      expect(res.statusCode).toBe(404);
      expect(await visibility(share.id)).toBe('AUTO_HIDDEN');
      expect(await prisma.moderationAction.count({ where: { action: 'DISMISS' } })).toBe(0);
      expect((await prisma.moderationCase.findUnique({ where: { id: caseId } }))?.status).toBe(
        'OPEN',
      );
      // Sahip kendi kaydını reddedebilir; paylaşım geri açılır.
      const own = await request(
        h.app,
        'POST',
        `/api/v1/moderation/cases/${caseId}/dismiss`,
        author.token,
      );
      expect(own.statusCode, own.body).toBe(200);
      expect(await visibility(share.id)).toBe('NORMAL');
    });

    it('silinen hedefin kaydı CONTENT_DELETED ile kapanır; açık kayıt yoksa eylem 404', async () => {
      const { caseId } = await hiddenShareCase();
      await request(h.app, 'POST', '/api/v1/me/account-deletion', author.token, {
        password: 'uzun-bir-sifre',
        confirm: true,
      });
      const kase = await prisma.moderationCase.findUnique({ where: { id: caseId } });
      expect(kase).toMatchObject({ status: 'RESOLVED', outcome: 'CONTENT_DELETED' });
      const res = await request(
        h.app,
        'POST',
        `/api/v1/moderation/cases/${caseId}/suspend`,
        mod.token,
      );
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('CASE_CLOSED');
      expect(
        (await request(h.app, 'POST', `/api/v1/moderation/cases/${ZERO}/dismiss`, mod.token))
          .statusCode,
      ).toBe(404);
    });
  });
});
