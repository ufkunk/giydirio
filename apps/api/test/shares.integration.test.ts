// K7 içerik uçları gerçek Postgres ile: 12.3-12.6 paylaşım ve `share.process`, 13.1-13.4 akış ve
// beğeni, 14.1-14.2 bildirimler, 9.1 paylaşım medyası. Odak: arkadaş olmayan paylaşımı ve medyasını
// göremez; engel, askı, şikayet (`hidden_shares`) ve gizleme (`visibility`) kancaları; beğeni sayısı
// = beğenenler listesi; e-posta hiçbir yanıtta yok.
import { randomUUID } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  feedResponseSchema,
  likeResponseSchema,
  likesResponseSchema,
  notificationsResponseSchema,
  shareResponseSchema,
  sharesPageResponseSchema,
  wardrobeItemResponseSchema,
  type ItemCategory,
  type Share,
} from '@kombin/contract';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import { DeadlineExceeded, handleShareProcess, StagedMoveFailed } from '../src/jobs/media-jobs.ts';
import { purgeDeletedMedia } from '../src/jobs/media-purge.ts';
import { sweepProcessingShares } from '../src/jobs/media-sweep.ts';
import { JOBS } from '../src/jobs/queues.ts';
import { HOUR_MS } from '../src/lib/clock.ts';
import { ContentError, processSharePhoto } from '../src/media/image.ts';
import type { MediaStorage } from '../src/media/storage.ts';
import { outfitKey } from '../src/outfits/outfit.ts';
import { buildAuthApp, nextIp, registerAndVerify, type AuthHarness } from './auth-helpers.ts';
import {
  FakeClock,
  K7_TABLES,
  createTestMediaStorage,
  createTestPrisma,
  describeDb,
  truncate,
} from './helpers.ts';
import {
  abortWhileReading,
  counter,
  failingRefundStore,
  fillFailuresMidway,
  insertItem,
  mediaDeps,
  multipart,
  opsCount,
  request,
  runQueued,
  silentLog,
  slowPayload,
  slowRemove,
  solidJpeg,
  upload,
  uploadFileCount,
} from './wardrobe-helpers.ts';

const NOW = new Date('2026-12-15T09:10:00.000Z');

type User = { token: string; userId: string; email: string; username: string };

function expectNoEmail(res: LightMyRequestResponse): void {
  expect(res.body).not.toMatch(/@ornek\.test/);
}

describeDb('paylaşım, akış, beğeni ve bildirimler (Postgres, K7)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;
  let storage: MediaStorage;
  let me: User;
  let friend: User;
  let stranger: User;
  let red: Buffer;

  beforeAll(async () => {
    prisma = createTestPrisma();
    red = await solidJpeg();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K7_TABLES);
    storage = createTestMediaStorage();
    h = await buildAuthApp(prisma, {
      clock: new FakeClock(NOW),
      media: storage,
      capacity: { current: () => Promise.resolve({ registrationOpen: true, uploadsOpen: true }) },
    });
    me = await registerAndVerify(h);
    friend = await registerAndVerify(h);
    stranger = await registerAndVerify(h);
    await befriend(me.userId, friend.userId);
  });
  afterEach(async () => {
    await h.app.close();
  });

  const deps = (extra = {}) => mediaDeps(prisma, h.clock, storage, extra);
  const processShares = (extra = {}) => runQueued(h.jobs, deps(extra), JOBS.shareProcess);

  function befriend(a: string, b: string) {
    return prisma.$executeRaw`
      INSERT INTO friendships (user_low_id, user_high_id, created_at)
      VALUES (LEAST(${a}::uuid, ${b}::uuid), GREATEST(${a}::uuid, ${b}::uuid), ${NOW})`;
  }

  /** Yükle + işle → READY parça (gerçek medya dosyalarıyla), kategori atanmış. */
  async function readyItem(owner: User, category: ItemCategory) {
    const res = await upload(h.app, owner.token, red);
    expect(res.statusCode, res.body).toBe(202);
    await runQueued(h.jobs, deps(), JOBS.itemProcess);
    const id = res.json().item.id as string;
    await prisma.wardrobeItem.update({ where: { id }, data: { category } });
    const get = await request(h.app, 'GET', `/api/v1/wardrobe/items/${id}`, owner.token);
    return wardrobeItemResponseSchema.parse(get.json()).item;
  }

  /** Doğrudan "Bunu giydim" kaydı. */
  async function wearLog(
    ownerId: string,
    items: { id: string; category: ItemCategory }[],
    createdAt = NOW,
  ) {
    const log = await prisma.wearLog.create({
      data: {
        userId: ownerId,
        localDate: new Date('2026-12-15T00:00:00.000Z'),
        outfitKey: new Uint8Array(outfitKey(items)),
        activity: 'WORK_SCHOOL',
        tempMaxC: 13.8,
        precipitation: true,
        createdAt,
      },
    });
    await prisma.wearLogItem.createMany({
      data: items.map((i) => ({ wearLogId: log.id, wardrobeItemId: i.id, slot: i.category })),
    });
    return log.id;
  }

  /** Medyasız parçalarla kayıt (kopyası atlanır). */
  async function bareLog(ownerId: string) {
    const top = await insertItem(prisma, ownerId, { category: 'TOP' });
    const bottom = await insertItem(prisma, ownerId, { category: 'BOTTOM' });
    const items = [
      { id: top.id, category: 'TOP' as const },
      { id: bottom.id, category: 'BOTTOM' as const },
    ];
    return { logId: await wearLog(ownerId, items), top, bottom };
  }

  function postShare(
    token: string,
    fields: Record<string, string>,
    image: Buffer | null = red,
    key = randomUUID(),
  ) {
    const body = multipart(fields, image ? { field: 'photo', data: image } : null);
    return h.app.inject({
      method: 'POST',
      url: '/api/v1/shares',
      payload: body.payload,
      headers: {
        authorization: `Bearer ${token}`,
        'x-forwarded-for': nextIp(),
        'content-type': body.contentType,
        'idempotency-key': key,
      },
    });
  }

  /** Medyasız parçalı kayıttan READY paylaşım. */
  async function readyShare(owner: User = me, caption = 'Bugün ofiste'): Promise<Share> {
    const { logId } = await bareLog(owner.userId);
    const res = await postShare(owner.token, { wearLogId: logId, caption, itemIds: '[]' });
    expect(res.statusCode, res.body).toBe(202);
    await processShares();
    const get = await request(h.app, 'GET', `/api/v1/shares/${res.json().share.id}`, owner.token);
    const share = shareResponseSchema.parse(get.json()).share;
    expect(share.status).toBe('READY');
    return share;
  }

  const media = (token: string, mediaId: string, size: 'small' | 'large') =>
    request(h.app, 'GET', `/api/v1/media/${mediaId}/${size}`, token);
  const getShare = (token: string, id: string) =>
    request(h.app, 'GET', `/api/v1/shares/${id}`, token);

  describe('kimlik doğrulama', () => {
    it.each([
      ['POST', '/api/v1/shares'],
      ['GET', '/api/v1/shares/00000000-0000-4000-8000-000000000000'],
      ['PATCH', '/api/v1/shares/00000000-0000-4000-8000-000000000000'],
      ['DELETE', '/api/v1/shares/00000000-0000-4000-8000-000000000000'],
      ['GET', '/api/v1/feed'],
      ['PUT', '/api/v1/shares/00000000-0000-4000-8000-000000000000/like'],
      ['DELETE', '/api/v1/shares/00000000-0000-4000-8000-000000000000/like'],
      ['GET', '/api/v1/shares/00000000-0000-4000-8000-000000000000/likes'],
      ['GET', '/api/v1/notifications'],
      ['POST', '/api/v1/notifications/read'],
    ] as const)('%s %s jetonsuz 401', async (method, url) => {
      expect((await request(h.app, method, url, null)).statusCode).toBe(401);
    });
  });

  // ---------------------------------------------------------------- 12.3 + share.process
  describe('12.3 POST /shares ve share.process', () => {
    it('202 PROCESSING → READY; kopya yeni adlı küçük dosya; arkadaş görür, yabancı ve medya 404', async () => {
      const top = await readyItem(me, 'TOP');
      const bottom = await readyItem(me, 'BOTTOM');
      const logId = await wearLog(me.userId, [
        { id: top.id, category: 'TOP' },
        { id: bottom.id, category: 'BOTTOM' },
      ]);
      const key = randomUUID();
      const res = await postShare(
        me.token,
        { wearLogId: logId, caption: 'Bugün ofiste', itemIds: JSON.stringify([bottom.id]) },
        red,
        key,
      );
      expect(res.statusCode, res.body).toBe(202);
      const created = shareResponseSchema.parse(res.json()).share;
      expect(created).toMatchObject({ status: 'PROCESSING', photo: null, items: [] });
      // Aynı anahtar: 200 aynı kayıt, gövde okunmaz.
      const again = await postShare(me.token, { wearLogId: logId, itemIds: '[]' }, null, key);
      expect(again.statusCode).toBe(200);
      expect(again.json().share.id).toBe(created.id);
      // READY olmadan arkadaş göremez.
      expect((await getShare(friend.token, created.id)).statusCode).toBe(404);

      expect(await processShares()).toBe(1);
      const own = shareResponseSchema.parse((await getShare(me.token, created.id)).json()).share;
      expect(own.status).toBe('READY');
      expect(own.photo).not.toBeNull();
      expect(own.items).toHaveLength(1);
      expect(own.items[0]).toMatchObject({ category: 'BOTTOM', position: 0 });
      expect(own.own).toMatchObject({
        visibility: 'NORMAL',
        canEditCaption: true,
        wearLogId: logId,
      });
      const copyId = own.items[0]!.copy.mediaId;
      expect(copyId).not.toBe(bottom.photo!.mediaId);
      const copyRow = await prisma.mediaFile.findUniqueOrThrow({ where: { id: copyId } });
      expect(copyRow.storageKey).toMatch(/^copies\//);

      const seen = await getShare(friend.token, created.id);
      expect(seen.statusCode).toBe(200);
      expect(shareResponseSchema.parse(seen.json()).share.own).toBeNull();
      expectNoEmail(seen);
      expect((await getShare(stranger.token, created.id)).statusCode).toBe(404);

      // Medya: arkadaş paylaşım fotoğrafı ve kopyayı (yalnız small) görür; gardırop fotoğrafını göremez.
      expect((await media(friend.token, own.photo!.mediaId, 'large')).statusCode).toBe(200);
      expect((await media(friend.token, copyId, 'small')).statusCode).toBe(200);
      expect((await media(friend.token, copyId, 'large')).statusCode).toBe(404);
      expect((await media(friend.token, bottom.photo!.mediaId, 'small')).statusCode).toBe(404);
      expect((await media(stranger.token, own.photo!.mediaId, 'small')).statusCode).toBe(404);
      expect((await media(stranger.token, copyId, 'small')).statusCode).toBe(404);
      expect((await request(h.app, 'GET', `/api/v1/media/${copyId}/small`, null)).statusCode).toBe(
        401,
      );

      // READY → arkadaşa FRIEND_NEW_SHARE; yabancıya yok.
      const notes = notificationsResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/notifications', friend.token)).json(),
      );
      expect(notes.items).toMatchObject([
        { type: 'FRIEND_NEW_SHARE', actor: { id: me.userId }, share: { id: created.id } },
      ]);
      expectNoEmail(await request(h.app, 'GET', '/api/v1/notifications', friend.token));
      expect(await prisma.notification.count({ where: { recipientId: stranger.userId } })).toBe(0);
    });

    it('hatalar: 404 başkasının kaydı, 422 INVALID_SHARE_ITEMS, 400 itemIds, 409 ALREADY_SHARED, 409 pencere', async () => {
      const mine = await bareLog(me.userId);
      const theirs = await bareLog(stranger.userId);
      const notMine = await postShare(me.token, { wearLogId: theirs.logId, itemIds: '[]' });
      expect(notMine.statusCode).toBe(404);
      // Başkasının parçası → 422; hiçbir satır oluşmaz.
      const foreign = await postShare(me.token, {
        wearLogId: mine.logId,
        itemIds: JSON.stringify([theirs.top.id]),
      });
      expect(foreign.json().error.code).toBe('INVALID_SHARE_ITEMS');
      // Kendi başka parçam → 422.
      const other = await insertItem(prisma, me.userId, { category: 'SHOES' });
      expect(
        (
          await postShare(me.token, { wearLogId: mine.logId, itemIds: JSON.stringify([other.id]) })
        ).json().error.code,
      ).toBe('INVALID_SHARE_ITEMS');
      expect(await prisma.share.count()).toBe(0);
      // Biçim: JSON değil, yinelenen → 400.
      expect((await postShare(me.token, { wearLogId: mine.logId, itemIds: 'x' })).statusCode).toBe(
        400,
      );
      const dup = JSON.stringify([mine.top.id, mine.top.id]);
      expect((await postShare(me.token, { wearLogId: mine.logId, itemIds: dup })).statusCode).toBe(
        400,
      );
      // Fotoğraf yok → 400; görsel değil → 422.
      expect(
        (await postShare(me.token, { wearLogId: mine.logId, itemIds: '[]' }, null)).statusCode,
      ).toBe(400);
      expect(
        (
          await postShare(me.token, { wearLogId: mine.logId, itemIds: '[]' }, Buffer.from('metin'))
        ).json().error.code,
      ).toBe('UNSUPPORTED_IMAGE_TYPE');

      // Hiç var olmamış kimlik sessizce çıkar; gizlenen parça (top) kopyalanmaz.
      const ok = await postShare(me.token, {
        wearLogId: mine.logId,
        itemIds: JSON.stringify([randomUUID(), mine.bottom.id]),
      });
      expect(ok.statusCode, ok.body).toBe(202);
      expect(await prisma.shareItemCopy.count()).toBe(1);
      const twice = await postShare(me.token, { wearLogId: mine.logId, itemIds: '[]' });
      expect(twice.json().error.code).toBe('ALREADY_SHARED');

      const late = await bareLog(me.userId);
      h.clock.advance(25 * HOUR_MS);
      expect(
        (await postShare(me.token, { wearLogId: late.logId, itemIds: '[]' })).json().error.code,
      ).toBe('SHARE_WINDOW_CLOSED');
      // Geçici yükleme dosyası kalmaz (yalnız kabul edilen paylaşımınki).
      expect(await prisma.mediaFile.count({ where: { kind: 'SHARE_PHOTO' } })).toBe(1);
    });

    it('eşzamanlı aynı Idempotency-Key: biri 202, biri 200, tek satır; 200 alanın geçici dosyası yanıttan önce silinir', async () => {
      const { logId } = await bareLog(me.userId);
      slowRemove(storage);
      const key = randomUUID();
      const fields = { wearLogId: logId, itemIds: '[]' };
      const results = await Promise.all([
        postShare(me.token, fields, red, key),
        postShare(me.token, fields, red, key),
      ]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([200, 202]);
      expect(results[0]!.json().share.id).toBe(results[1]!.json().share.id);
      expect(await prisma.share.count()).toBe(1);
      expect(await uploadFileCount(storage)).toBe(1); // yalnız kabul edilen dosya
    });

    it('bayt iadesi hata verirse kabul edilen paylaşım 202 kalır', async () => {
      const { logId } = await bareLog(me.userId);
      await h.app.close();
      const rateLimitStore = failingRefundStore(prisma);
      h = await buildAuthApp(prisma, {
        clock: new FakeClock(NOW),
        media: storage,
        rateLimitStore,
      });
      const body = multipart({ wearLogId: logId, itemIds: '[]' }, { field: 'photo', data: red });
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/shares',
        payload: slowPayload(body.payload, () => Promise.resolve()),
        headers: {
          authorization: `Bearer ${me.token}`,
          'x-forwarded-for': nextIp(),
          'content-type': body.contentType,
          'idempotency-key': randomUUID(),
        },
      });
      expect(res.statusCode, res.body).toBe(202);
      expect(rateLimitStore.subtract).toHaveBeenCalledOnce();
      expect(h.jobs.of(JOBS.shareProcess)).toHaveLength(1);
      expect(await uploadFileCount(storage)).toBe(1);
    });

    it('bağlantı gövde ortasında koparsa paylaşım, iş ve geçici dosya kalmaz; okunmayan bayt iade edilir', async () => {
      const { logId } = await bareLog(me.userId);
      await h.app.listen({ port: 0, host: '127.0.0.1' });
      const body = multipart(
        { wearLogId: logId, itemIds: '[]' },
        { field: 'photo', data: Buffer.alloc(1_500_000, 3) },
      );
      const sent = 600_000;
      const result = await abortWhileReading(h.app, storage, {
        method: 'POST',
        path: '/api/v1/shares',
        headers: {
          authorization: `Bearer ${me.token}`,
          'x-forwarded-for': nextIp(),
          'content-type': body.contentType,
          'idempotency-key': randomUUID(),
        },
        payload: body.payload,
        sent,
      });
      expect(result).toBe('closed');
      await vi.waitFor(
        async () => {
          expect(await uploadFileCount(storage)).toBe(0);
          const bytes = await counter(prisma, 'upload_bytes_hour');
          expect(bytes).toBeGreaterThan(0);
          expect(bytes).toBeLessThanOrEqual(sent);
        },
        { timeout: 5_000 },
      );
      expect(await prisma.share.count()).toBe(0);
      expect(await prisma.mediaFile.count()).toBe(0);
      expect(h.jobs.of(JOBS.shareProcess)).toHaveLength(0);
    });

    it('yasaklı açıklama 422 BANNED_CONTENT', async () => {
      await prisma.bannedWord.create({ data: { term: 'yasakli', matchMode: 'SUBSTRING' } });
      h.clock.advance(61_000); // yasaklı kelime önbelleği (60 sn)
      const { logId } = await bareLog(me.userId);
      const res = await postShare(me.token, {
        wearLogId: logId,
        caption: 'yasakli',
        itemIds: '[]',
      });
      expect(res.json().error.code).toBe('BANNED_CONTENT');
    });

    it('içerik hatası → FAILED: medya ve kopyalar silinir, günlük sayaç artar; yeni anahtarla yeniden', async () => {
      const { logId, bottom } = await bareLog(me.userId);
      const res = await postShare(me.token, {
        wearLogId: logId,
        itemIds: JSON.stringify([bottom.id]),
      });
      const id = res.json().share.id as string;
      await processShares({
        processSharePhoto: () => Promise.reject(new ContentError('decode')),
      });
      const failed = shareResponseSchema.parse((await getShare(me.token, id)).json()).share;
      expect(failed).toMatchObject({ status: 'FAILED', photo: null, items: [] });
      expect(await prisma.mediaFile.count({ where: { shareId: id } })).toBe(0);
      expect(await prisma.shareItemCopy.count({ where: { shareId: id } })).toBe(0);
      expect(await counter(prisma, 'upload_failed_day')).toBe(1);
      // FAILED paylaşım ALREADY_SHARED vermez; yeni denemede eski satır silinir.
      const retry = await postShare(me.token, { wearLogId: logId, itemIds: '[]' });
      expect(retry.statusCode, retry.body).toBe(202);
      expect(await prisma.share.count({ where: { id } })).toBe(0);
    });

    it('gövde yavaş gelirken günlük 20 dolarsa 429 UPLOAD_FAILURE_LIMIT (kilit altında); eski FAILED satır kalır, geçici dosya yok', async () => {
      const { logId } = await bareLog(me.userId);
      const first = await postShare(me.token, { wearLogId: logId, itemIds: '[]' });
      await processShares({ processSharePhoto: () => Promise.reject(new ContentError('decode')) });
      const files = await uploadFileCount(storage);
      await prisma.rateLimitCounter.deleteMany(); // ilk yüklemenin sayaçları beklemeyi yanıltmasın
      const body = multipart({ wearLogId: logId, itemIds: '[]' }, { field: 'photo', data: red });
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/shares',
        payload: slowPayload(body.payload, () =>
          fillFailuresMidway(prisma, deps().limiter, me.userId),
        ),
        headers: {
          authorization: `Bearer ${me.token}`,
          'x-forwarded-for': nextIp(),
          'content-type': body.contentType,
          'idempotency-key': randomUUID(),
        },
      });
      expect(res.statusCode, res.body).toBe(429);
      expect(res.json().error.code).toBe('UPLOAD_FAILURE_LIMIT');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(30); // gün sonuna kadar
      const rows = await prisma.share.findMany({ select: { id: true, status: true } });
      expect(rows).toEqual([{ id: first.json().share.id, status: 'FAILED' }]);
      expect(await uploadFileCount(storage)).toBe(files);
    });

    it('kaydın parçaları alan denetiminden sonra silinirse 404; aynı anahtarlı FAILED satır kalır', async () => {
      const { logId } = await bareLog(me.userId);
      const key = randomUUID();
      const first = await postShare(me.token, { wearLogId: logId, itemIds: '[]' }, red, key);
      await processShares({ processSharePhoto: () => Promise.reject(new ContentError('decode')) });
      const files = await uploadFileCount(storage);
      // `users` kilidi isteği son transaction'ın başında bekletir; kayıt o sırada silinir.
      const pending = await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${me.userId}::uuid FOR UPDATE`;
          const retry = postShare(me.token, { wearLogId: logId, itemIds: '[]' }, red, key).then(
            (r) => r,
          );
          await vi.waitFor(
            async () => {
              const [row] = await prisma.$queryRaw<{ n: number }[]>`
                SELECT count(*)::int AS n FROM pg_stat_activity
                 WHERE datname = current_database() AND wait_event_type = 'Lock'`;
              expect(row!.n).toBeGreaterThan(0);
            },
            { timeout: 5_000 },
          );
          await tx.wearLog.delete({ where: { id: logId } });
          return { retry };
        },
        { timeout: 10_000 },
      );
      const res = await pending.retry;
      expect(res.statusCode, res.body).toBe(404);
      const rows = await prisma.share.findMany({ select: { id: true, status: true } });
      expect(rows).toEqual([{ id: first.json().share.id, status: 'FAILED' }]);
      expect(await uploadFileCount(storage)).toBe(files);
    });

    it('saatlik süpürme 1 saattir PROCESSING kalan paylaşımı FAILED yapar', async () => {
      const { logId } = await bareLog(me.userId);
      const res = await postShare(me.token, { wearLogId: logId, itemIds: '[]' });
      h.clock.advance(2 * HOUR_MS);
      const result = await sweepProcessingShares(deps(), h.clock.now());
      expect(result).toEqual({ shares: 1, errors: 0 });
      const row = await prisma.share.findUniqueOrThrow({ where: { id: res.json().share.id } });
      expect(row.status).toBe('FAILED');
    });
  });

  // ---------------------------------------------------------------- 12.4-12.6
  describe('12.4-12.6 tekil paylaşım', () => {
    it('görünürlük kancaları: şikayet, gizleme, askı, engel, arkadaşlıktan çıkma → arkadaşa 404', async () => {
      const share = await readyShare();
      const url = `/api/v1/shares/${share.id}`;
      expect((await request(h.app, 'GET', url, friend.token)).statusCode).toBe(200);

      await prisma.hiddenShare.create({ data: { userId: friend.userId, shareId: share.id } });
      expect((await request(h.app, 'GET', url, friend.token)).statusCode).toBe(404);
      expect((await media(friend.token, share.photo!.mediaId, 'small')).statusCode).toBe(404);
      await prisma.hiddenShare.deleteMany();

      await prisma.share.update({
        where: { id: share.id },
        data: { visibility: 'AUTO_HIDDEN', autoHiddenAt: NOW },
      });
      expect((await request(h.app, 'GET', url, friend.token)).statusCode).toBe(404);
      const own = shareResponseSchema.parse((await request(h.app, 'GET', url, me.token)).json());
      expect(own.share.own).toMatchObject({ visibility: 'AUTO_HIDDEN', canEditCaption: false });
      expect((await media(me.token, share.photo!.mediaId, 'small')).statusCode).toBe(200);
      const patch = await request(h.app, 'PATCH', url, me.token, { caption: 'yeni' });
      expect(patch.json().error.code).toBe('SHARE_HIDDEN');
      await prisma.share.update({
        where: { id: share.id },
        data: { visibility: 'NORMAL', autoHiddenAt: null },
      });

      await prisma.user.update({ where: { id: me.userId }, data: { suspendedAt: NOW } });
      expect((await request(h.app, 'GET', url, friend.token)).statusCode).toBe(404);
      await prisma.user.update({ where: { id: me.userId }, data: { suspendedAt: null } });

      await prisma.userBlock.create({ data: { blockerId: friend.userId, blockedId: me.userId } });
      expect((await request(h.app, 'GET', url, friend.token)).statusCode).toBe(404);
      await prisma.userBlock.deleteMany();

      expect(
        (await request(h.app, 'DELETE', `/api/v1/friends/${me.userId}`, friend.token)).statusCode,
      ).toBe(204);
      expect((await request(h.app, 'GET', url, friend.token)).statusCode).toBe(404);
      expect((await media(friend.token, share.photo!.mediaId, 'small')).statusCode).toBe(404);
    });

    it('12.5: sahibi 200; arkadaş 403; yabancı 404; yasaklı 422; çok uzun 400', async () => {
      const share = await readyShare();
      const url = `/api/v1/shares/${share.id}`;
      const ok = await request(h.app, 'PATCH', url, me.token, { caption: 'Akşam yemeği' });
      expect(ok.statusCode, ok.body).toBe(200);
      expect(shareResponseSchema.parse(ok.json()).share.caption).toBe('Akşam yemeği');
      expect(
        (await request(h.app, 'PATCH', url, friend.token, { caption: 'x' })).json().error.code,
      ).toBe('FORBIDDEN');
      expect(
        (await request(h.app, 'PATCH', url, stranger.token, { caption: 'x' })).statusCode,
      ).toBe(404);
      expect(
        (await request(h.app, 'PATCH', url, me.token, { caption: 'a'.repeat(2201) })).statusCode,
      ).toBe(400);
      await prisma.bannedWord.create({ data: { term: 'yasakli', matchMode: 'SUBSTRING' } });
      h.clock.advance(61_000); // yasaklı kelime önbelleği (60 sn)
      expect(
        (await request(h.app, 'PATCH', url, me.token, { caption: 'yasakli' })).json().error.code,
      ).toBe('BANNED_CONTENT');
    });

    it('12.5: sahibin işlenen paylaşımı 404 (yazma READY ister)', async () => {
      const { logId } = await bareLog(me.userId);
      const res = await postShare(me.token, { wearLogId: logId, itemIds: '[]' });
      const patch = await request(
        h.app,
        'PATCH',
        `/api/v1/shares/${res.json().share.id}`,
        me.token,
        {
          caption: 'x',
        },
      );
      expect(patch.statusCode).toBe(404);
    });

    it('12.6: arkadaş 403, yabancı 404; sahibi 204 ve açık kayıt CONTENT_DELETED; medya 404', async () => {
      const share = await readyShare();
      const url = `/api/v1/shares/${share.id}`;
      const kase = await prisma.moderationCase.create({
        data: {
          targetType: 'SHARE',
          shareId: share.id,
          targetUserId: me.userId,
          targetUsername: me.username,
        },
      });
      expect((await request(h.app, 'DELETE', url, friend.token)).json().error.code).toBe(
        'FORBIDDEN',
      );
      expect((await request(h.app, 'DELETE', url, stranger.token)).statusCode).toBe(404);
      expect((await request(h.app, 'DELETE', url, me.token)).statusCode).toBe(204);
      expect(await prisma.share.count()).toBe(0);
      const closed = await prisma.moderationCase.findUniqueOrThrow({ where: { id: kase.id } });
      expect(closed).toMatchObject({
        status: 'RESOLVED',
        outcome: 'CONTENT_DELETED',
        shareId: null,
      });
      expect((await media(me.token, share.photo!.mediaId, 'small')).statusCode).toBe(404);
      expect((await request(h.app, 'DELETE', url, me.token)).statusCode).toBe(404);
    });

    it('12.6: çökmüş paylaşımın silinmesi yeniden denemede sayılır; sorunsuz deneme sürerken silme sayılmaz', async () => {
      const post = async () => {
        const { logId } = await bareLog(me.userId);
        const res = await postShare(me.token, { wearLogId: logId, caption: '', itemIds: '[]' });
        expect(res.statusCode, res.body).toBe(202);
        return res.json().share.id as string;
      };
      const del = async (id: string) =>
        expect((await request(h.app, 'DELETE', `/api/v1/shares/${id}`, me.token)).statusCode).toBe(
          204,
        );
      const fine = await post();
      await processShares({
        processSharePhoto: async (input: Buffer) => {
          await del(fine);
          return processSharePhoto(input);
        },
      });
      expect(await counter(prisma, 'upload_crash_day')).toBe(0);

      const crashed = await post();
      await expect(
        processShares({ processSharePhoto: () => Promise.reject(new DeadlineExceeded()) }),
      ).rejects.toBeInstanceOf(DeadlineExceeded);
      await del(crashed);
      await handleShareProcess(deps({ jobs: h.jobs }), {
        data: { shareId: crashed },
        retryCount: 1,
      });
      expect(await counter(prisma, 'upload_crash_day')).toBe(1);
      expect(await counter(prisma, 'upload_failed_day')).toBe(1);
    });

    it('12.6: iş etkin değilken sayaç 1 ve iş sürerken sayaç 2 silmede sayılır; ikincisi freni tutar, şüpheli paylaşım kapanır', async () => {
      const crashed = async (openAttempts: number) => {
        const { logId } = await bareLog(me.userId);
        const res = await postShare(me.token, { wearLogId: logId, itemIds: '[]' });
        expect(res.statusCode, res.body).toBe(202);
        const id = res.json().share.id as string;
        await prisma.share.update({ where: { id }, data: { openAttempts } });
        return id;
      };
      const del = async (id: string) =>
        expect((await request(h.app, 'DELETE', `/api/v1/shares/${id}`, me.token)).statusCode).toBe(
          204,
        );
      const status = async (id: string) =>
        (await prisma.share.findUniqueOrThrow({ where: { id } })).status;
      const totals = async () => [
        await counter(prisma, 'upload_crash_day'),
        await counter(prisma, 'upload_failed_day'),
        await opsCount(prisma, 'upload_failed_crash'),
      ];
      const [one, two, suspect, fresh] = [
        await crashed(1),
        await crashed(2),
        await crashed(1),
        await crashed(0),
      ];
      await del(one);
      expect(await totals()).toEqual([1, 1, 1]);
      expect(await status(suspect)).toBe('PROCESSING');
      h.jobs.setActive(JOBS.shareProcess, two); // ikinci deneme sürüyor: ilk çökme yine sayılır
      await del(two);
      // Toplu kapatma yanıttan sonra arka planda sürer; varsayılan 1 sn yavaş CI'da yetmeyebilir.
      await vi.waitFor(async () => expect(await status(suspect)).toBe('FAILED'), {
        timeout: 10_000,
      });
      expect(await totals()).toEqual([2, 3, 2]);
      expect(await h.jobs.countUnsettledDeletions(prisma, me.userId)).toBe(0);
      expect(await status(fresh)).toBe('PROCESSING');
    });

    it('12.6: deneme sürerken silinir, deneme içerik hatasıyla biter: sayılmaz, işaret iş bitmeden kalkar', async () => {
      const { logId } = await bareLog(me.userId);
      const res = await postShare(me.token, { wearLogId: logId, itemIds: '[]' });
      const id = res.json().share.id as string;
      const run = (retryCount: number) =>
        handleShareProcess(
          deps({
            jobs: h.jobs,
            processSharePhoto: async () => {
              await request(h.app, 'DELETE', `/api/v1/shares/${id}`, me.token);
              expect(await h.jobs.countUnsettledDeletions(prisma, me.userId)).toBe(1);
              throw new ContentError('decode');
            },
          }),
          { data: { shareId: id }, retryCount },
        );
      h.jobs.setActive(JOBS.shareProcess, id);
      await run(0);
      expect(await h.jobs.countUnsettledDeletions(prisma, me.userId)).toBe(0);
      await run(1); // complete kayboldu: yeniden deneme çökme saymaz
      expect(await counter(prisma, 'upload_crash_day')).toBe(0);
      expect(await counter(prisma, 'upload_failed_day')).toBe(0);
    });

    it('12.6: otomatik gizli paylaşımın kaydı açık kalır, content_deleted_at yazılır', async () => {
      const share = await readyShare();
      await prisma.share.update({
        where: { id: share.id },
        data: { visibility: 'AUTO_HIDDEN', autoHiddenAt: NOW },
      });
      const kase = await prisma.moderationCase.create({
        data: {
          targetType: 'SHARE',
          shareId: share.id,
          targetUserId: me.userId,
          targetUsername: me.username,
          autoHiddenAt: NOW,
        },
      });
      expect(
        (await request(h.app, 'DELETE', `/api/v1/shares/${share.id}`, me.token)).statusCode,
      ).toBe(204);
      const row = await prisma.moderationCase.findUniqueOrThrow({ where: { id: kase.id } });
      expect(row.status).toBe('OPEN');
      expect(row.contentDeletedAt).toEqual(NOW);
    });
  });

  // ---------------------------------------------------------------- 13.1 / 7.3
  describe('13.1 akış ve 7.3 profil ızgarası', () => {
    it('kendi ve arkadaşın READY paylaşımları, sayfalama; yabancıda NO_FRIENDS, arkadaşsızda NO_SHARES', async () => {
      const a = await readyShare(me, 'bir');
      h.clock.advance(1000);
      const b = await readyShare(friend, 'iki');
      const first = await request(h.app, 'GET', '/api/v1/feed?limit=1', friend.token);
      const page1 = feedResponseSchema.parse(first.json());
      expect(page1.items.map((s) => s.id)).toEqual([b.id]);
      expect(page1.emptyReason).toBeNull();
      expectNoEmail(first);
      const page2 = feedResponseSchema.parse(
        (
          await request(
            h.app,
            'GET',
            `/api/v1/feed?limit=1&cursor=${page1.nextCursor}`,
            friend.token,
          )
        ).json(),
      );
      expect(page2.items.map((s) => s.id)).toEqual([a.id]);
      expect(page2.items[0]!.own).toBeNull();

      const lonely = feedResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/feed', stranger.token)).json(),
      );
      expect(lonely).toEqual({ items: [], nextCursor: null, emptyReason: 'NO_FRIENDS' });
      await befriend(stranger.userId, friend.userId);
      await prisma.hiddenShare.create({ data: { userId: stranger.userId, shareId: b.id } });
      const quiet = feedResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/feed', stranger.token)).json(),
      );
      expect(quiet.emptyReason).toBe('NO_SHARES');

      const grid = sharesPageResponseSchema.parse(
        (await request(h.app, 'GET', `/api/v1/users/${me.userId}/shares`, friend.token)).json(),
      );
      expect(grid.items.map((s) => s.id)).toEqual([a.id]);
      expect(
        (await request(h.app, 'GET', `/api/v1/users/${me.userId}/shares`, stranger.token)).json()
          .error.code,
      ).toBe('NOT_FRIENDS');
    });
  });

  // ---------------------------------------------------------------- 13.2-13.4, 14
  describe('13.2-13.4 beğeni ve 14 bildirimler', () => {
    it('beğeni sayısı = beğenenler listesi; askı/engel süzgeci; SHARE_LIKE satırı ve okundu', async () => {
      const share = await readyShare();
      const likeUrl = `/api/v1/shares/${share.id}/like`;
      const listUrl = `/api/v1/shares/${share.id}/likes`;
      const second = await registerAndVerify(h);
      await befriend(me.userId, second.userId);

      const liked = await request(h.app, 'PUT', likeUrl, friend.token);
      expect(likeResponseSchema.parse(liked.json())).toEqual({ liked: true, likeCount: 1 });
      expect(
        likeResponseSchema.parse((await request(h.app, 'PUT', likeUrl, friend.token)).json()),
      ).toEqual({
        liked: true,
        likeCount: 1,
      });
      expect((await request(h.app, 'PUT', likeUrl, stranger.token)).statusCode).toBe(404);
      expect((await request(h.app, 'GET', listUrl, stranger.token)).statusCode).toBe(404);
      // Kendi beğenim bildirim üretmez ve bildirimdeki beğenenlere girmez.
      await request(h.app, 'PUT', likeUrl, me.token);
      await request(h.app, 'PUT', likeUrl, second.token);

      const list = await request(h.app, 'GET', listUrl, me.token);
      const likers = likesResponseSchema.parse(list.json());
      expect(likers.items.map((i) => i.user.id).sort()).toEqual(
        [me.userId, friend.userId, second.userId].sort(),
      );
      expectNoEmail(list);

      const notes = notificationsResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/notifications', me.token)).json(),
      );
      expect(notes.items).toHaveLength(1);
      expect(notes.items[0]).toMatchObject({
        type: 'SHARE_LIKE',
        read: false,
        likers: { count: 2 },
      });

      // Askıdaki beğenen sayılmaz (sayı = liste).
      await prisma.user.update({ where: { id: second.userId }, data: { suspendedAt: NOW } });
      const own = shareResponseSchema.parse((await getShare(me.token, share.id)).json()).share;
      const list2 = likesResponseSchema.parse(
        (await request(h.app, 'GET', listUrl, me.token)).json(),
      );
      expect(own.likeCount).toBe(2);
      expect(list2.items).toHaveLength(own.likeCount);
      await prisma.user.update({ where: { id: second.userId }, data: { suspendedAt: null } });
      // Bakanın engellediği beğenen bakana sayılmaz.
      await prisma.userBlock.create({
        data: { blockerId: friend.userId, blockedId: second.userId },
      });
      const friendView = shareResponseSchema.parse((await getShare(friend.token, share.id)).json());
      expect(friendView.share.likeCount).toBe(2);
      expect(friendView.share.likedByMe).toBe(true);

      // Okundu: kimlikle; başkasının kimliği sessizce yok sayılır.
      const read = await request(h.app, 'POST', '/api/v1/notifications/read', me.token, {
        ids: [notes.items[0]!.id, randomUUID()],
      });
      expect(read.statusCode).toBe(204);
      const after = notificationsResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/notifications', me.token)).json(),
      );
      expect(after.items[0]!.read).toBe(true);
      expect(
        (await request(h.app, 'POST', '/api/v1/notifications/read', me.token, { ids: [] }))
          .statusCode,
      ).toBe(400);
      expect(
        (await request(h.app, 'POST', '/api/v1/notifications/read', me.token, { all: true }))
          .statusCode,
      ).toBe(204);

      // Yazar dışındaki son beğeni geri alınınca SHARE_LIKE satırı silinir.
      const un = await request(h.app, 'DELETE', likeUrl, friend.token);
      expect(likeResponseSchema.parse(un.json()).liked).toBe(false);
      await request(h.app, 'DELETE', likeUrl, second.token);
      expect(await prisma.notification.count({ where: { type: 'SHARE_LIKE' } })).toBe(0);
      expect((await request(h.app, 'DELETE', likeUrl, stranger.token)).statusCode).toBe(404);
    });

    it('SHARE_LIKE 10 dakikadan eskiyse yeni beğeni öne alır ve okunmamış yapar', async () => {
      const share = await readyShare();
      const second = await registerAndVerify(h);
      await befriend(me.userId, second.userId);
      await request(h.app, 'PUT', `/api/v1/shares/${share.id}/like`, friend.token);
      await request(h.app, 'POST', '/api/v1/notifications/read', me.token, { all: true });
      h.clock.advance(5 * 60 * 1000);
      await request(h.app, 'PUT', `/api/v1/shares/${share.id}/like`, second.token);
      let row = await prisma.notification.findFirstOrThrow({ where: { type: 'SHARE_LIKE' } });
      expect(row.readAt).not.toBeNull();
      expect(row.sortAt).toEqual(NOW);
      await request(h.app, 'DELETE', `/api/v1/shares/${share.id}/like`, second.token);
      h.clock.advance(6 * 60 * 1000);
      await request(h.app, 'PUT', `/api/v1/shares/${share.id}/like`, second.token);
      row = await prisma.notification.findFirstOrThrow({ where: { type: 'SHARE_LIKE' } });
      expect(row.readAt).toBeNull();
      expect(row.sortAt).toEqual(h.clock.now());
    });

    it('FRIEND_NEW_SHARE paylaşım gizlenince listeden kalkar, geri gelince döner', async () => {
      const share = await readyShare();
      const list = () =>
        request(h.app, 'GET', '/api/v1/notifications', friend.token).then((r) =>
          notificationsResponseSchema.parse(r.json()),
        );
      expect((await list()).items).toHaveLength(1);
      await prisma.share.update({
        where: { id: share.id },
        data: { visibility: 'AUTO_HIDDEN', autoHiddenAt: NOW },
      });
      expect((await list()).items).toHaveLength(0);
      await prisma.share.update({
        where: { id: share.id },
        data: { visibility: 'NORMAL', autoHiddenAt: null },
      });
      expect((await list()).items).toHaveLength(1);
      const bad = await request(h.app, 'GET', '/api/v1/notifications?cursor=xx', friend.token);
      expect(bad.json().error.code).toBe('INVALID_CURSOR');
    });

    it('14.2: başkasının bildirimi kimlikle de "all" ile de okundu olmaz', async () => {
      await readyShare();
      const list = () =>
        request(h.app, 'GET', '/api/v1/notifications', friend.token).then((r) =>
          notificationsResponseSchema.parse(r.json()),
        );
      const [note] = (await list()).items;
      expect(note).toMatchObject({ type: 'FRIEND_NEW_SHARE', read: false });
      // Yabancı ve paylaşımın sahibi arkadaşın bildirim kimliğini gönderir: 204, etkisiz.
      for (const token of [stranger.token, me.token]) {
        const res = await request(h.app, 'POST', '/api/v1/notifications/read', token, {
          ids: [note!.id],
        });
        expect(res.statusCode).toBe(204);
        const all = await request(h.app, 'POST', '/api/v1/notifications/read', token, {
          all: true,
        });
        expect(all.statusCode).toBe(204);
      }
      expect((await list()).items[0]!.read).toBe(false);
      // İki biçim birlikte veya 100'den fazla kimlik: 400.
      for (const body of [
        { ids: [note!.id], all: true },
        { ids: Array.from({ length: 101 }, () => randomUUID()) },
        { all: false },
      ]) {
        const res = await request(
          h.app,
          'POST',
          '/api/v1/notifications/read',
          stranger.token,
          body,
        );
        expect(res.statusCode).toBe(400);
      }
    });

    it('beğeni–geri alma yarışı (K-1): yazar dışında beğeni kaldıkça SHARE_LIKE satırı durur', async () => {
      const share = await readyShare();
      const second = await registerAndVerify(h);
      await befriend(me.userId, second.userId);
      const likeUrl = `/api/v1/shares/${share.id}/like`;
      for (let i = 0; i < 10; i++) {
        await prisma.$executeRaw`DELETE FROM share_likes`;
        await prisma.$executeRaw`DELETE FROM notifications WHERE type = 'SHARE_LIKE'`;
        expect((await request(h.app, 'PUT', likeUrl, friend.token)).statusCode).toBe(200);
        const res = await Promise.all([
          request(h.app, 'DELETE', likeUrl, friend.token),
          request(h.app, 'PUT', likeUrl, second.token),
        ]);
        expect(res.map((r) => r.statusCode)).toEqual([200, 200]);
        expect(await prisma.shareLike.count()).toBe(1);
        expect(await prisma.notification.count({ where: { type: 'SHARE_LIKE' } })).toBe(1);
      }
    });
  });

  // ---------------------------------------------------------------- K7 inceleme K-4 / K-5
  describe('share.process dosya güvenliği', () => {
    const files = async (area: string) => (await readdir(path.join(storage.root, area))).length;

    it('K-5: bozuk kaynak yalnız kendi kopyasını düşürür; paylaşım READY, öbür kopya durur', async () => {
      const top = await readyItem(me, 'TOP');
      const bottom = await readyItem(me, 'BOTTOM');
      const logId = await wearLog(me.userId, [
        { id: top.id, category: 'TOP' },
        { id: bottom.id, category: 'BOTTOM' },
      ]);
      const topRow = await prisma.mediaFile.findUniqueOrThrow({
        where: { id: top.photo!.mediaId },
      });
      await writeFile(storage.variantPath(topRow.storageKey, 'small'), Buffer.from('bozuk'));
      const res = await postShare(me.token, {
        wearLogId: logId,
        itemIds: JSON.stringify([top.id, bottom.id]),
      });
      expect(res.statusCode, res.body).toBe(202);
      await processShares();
      const share = shareResponseSchema.parse(
        (await getShare(me.token, res.json().share.id)).json(),
      ).share;
      expect(share.status).toBe('READY');
      expect(share.items.map((i) => i.category)).toEqual(['BOTTOM']);
      expect(await prisma.shareItemCopy.count()).toBe(1);
      expect(await files('copies')).toBe(1);
    });

    it('K-4: dosyalar commit sonrası taşınır; işlem sırasında paylaşım silinirse kalıcı klasörde dosya kalmaz', async () => {
      const bottom = await readyItem(me, 'BOTTOM');
      const top = await readyItem(me, 'TOP');
      const logId = await wearLog(me.userId, [
        { id: top.id, category: 'TOP' },
        { id: bottom.id, category: 'BOTTOM' },
      ]);
      const ok = await postShare(me.token, { wearLogId: logId, itemIds: JSON.stringify([top.id]) });
      await processShares();
      expect(await files('tmp')).toBe(0);
      expect(await files('copies')).toBe(1);
      expect(await files('shares')).toBe(2);
      const ready = shareResponseSchema.parse(
        (await getShare(me.token, ok.json().share.id)).json(),
      ).share;
      expect((await media(friend.token, ready.items[0]!.copy.mediaId, 'small')).statusCode).toBe(
        200,
      );

      // İkinci paylaşım: işleme sırasında silinir → sonuç transaction'ı satır bulamaz.
      const other = await bareLog(me.userId);
      const top2 = await readyItem(me, 'TOP');
      await prisma.wearLogItem.create({
        data: { wearLogId: other.logId, wardrobeItemId: top2.id, slot: 'OUTERWEAR' },
      });
      const gone = await postShare(me.token, {
        wearLogId: other.logId,
        itemIds: JSON.stringify([top2.id]),
      });
      const goneId = gone.json().share.id as string;
      await processShares({
        processSharePhoto: async (input: Buffer) => {
          const out = await processSharePhoto(input);
          await prisma.share.delete({ where: { id: goneId } });
          return out;
        },
      });
      expect(await files('tmp')).toBe(0);
      expect(await files('copies')).toBe(1);
      expect(await files('shares')).toBe(2);
    });

    it('commit sonrası taşıma hatası: yükleme ve ara dosyalar kalır, iş yeniden denenince tamamlanır', async () => {
      const top = await readyItem(me, 'TOP');
      const logId = await wearLog(me.userId, [{ id: top.id, category: 'TOP' }]);
      const res = await postShare(me.token, {
        wearLogId: logId,
        itemIds: JSON.stringify([top.id]),
      });
      expect(res.statusCode, res.body).toBe(202);
      const shareId = res.json().share.id as string;
      expect(await files('uploads')).toBe(1);

      // Taşıma (rename) her seferinde başarısız: iş hata ile biter, durum READY kalır.
      const broken = Object.create(storage) as MediaStorage;
      broken.move = () => Promise.reject(Object.assign(new Error('io'), { code: 'EIO' }));
      await expect(processShares({ storage: broken })).rejects.toBeInstanceOf(StagedMoveFailed);
      const row = await prisma.share.findUniqueOrThrow({ where: { id: shareId } });
      expect(row.status).toBe('READY');
      expect(row.openAttempts).toBe(0);
      expect(await files('uploads')).toBe(1); // yüklenen asıl dosya silinmedi
      expect(await files('tmp')).toBe(3); // fotoğraf 1080 + 320, kopya 320
      expect(await files('shares')).toBe(0);
      expect(await files('copies')).toBe(0);
      expect(await counter(prisma, 'upload_failed_day')).toBe(0);

      // pg-boss yeniden denemesi (aynı iş verisi): READY dalı ara dosyaları taşır.
      await handleShareProcess(deps(), { data: { shareId }, retryCount: 1 });
      expect(await files('tmp')).toBe(0);
      expect(await files('shares')).toBe(2);
      expect(await files('copies')).toBe(1);
      const share = shareResponseSchema.parse((await getShare(friend.token, shareId)).json()).share;
      expect((await media(friend.token, share.photo!.mediaId, 'large')).statusCode).toBe(200);
      expect((await media(friend.token, share.items[0]!.copy.mediaId, 'small')).statusCode).toBe(
        200,
      );
      // Tekrar çalışan iş bekleyen dosya bulmaz, hiçbir şeye dokunmaz.
      await handleShareProcess(deps(), { data: { shareId }, retryCount: 2 });
      expect(await files('shares')).toBe(2);
    });

    /**
     * Kopyalı paylaşım işi kuyrukta; `beforeMove`. taşımadan (toplam 3) hemen önce `remove` ve
     * `media.purge` çalışır.
     */
    async function deletedBeforeMove(
      remove: (shareId: string, itemId: string) => Promise<unknown>,
      beforeMove = 1,
    ) {
      const top = await readyItem(me, 'TOP');
      const logId = await wearLog(me.userId, [{ id: top.id, category: 'TOP' }]);
      const res = await postShare(me.token, {
        wearLogId: logId,
        itemIds: JSON.stringify([top.id]),
      });
      expect(res.statusCode, res.body).toBe(202);
      const shareId = res.json().share.id as string;
      const racing = Object.create(storage) as MediaStorage;
      let moves = 0;
      racing.move = async (from, to) => {
        if (++moves === beforeMove) {
          await remove(shareId, top.id);
          await purgeDeletedMedia({ prisma, storage, log: silentLog });
        }
        await storage.move(from, to);
      };
      return { shareId, racing, moves: () => moves };
    }
    const deleteShare = (id: string) => prisma.share.delete({ where: { id } });

    it('A33: READY paylaşım dosyası taşınmadan silinirse taşıma dosyaları geri getirmez', async () => {
      const { racing, moves } = await deletedBeforeMove(deleteShare);
      await processShares({ storage: racing });
      expect(moves()).toBe(3);
      expect(await files('shares')).toBe(0);
      expect(await files('copies')).toBe(0);
      expect(await files('tmp')).toBe(0);
    });

    it('A33: taşıma yeniden denemede tamamlanırken silinen paylaşımın dosyası da kalmaz', async () => {
      const { shareId, racing, moves } = await deletedBeforeMove(deleteShare);
      const broken = Object.create(storage) as MediaStorage;
      broken.move = () => Promise.reject(Object.assign(new Error('io'), { code: 'EIO' }));
      await expect(processShares({ storage: broken })).rejects.toBeInstanceOf(StagedMoveFailed);
      await handleShareProcess(deps({ storage: racing }), { data: { shareId }, retryCount: 1 });
      expect(moves()).toBe(3);
      expect(await files('shares')).toBe(0);
      expect(await files('copies')).toBe(0);
    });

    it('A33: taşımadan önce yalnız parça kopyası silinirse o gider, paylaşım fotoğrafı kalır', async () => {
      const { racing } = await deletedBeforeMove((_shareId, itemId) =>
        prisma.shareItemCopy.deleteMany({ where: { wardrobeItemId: itemId } }),
      );
      await processShares({ storage: racing });
      expect(await files('shares')).toBe(2);
      expect(await files('copies')).toBe(0);
    });

    it.each([2, 3])(
      'A34: paylaşım %i. taşımadan hemen önce silinirse önce ve sonra taşınan dosyalar temizlenir',
      async (beforeMove) => {
        const { racing, moves } = await deletedBeforeMove(deleteShare, beforeMove);
        await processShares({ storage: racing });
        expect(moves()).toBe(3);
        expect(await files('shares')).toBe(0);
        expect(await files('copies')).toBe(0);
        expect(await files('tmp')).toBe(0);
      },
    );

    it('A34: taşımadan sonraki denetim sorgusu hata verirse taşınan dosyalar kalır, iş başarıyla biter', async () => {
      const top = await readyItem(me, 'TOP');
      const logId = await wearLog(me.userId, [{ id: top.id, category: 'TOP' }]);
      const res = await postShare(me.token, {
        wearLogId: logId,
        itemIds: JSON.stringify([top.id]),
      });
      expect(res.statusCode, res.body).toBe(202);
      const shareId = res.json().share.id as string;
      let failed = 0;
      const failingPrisma = new Proxy(prisma, {
        get(target, prop) {
          const value: unknown = Reflect.get(target, prop, target);
          if (typeof value !== 'function') return value;
          return (...args: unknown[]): unknown => {
            const sql = prop === '$queryRaw' ? (args[0] as readonly string[]).join('?') : '';
            if (sql.includes('storage_key = ANY')) {
              failed++;
              return Promise.reject(new Error('baglanti'));
            }
            return Reflect.apply(value, target, args);
          };
        },
      });
      const errors: object[] = [];
      const log = { ...silentLog, error: (obj: object) => void errors.push(obj) };
      await processShares({ prisma: failingPrisma, log });
      expect(failed).toBe(1);
      expect(errors).toEqual([expect.objectContaining({ reason: 'share_unlinked_check_failed' })]);
      expect(await files('shares')).toBe(2);
      expect(await files('copies')).toBe(1);
      expect(await files('tmp')).toBe(0);
      expect(await files('uploads')).toBe(0);
      const share = shareResponseSchema.parse((await getShare(friend.token, shareId)).json()).share;
      expect(share.status).toBe('READY');
      expect((await media(friend.token, share.photo!.mediaId, 'large')).statusCode).toBe(200);
      expect((await media(friend.token, share.items[0]!.copy.mediaId, 'small')).statusCode).toBe(
        200,
      );
    });
  });
});
