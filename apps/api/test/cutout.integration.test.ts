// K5 kesik görüntü uçları (sözleşme 8.10, 8.11), `item.cutout` ve saatlik temizleme süpürmesi (19.2 (4)).
import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { wardrobeItemResponseSchema, type WardrobeItem } from '@kombin/contract';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CapacityProvider } from '../src/capacity.ts';
import type { PrismaClient } from '../src/db.ts';
import { runCleanupHourly } from '../src/jobs/cleanup-hourly.ts';
import { DeadlineExceeded, handleItemCutout, handleItemProcess } from '../src/jobs/media-jobs.ts';
import { JOBS } from '../src/jobs/queues.ts';
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../src/lib/clock.ts';
import { ContentError, processCutout } from '../src/media/image.ts';
import type { MediaStorage } from '../src/media/storage.ts';
import { RULES } from '../src/rate-limit/rules.ts';
import { buildAuthApp, nextIp, registerAndVerify, type AuthHarness } from './auth-helpers.ts';
import {
  K5_TABLES,
  createTestMediaStorage,
  createTestPrisma,
  describeDb,
  truncate,
} from './helpers.ts';
import {
  animatedWebpCutout,
  apngCutout,
  chunkedPayload,
  cleanupFailure,
  counter,
  cutoutPng,
  failingRefundStore,
  filePartHead,
  insertItem,
  mediaDeps,
  multipart,
  opsCount,
  putCutout,
  request,
  runQueued,
  silentLog,
  slowPayload,
  slowRemove,
  solidJpeg,
  upload,
  uploadFileCount,
} from './wardrobe-helpers.ts';

/** Koşul sağlanana kadar bekler (sunucu tarafındaki `finally` işleri yanıtsız biten istekte). */
async function waitFor(check: () => Promise<boolean>, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return;
    await sleep(25);
  }
  throw new Error('waitFor: koşul süresinde sağlanmadı');
}

/** `cleanup_failed_*` panel sayaçlarının toplamı. */
async function cleanupFailedTotal(prisma: PrismaClient): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint | null }[]>`
    SELECT sum(count)::bigint AS n FROM ops_daily_counters WHERE counter_key LIKE 'cleanup_failed_%'`;
  return Number(rows[0]?.n ?? 0);
}

describeDb('kesik görüntü uçları (Postgres, K5)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;
  let storage: MediaStorage;
  let me: { token: string; userId: string };
  let other: { token: string; userId: string };
  let photo: Buffer;
  let cutout: Buffer;
  const install = randomUUID();
  /** Medya kotası / boş alan koruması (testte elle kapatılır). */
  let uploadsOpen = true;
  const capacity: CapacityProvider = {
    current: () => Promise.resolve({ registrationOpen: true, uploadsOpen }),
  };

  beforeAll(async () => {
    prisma = createTestPrisma();
    photo = await solidJpeg();
    cutout = await cutoutPng();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K5_TABLES);
    storage = createTestMediaStorage();
    uploadsOpen = true;
    h = await buildAuthApp(prisma, { media: storage, capacity });
    me = await registerAndVerify(h);
    other = await registerAndVerify(h);
  });
  afterEach(async () => {
    await h.app.close();
  });

  const deps = () => mediaDeps(prisma, h.clock, storage);

  /** Kurulum kimliğiyle yüklenmiş ve işlenmiş, temizlemesi PENDING parça. */
  async function pendingItem(
    installId: string | null = install,
    owner: { token: string } = me,
  ): Promise<WardrobeItem> {
    const res = await upload(h.app, owner.token, photo, installId ? { install: installId } : {});
    expect(res.statusCode, res.body).toBe(202);
    await runQueued(h.jobs, deps(), JOBS.itemProcess);
    const get = await request(
      h.app,
      'GET',
      `/api/v1/wardrobe/items/${res.json().item.id}`,
      owner.token,
    );
    const item = wardrobeItemResponseSchema.parse(get.json()).item;
    expect(item.cleanupStatus).toBe('PENDING');
    return item;
  }

  const row = (id: string) => prisma.wardrobeItem.findUniqueOrThrow({ where: { id } });

  describe('8.10 PUT /wardrobe/items/{id}/cutout', () => {
    it('202 kabul → item.cutout → DONE, activeView CUTOUT, kesik medya yalnız sahibine; tekrar 200', async () => {
      const item = await pendingItem();
      const res = await putCutout(h.app, me.token, item.id, cutout, install);
      expect(res.statusCode, res.body).toBe(202);
      expect(res.json().item.cleanupStatus).toBe('PENDING');
      const queued = h.jobs.jobs.filter((j) => j.name === JOBS.itemCutout);
      expect(queued).toHaveLength(1);
      expect(queued[0]!.options.singletonKey).toBe(`cutout:${item.id}`);

      // Kabul edilmiş ve işlenmekte: tekrar 200, kesik medya henüz 404.
      const repeat = await putCutout(h.app, me.token, item.id, cutout, install);
      expect(repeat.statusCode).toBe(200);
      const pendingMedia = await prisma.mediaFile.findFirstOrThrow({
        where: { cutoutItemId: item.id },
      });
      expect(
        (await request(h.app, 'GET', `/api/v1/media/${pendingMedia.id}/large`, me.token))
          .statusCode,
      ).toBe(404);

      await runQueued(h.jobs, deps(), JOBS.itemCutout);
      const get = await request(h.app, 'GET', `/api/v1/wardrobe/items/${item.id}`, me.token);
      const done = wardrobeItemResponseSchema.parse(get.json()).item;
      expect(done).toMatchObject({ cleanupStatus: 'DONE', activeView: 'CUTOUT' });
      expect(done.cutout).not.toBeNull();
      // Kırpılmış: dolu alan 100 × 150 + 2 px pay.
      expect(done.cutout).toMatchObject({ width: 104, height: 154 });
      expect((await row(item.id)).uploaderInstallHash).toBeNull();
      expect(await opsCount(prisma, 'cleanup_done')).toBe(1);

      const url = `/api/v1/media/${done.cutout!.mediaId}/large`;
      const own = await request(h.app, 'GET', url, me.token);
      expect(own.statusCode).toBe(200);
      expect(own.headers['content-type']).toBe('image/webp');
      expect((await request(h.app, 'GET', url, other.token)).statusCode).toBe(404);
      expect((await request(h.app, 'GET', url, null)).statusCode).toBe(401);

      expect((await putCutout(h.app, me.token, item.id, cutout, install)).statusCode).toBe(200);

      // 8.5 (a): ORIGINAL'e geçiş kesik görüntüyü silmez.
      const view = await request(h.app, 'PATCH', `/api/v1/wardrobe/items/${item.id}`, me.token, {
        preferredView: 'ORIGINAL',
      });
      expect(view.json().item).toMatchObject({ activeView: 'ORIGINAL' });
      expect(view.json().item.cutout).not.toBeNull();
      expect((await request(h.app, 'GET', url, me.token)).statusCode).toBe(200);
    });

    it('400 kurulum kimliği yok, 409 başka kurulum, 404 başkasının parçası, 409 ITEM_STILL_PROCESSING', async () => {
      const item = await pendingItem();
      const missing = await putCutout(h.app, me.token, item.id, cutout, null);
      expect(missing.statusCode).toBe(400);
      const foreignInstall = await putCutout(h.app, me.token, item.id, cutout, randomUUID());
      expect(foreignInstall.statusCode).toBe(409);
      expect(foreignInstall.json().error.code).toBe('CLEANUP_CLOSED');
      expect((await row(item.id)).cleanupStatus).toBe('PENDING');
      const stranger = await putCutout(h.app, other.token, item.id, cutout, install);
      expect(stranger.statusCode).toBe(404);
      expect((await putCutout(h.app, me.token, 'abc', cutout, install)).statusCode).toBe(404);

      const processing = await upload(h.app, me.token, photo, { install });
      const still = await putCutout(h.app, me.token, processing.json().item.id, cutout, install);
      expect(still.statusCode).toBe(409);
      expect(still.json().error.code).toBe('ITEM_STILL_PROCESSING');
      expect(await prisma.mediaFile.count({ where: { kind: 'ITEM_CUTOUT' } })).toBe(0);
    });

    it('422 CUTOUT_INVALID (alfa yok / en-boy uymuyor) → temizleme FAILED (cleanup_failed_rejected), sonra 409', async () => {
      const noAlpha = await pendingItem();
      const res = await putCutout(
        h.app,
        me.token,
        noAlpha.id,
        await cutoutPng(200, 300, false),
        install,
      );
      expect(res.statusCode).toBe(422);
      expect(res.json().error.code).toBe('CUTOUT_INVALID');
      expect((await row(noAlpha.id)).cleanupStatus).toBe('FAILED');
      expect(await opsCount(prisma, 'cleanup_failed_rejected')).toBe(1);
      const after = await putCutout(h.app, me.token, noAlpha.id, cutout, install);
      expect(after.statusCode).toBe(409);
      expect(after.json().error.code).toBe('CLEANUP_CLOSED');

      const wrongAspect = await pendingItem();
      const square = await putCutout(
        h.app,
        me.token,
        wrongAspect.id,
        await cutoutPng(300, 300),
        install,
      );
      expect(square.statusCode).toBe(422);
      expect(await opsCount(prisma, 'cleanup_failed_rejected')).toBe(2);
      // Temizleme hataları yükleme sayaçlarına yazılmaz.
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
      expect(await prisma.mediaFile.count({ where: { kind: 'ITEM_CUTOUT' } })).toBe(0);
    });

    it('(f) 2 MB + 1 bayt → 413 ve temizleme FAILED; geçici dosya ve kesik satırı yok', async () => {
      const item = await pendingItem();
      const big = Buffer.alloc(2_097_152 + 1, 7);
      const res = await putCutout(h.app, me.token, item.id, big, install);
      expect(res.statusCode).toBe(413);
      expect(res.json().error.code).toBe('PAYLOAD_TOO_LARGE');
      expect(await row(item.id)).toMatchObject({ status: 'READY', cleanupStatus: 'FAILED' });
      expect(await opsCount(prisma, 'cleanup_failed_rejected')).toBe(1);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
      expect(await prisma.mediaFile.count({ where: { kind: 'ITEM_CUTOUT' } })).toBe(0);
    });

    it('(i) kota dolu → 409 CLEANUP_CLOSED, FAILED (cleanup_failed_quota); kota açılınca yine 409', async () => {
      const item = await pendingItem();
      uploadsOpen = false;
      const res = await putCutout(h.app, me.token, item.id, cutout, install);
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('CLEANUP_CLOSED');
      expect(await row(item.id)).toMatchObject({ status: 'READY', cleanupStatus: 'FAILED' });
      expect(await opsCount(prisma, 'cleanup_failed_quota')).toBe(1);
      uploadsOpen = true;
      const again = await putCutout(h.app, me.token, item.id, cutout, install);
      expect(again.statusCode).toBe(409);
      expect(await opsCount(prisma, 'cleanup_failed_quota')).toBe(1);
      expect(await prisma.mediaFile.count({ where: { kind: 'ITEM_CUTOUT' } })).toBe(0);
    });

    it('(k) upload_failed_day = 20 iken 8.1 429, kesik görüntü yine 202 (bu uçta denetlenmez)', async () => {
      const item = await pendingItem();
      const limiter = deps().limiter;
      for (let i = 0; i < 20; i++) await limiter.hit(RULES.uploadFailedDay, me.userId);
      const blocked = await upload(h.app, me.token, photo);
      expect(blocked.statusCode).toBe(429);
      expect(blocked.json().error.code).toBe('UPLOAD_FAILURE_LIMIT');
      const res = await putCutout(h.app, me.token, item.id, cutout, install);
      expect(res.statusCode, res.body).toBe(202);
    });

    it('(d) aynı anda iki kesik görüntü: biri 202, biri 200, tek ITEM_CUTOUT satırı ve tek iş', async () => {
      const item = await pendingItem();
      slowRemove(storage);
      const results = await Promise.all([
        putCutout(h.app, me.token, item.id, cutout, install),
        putCutout(h.app, me.token, item.id, cutout, install),
      ]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([200, 202]);
      expect(await prisma.mediaFile.count({ where: { kind: 'ITEM_CUTOUT' } })).toBe(1);
      expect(h.jobs.of(JOBS.itemCutout)).toHaveLength(1);
      // 200 alan isteğin geçici dosyası silindi; yalnız kabul edilen kesik görüntü bekliyor.
      expect(await uploadFileCount(storage)).toBe(1);
      await runQueued(h.jobs, deps(), JOBS.itemCutout);
      expect((await row(item.id)).cleanupStatus).toBe('DONE');
    });

    it('geçersiz gövde gelirken başka gönderim kabul edilirse 200; geçersiz dosya yanıttan önce silinir', async () => {
      const item = await pendingItem();
      slowRemove(storage);
      const before = await counter(prisma, RULES.uploadBytesHour.name);
      const invalid = multipart({}, { field: 'cutout', data: await cutoutPng(200, 300, false) });
      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/wardrobe/items/${item.id}/cutout`,
        payload: slowPayload(invalid.payload, async () => {
          // Bayt ayırması ön okumadan sonradır: istek artık gövdeyi bekliyor.
          await waitFor(async () => (await counter(prisma, RULES.uploadBytesHour.name)) > before);
          const accepted = await putCutout(h.app, me.token, item.id, cutout, install);
          expect(accepted.statusCode, accepted.body).toBe(202);
        }),
        headers: {
          authorization: `Bearer ${me.token}`,
          'x-forwarded-for': nextIp(),
          'content-type': invalid.contentType,
          'x-install-id': install,
        },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(await uploadFileCount(storage)).toBe(1); // yalnız kabul edilen kesik görüntü
      expect((await row(item.id)).cleanupStatus).toBe('PENDING');
      expect(await prisma.mediaFile.count({ where: { kind: 'ITEM_CUTOUT' } })).toBe(1);
    });

    it('bayt iadesi hata verirse kabul edilen kesik görüntü 202 kalır', async () => {
      const item = await pendingItem();
      await h.app.close();
      const rateLimitStore = failingRefundStore(prisma);
      h = await buildAuthApp(prisma, { media: storage, capacity, rateLimitStore });
      const body = multipart({}, { field: 'cutout', data: cutout });
      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/wardrobe/items/${item.id}/cutout`,
        payload: slowPayload(body.payload, () => Promise.resolve()),
        headers: {
          authorization: `Bearer ${me.token}`,
          'x-forwarded-for': nextIp(),
          'content-type': body.contentType,
          'x-install-id': install,
        },
      });
      expect(res.statusCode, res.body).toBe(202);
      expect(rateLimitStore.subtract).toHaveBeenCalledOnce();
      expect(h.jobs.of(JOBS.itemCutout)).toHaveLength(1);
      expect(await uploadFileCount(storage)).toBe(1);
    });

    it('(p) animasyonlu WebP (ANIM) ve APNG (acTL) → 422 CUTOUT_INVALID, FAILED, cleanup_failed_rejected', async () => {
      const images = [await animatedWebpCutout(), await apngCutout()];
      for (const [index, image] of images.entries()) {
        const item = await pendingItem();
        const res = await putCutout(h.app, me.token, item.id, image, install);
        expect(res.statusCode).toBe(422);
        expect(res.json().error.code).toBe('CUTOUT_INVALID');
        expect(await row(item.id)).toMatchObject({ status: 'READY', cleanupStatus: 'FAILED' });
        expect(await opsCount(prisma, 'cleanup_failed_rejected')).toBe(index + 1);
      }
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
      expect(await prisma.mediaFile.count({ where: { kind: 'ITEM_CUTOUT' } })).toBe(0);
      expect(await uploadFileCount(storage)).toBe(0);
    });

    // Kugisaki K5 Ö-1 regresyonu (8.10): parçalı aktarımda sınır aşımı isteği asılı bırakıyordu.
    it('parçalı aktarım (Content-Length yok): 2 MB aşımında akış kesilir, hemen 413 ve FAILED', async () => {
      const item = await pendingItem();
      const total = 20 * 1024 * 1024;
      const part = filePartHead('cutout');
      const body = chunkedPayload(part.head, total);
      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/wardrobe/items/${item.id}/cutout`,
        payload: body.stream,
        headers: {
          authorization: `Bearer ${me.token}`,
          'x-forwarded-for': nextIp(),
          'content-type': part.contentType,
          'x-install-id': install,
        },
      });
      expect(res.statusCode).toBe(413);
      expect(res.json().error.code).toBe('PAYLOAD_TOO_LARGE');
      expect(body.produced()).toBeLessThan(total);
      expect(await row(item.id)).toMatchObject({ status: 'READY', cleanupStatus: 'FAILED' });
      expect(await opsCount(prisma, 'cleanup_failed_rejected')).toBe(1);
      expect(await prisma.mediaFile.count({ where: { kind: 'ITEM_CUTOUT' } })).toBe(0);
      expect(await uploadFileCount(storage)).toBe(0);
    });

    it('(o) yarıda kesilen gövde (istemci kapatır; sunucu okuma zaman aşımı): PENDING kalır, sayaç ve dosya yok; sonra 202', async () => {
      // Gerçek soket gerekir (inject bağlantı kopmasını ve zaman aşımını taklit etmez).
      await h.app.close();
      h = await buildAuthApp(prisma, {
        media: storage,
        capacity,
        bodyTimeouts: { idleMs: 400, totalMs: 10_000 },
      });
      await h.app.listen({ port: 0, host: '127.0.0.1' });
      const port = (h.app.server.address() as AddressInfo).port;
      const item = await pendingItem();

      const body = multipart(
        {},
        { field: 'cutout', filename: 'kesik.png', data: Buffer.alloc(1_500_000, 3) },
      );
      const declared = body.payload.length;
      const sent = 600_000;
      const bytes = () => counter(prisma, RULES.uploadBytesHour.name);

      /** Bildirilen 1,5 MB'ın 600 KB'ını gönderir; `closeOnceReading` ise sunucu okumaya başlayınca kapatır. */
      const partial = (closeOnceReading: boolean) =>
        new Promise<'closed' | number>((resolve) => {
          const req = http.request({
            host: '127.0.0.1',
            port,
            method: 'PUT',
            path: `/api/v1/wardrobe/items/${item.id}/cutout`,
            headers: {
              authorization: `Bearer ${me.token}`,
              'x-forwarded-for': nextIp(),
              'x-install-id': install,
              'content-type': body.contentType,
              'content-length': String(declared),
            },
          });
          req.on('response', (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          });
          req.on('error', () => resolve('closed'));
          req.on('close', () => resolve('closed'));
          req.write(body.payload.subarray(0, sent));
          if (closeOnceReading) {
            void waitFor(async () => (await uploadFileCount(storage)) === 1).then(
              () => req.destroy(),
              () => req.destroy(),
            );
          }
        });

      const unchanged = async () => {
        expect(await row(item.id)).toMatchObject({ status: 'READY', cleanupStatus: 'PENDING' });
        expect(await cleanupFailedTotal(prisma)).toBe(0);
        expect(await prisma.mediaFile.count({ where: { kind: 'ITEM_CUTOUT' } })).toBe(0);
        expect(await uploadFileCount(storage)).toBe(0);
      };

      // (1) İstemci, sunucu gövdeyi okurken soketi kapatır. Ayırma (bildirilen boyut) yapılmıştı;
      // okunmayan kısım iade edilir.
      let before = await bytes();
      expect(await partial(true)).toBe('closed');
      await waitFor(
        async () => (await uploadFileCount(storage)) === 0 && (await bytes()) - before < declared,
      );
      const delta = (await bytes()) - before;
      expect(delta).toBeGreaterThan(0);
      expect(delta).toBeLessThanOrEqual(sent);
      await unchanged();

      // (2) İstemci gönderimi durdurur, bağlantıyı açık tutar: sunucu 400 ms sonra keser, yanıt yazmaz.
      before = await bytes();
      expect(await partial(false)).toBe('closed');
      await waitFor(
        async () => (await uploadFileCount(storage)) === 0 && (await bytes()) - before === sent,
      );
      await unchanged();

      // (3) Aynı kurulumdan tam gövde → 202.
      const full = await putCutout(h.app, me.token, item.id, cutout, install);
      expect(full.statusCode, full.body).toBe(202);
    });

    it('7 gün dolmuş PENDING → 409 CLEANUP_CLOSED ve cleanup_failed_timeout', async () => {
      const item = await pendingItem();
      h.clock.advance(7 * DAY_MS + MINUTE_MS);
      const res = await putCutout(h.app, me.token, item.id, cutout, install);
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('CLEANUP_CLOSED');
      expect((await row(item.id)).cleanupStatus).toBe('FAILED');
      expect(await opsCount(prisma, 'cleanup_failed_timeout')).toBe(1);
    });

    it('item.cutout içerik hatası (kaplama dışı) → FAILED, upload_crash_day ve upload_failed_day değişmez', async () => {
      const item = await pendingItem();
      expect((await putCutout(h.app, me.token, item.id, cutout, install)).statusCode).toBe(202);
      await runQueued(
        h.jobs,
        mediaDeps(prisma, h.clock, storage, {
          processCutout: () => Promise.reject(new ContentError('coverage')),
        }),
        JOBS.itemCutout,
      );
      expect((await row(item.id)).cleanupStatus).toBe('FAILED');
      expect(await prisma.mediaFile.count({ where: { kind: 'ITEM_CUTOUT' } })).toBe(0);
      expect(await opsCount(prisma, 'cleanup_failed_rejected')).toBe(1);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(0);
      const get = await request(h.app, 'GET', `/api/v1/wardrobe/items/${item.id}`, me.token);
      expect(get.json().item).toMatchObject({
        status: 'READY',
        cleanupStatus: 'FAILED',
        activeView: 'ORIGINAL',
        cutout: null,
      });
    });
  });

  describe('8.11 POST /wardrobe/items/{id}/cleanup-failure', () => {
    it('200 FAILED (cleanup_failed_device); tekrar 200 sayaç bir kez; sonra 8.10 409', async () => {
      const item = await pendingItem();
      const res = await cleanupFailure(h.app, me.token, item.id, install);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().item).toMatchObject({
        status: 'READY',
        cleanupStatus: 'FAILED',
        activeView: 'ORIGINAL',
      });
      expect(await opsCount(prisma, 'cleanup_failed_device')).toBe(1);
      expect((await cleanupFailure(h.app, me.token, item.id, install)).statusCode).toBe(200);
      expect(await opsCount(prisma, 'cleanup_failed_device')).toBe(1);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
      const put = await putCutout(h.app, me.token, item.id, cutout, install);
      expect(put.statusCode).toBe(409);
    });

    it('409 başka kurulum, 404 başkasının parçası, 400 gövdeli istek ve kurulumsuz istek', async () => {
      const item = await pendingItem();
      const foreign = await cleanupFailure(h.app, me.token, item.id, randomUUID());
      expect(foreign.statusCode).toBe(409);
      expect(foreign.json().error.code).toBe('CLEANUP_CLOSED');
      expect((await cleanupFailure(h.app, other.token, item.id, install)).statusCode).toBe(404);
      expect((await cleanupFailure(h.app, me.token, item.id, install, 'neden')).statusCode).toBe(
        400,
      );
      expect((await cleanupFailure(h.app, me.token, item.id, null)).statusCode).toBe(400);
      expect((await row(item.id)).cleanupStatus).toBe('PENDING');
      expect(await opsCount(prisma, 'cleanup_failed_device')).toBe(0);
    });

    it('kesik görüntü işlenirken bildirim 200 ve yok sayılır; iş bitince DONE', async () => {
      const item = await pendingItem();
      expect((await putCutout(h.app, me.token, item.id, cutout, install)).statusCode).toBe(202);
      const res = await cleanupFailure(h.app, me.token, item.id, install);
      expect(res.statusCode).toBe(200);
      expect((await row(item.id)).cleanupStatus).toBe('PENDING');
      await runQueued(h.jobs, deps(), JOBS.itemCutout);
      expect((await row(item.id)).cleanupStatus).toBe('DONE');
    });

    it('(h) 7 gün + 1 dk: başka kurulum 409 (PENDING kalır), yükleyen kurulum 200 timeout', async () => {
      const item = await pendingItem();
      h.clock.advance(7 * DAY_MS + MINUTE_MS);
      expect((await cleanupFailure(h.app, me.token, item.id, randomUUID())).statusCode).toBe(409);
      expect((await row(item.id)).cleanupStatus).toBe('PENDING');
      expect((await cleanupFailure(h.app, me.token, item.id, install)).statusCode).toBe(200);
      expect(await opsCount(prisma, 'cleanup_failed_timeout')).toBe(1);
      expect(await opsCount(prisma, 'cleanup_failed_device')).toBe(0);
      expect((await putCutout(h.app, me.token, item.id, cutout, install)).statusCode).toBe(409);
      expect((await cleanupFailure(h.app, me.token, item.id, install)).statusCode).toBe(200);
      expect(await opsCount(prisma, 'cleanup_failed_timeout')).toBe(1);
    });
  });

  describe('K5 inceleme Ö-1 / Ö-2 (sözleşme 8.10 (g), (l), (n), (q); iş transaction içinde)', () => {
    const exists = (p: string) =>
      access(p).then(
        () => true,
        () => false,
      );

    it('(g) GPS EXIF ve yön etiketi 6 olan PNG → 202; sunucu kopyasında EXIF/GPS yok, döndürülmemiş', async () => {
      const item = await pendingItem();
      const tagged = await sharp(cutout)
        .withMetadata({ orientation: 6 })
        .withExif({
          IFD0: { Make: 'Kombin-Test' },
          IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '41/1 0/1 0/1' },
        })
        .png()
        .toBuffer();
      // Ön koşul: girdi gerçekten EXIF (GPS dahil) ve yön etiketi 6 taşıyor.
      const inMeta = await sharp(tagged).metadata();
      expect(inMeta.orientation).toBe(6);
      expect(inMeta.exif).toBeDefined();
      expect(inMeta.exif!.toString('latin1')).toContain('Kombin-Test');

      const res = await putCutout(h.app, me.token, item.id, tagged, install);
      expect(res.statusCode, res.body).toBe(202);
      await runQueued(h.jobs, deps(), JOBS.itemCutout);
      const media = await prisma.mediaFile.findFirstOrThrow({ where: { cutoutItemId: item.id } });
      for (const size of ['large', 'small'] as const) {
        const out = await sharp(storage.variantPath(media.storageKey, size)).metadata();
        expect(out.exif).toBeUndefined();
        expect(out.orientation).toBeUndefined();
        expect(out.hasAlpha).toBe(true);
      }
      // Yön uygulanmadı: kırpılmış dikey dikdörtgen dikey kaldı (6 uygulansaydı 154 × 104 olurdu).
      expect(media).toMatchObject({ width: 104, height: 154 });
      expect((await row(item.id)).cleanupStatus).toBe('DONE');
    });

    // TAKLİT: gerçek SIGKILL yok. Kontrolsüz biten deneme, deneme başı artırımından sonra hiçbir şey
    // yazmadan biten iş olarak taklit edilir (işleme kancası `DeadlineExceeded` atar: worker bu yolda
    // −1 yazmaz, tıpkı ölen süreç gibi). pg-boss'un yeniden denemesi işleyicinin yeniden çağrılmasıdır.
    it('(l) çöken kesik görüntü işi (taklit): en çok 2 işleme, FAILED, upload_crash_day +1, cleanup_failed_crash +1; tek çökme + başarı DONE', async () => {
      const crashing = await pendingItem();
      expect((await putCutout(h.app, me.token, crashing.id, cutout, install)).statusCode).toBe(202);
      h.jobs.clear();
      let calls = 0;
      const crashDeps = mediaDeps(prisma, h.clock, storage, {
        processCutout: () => {
          calls++;
          return Promise.reject(new DeadlineExceeded());
        },
      });
      for (let retry = 0; retry < 3; retry++) {
        await handleItemCutout(crashDeps, {
          data: { itemId: crashing.id },
          retryCount: retry,
        }).catch((err: unknown) => {
          expect(err).toBeInstanceOf(DeadlineExceeded);
        });
      }
      expect(calls).toBe(2);
      expect(await row(crashing.id)).toMatchObject({ status: 'READY', cleanupStatus: 'FAILED' });
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(1);
      expect(await opsCount(prisma, 'cleanup_failed_crash')).toBe(1);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
      expect(await prisma.mediaFile.count({ where: { cutoutItemId: crashing.id } })).toBe(0);

      // Tek çökme + başarı → DONE, sayaçlar değişmez.
      const once = await pendingItem();
      expect((await putCutout(h.app, me.token, once.id, cutout, install)).statusCode).toBe(202);
      h.jobs.clear();
      let first = true;
      const flaky = mediaDeps(prisma, h.clock, storage, {
        processCutout: (input) => {
          if (first) {
            first = false;
            return Promise.reject(new DeadlineExceeded());
          }
          return processCutout(input);
        },
      });
      await expect(
        handleItemCutout(flaky, { data: { itemId: once.id }, retryCount: 0 }),
      ).rejects.toBeInstanceOf(DeadlineExceeded);
      await handleItemCutout(flaky, { data: { itemId: once.id }, retryCount: 1 });
      expect(await row(once.id)).toMatchObject({ cleanupStatus: 'DONE', cutoutOpenAttempts: 1 });
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(1);
      expect(await opsCount(prisma, 'cleanup_failed_crash')).toBe(1);
    });

    it('(n) kesik görüntü işlenirken parça silinir → 204; iş satırı bulamaz, sayaç yok, dosyalar silme kuyruğunda', async () => {
      const item = await pendingItem();
      expect((await putCutout(h.app, me.token, item.id, cutout, install)).statusCode).toBe(202);
      const media = await prisma.mediaFile.findFirstOrThrow({ where: { cutoutItemId: item.id } });
      const photo = await prisma.mediaFile.findFirstOrThrow({ where: { wardrobeItemId: item.id } });
      let deleted = 0;
      await runQueued(
        h.jobs,
        mediaDeps(prisma, h.clock, storage, {
          processCutout: async (input) => {
            const del = await request(
              h.app,
              'DELETE',
              `/api/v1/wardrobe/items/${item.id}`,
              me.token,
            );
            deleted = del.statusCode;
            return processCutout(input);
          },
        }),
        JOBS.itemCutout,
      );
      expect(deleted).toBe(204);
      expect(await prisma.wardrobeItem.count({ where: { id: item.id } })).toBe(0);
      expect(await prisma.mediaFile.count({ where: { id: { in: [media.id, photo.id] } } })).toBe(0);
      expect(await cleanupFailedTotal(prisma)).toBe(0);
      expect(await opsCount(prisma, 'cleanup_done')).toBe(0);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(0);
      // İşin ürettiği dosyalar bağlanamadı ve silindi; yüklenen dosya ve fotoğraf giden kutusunda.
      expect(await exists(storage.variantPath(media.storageKey, 'large'))).toBe(false);
      expect(await exists(storage.variantPath(media.storageKey, 'small'))).toBe(false);
      expect(
        await prisma.mediaDeletionQueue.count({
          where: { storageKey: { in: [media.storageKey, photo.storageKey] } },
        }),
      ).toBe(2);
    });

    it('(v) kesik görüntüsü çökmüş parçanın silinmesi: upload_crash_day +1, upload_failed_day değişmez; iş active iken yeniden denemede', async () => {
      const del = async (id: string) =>
        expect(
          (await request(h.app, 'DELETE', `/api/v1/wardrobe/items/${id}`, me.token)).statusCode,
        ).toBe(204);
      const accepted = async () => {
        const item = await pendingItem();
        expect((await putCutout(h.app, me.token, item.id, cutout, install)).statusCode).toBe(202);
        return item.id;
      };
      // İş artık etkin değil: silmede sayılır.
      const idle = await accepted();
      h.jobs.clear();
      await prisma.wardrobeItem.update({ where: { id: idle }, data: { cutoutOpenAttempts: 1 } });
      await del(idle);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(1);

      // Çökmeden hemen sonra: iş süresi dolup yeniden denenince sayılır; fren tutar ve bekleyen kapanır.
      const waiting = await accepted();
      h.jobs.clear();
      const crashed = await accepted();
      await expect(
        runQueued(
          h.jobs,
          mediaDeps(prisma, h.clock, storage, {
            processCutout: () => Promise.reject(new DeadlineExceeded()),
          }),
          JOBS.itemCutout,
        ),
      ).rejects.toBeInstanceOf(DeadlineExceeded);
      await del(crashed);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(1);
      await handleItemCutout(mediaDeps(prisma, h.clock, storage, { jobs: h.jobs }), {
        data: { itemId: crashed },
        retryCount: 1,
      });
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(2);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
      expect(await opsCount(prisma, 'cleanup_failed_crash')).toBe(2);
      expect((await row(waiting)).cleanupStatus).toBe('FAILED');
    });

    it('(q) hiç başlamamış iş: 2 saat sonra süpürme durumu değiştirmez, işi tek kez yeniden kuyruğa alır; 7 gün + 1 dk → timeout', async () => {
      const sweep = () =>
        runCleanupHourly({
          prisma,
          clock: h.clock,
          log: silentLog,
          media: { limiter: deps().limiter, storage, jobs: h.jobs },
        });
      const item = await pendingItem();
      expect((await putCutout(h.app, me.token, item.id, cutout, install)).statusCode).toBe(202);
      const media = await prisma.mediaFile.findFirstOrThrow({ where: { cutoutItemId: item.id } });
      h.jobs.clear(); // worker durmuş / iş kaybolmuş

      h.clock.advance(2 * HOUR_MS);
      await sweep();
      await sweep();
      expect(await row(item.id)).toMatchObject({
        status: 'READY',
        cleanupStatus: 'PENDING',
        cutoutAttemptStartedAt: null,
        cutoutOpenAttempts: 0,
      });
      expect(await prisma.mediaFile.count({ where: { id: media.id } })).toBe(1);
      expect(await cleanupFailedTotal(prisma)).toBe(0);
      // Durum yazısı yok; iş yalnız bir kez (aynı singletonKey) yeniden gönderildi.
      expect(h.jobs.jobs.filter((j) => j.name === JOBS.itemCutout)).toEqual([
        {
          name: JOBS.itemCutout,
          data: { itemId: item.id },
          options: { singletonKey: `cutout:${item.id}` },
        },
      ]);

      h.jobs.clear(); // yeniden gönderilen iş de hiç başlamadı
      const readyAt = (await row(item.id)).readyAt!;
      h.clock.set(new Date(readyAt.getTime() + 7 * DAY_MS + MINUTE_MS));
      await sweep();
      expect(await row(item.id)).toMatchObject({ status: 'READY', cleanupStatus: 'FAILED' });
      expect(await opsCount(prisma, 'cleanup_failed_timeout')).toBe(1);
      expect(await prisma.mediaFile.count({ where: { id: media.id } })).toBe(0);
      expect(
        await prisma.mediaDeletionQueue.count({ where: { storageKey: media.storageKey } }),
      ).toBe(1);
    });

    it('iş kuyruğa eklenemezse 8.10 transaction geri alınır: 500, kesik satırı ve geçici dosya yok, PENDING', async () => {
      const item = await pendingItem();
      h.jobs.failNextTxEnqueue = new Error('kuyruk yok');
      const res = await putCutout(h.app, me.token, item.id, cutout, install);
      expect(res.statusCode).toBe(500);
      expect(await prisma.mediaFile.count({ where: { kind: 'ITEM_CUTOUT' } })).toBe(0);
      expect(await uploadFileCount(storage)).toBe(0);
      expect((await row(item.id)).cleanupStatus).toBe('PENDING');
      // Sonraki gönderim olağan.
      expect((await putCutout(h.app, me.token, item.id, cutout, install)).statusCode).toBe(202);
    });
  });

  // Requirements KOMBIN-GARDIROP-05 "Fren iki yönlüdür" ve test (o), karar 44: kesik görüntüde
  // `cutout_open_attempts` koşulu yoktur (asıl fotoğraf ve paylaşımda `open_attempts` ≥ 1 kalır).
  describe('çökme freni iki yönlü (sözleşme 8.10 (s), (t), (u))', () => {
    let calls = 0;
    beforeEach(() => {
      calls = 0;
    });
    const counting = (onClosureStep?: (index: number) => boolean) =>
      mediaDeps(prisma, h.clock, storage, {
        processCutout: (input) => {
          calls++;
          return processCutout(input);
        },
        ...(onClosureStep ? { onClosureStep } : {}),
      });
    const holdBrake = async (hits: number) => {
      for (let i = 0; i < hits; i++) await deps().limiter.hit(RULES.uploadCrashDay, me.userId);
    };
    async function acceptedCutout(owner: { token: string } = me): Promise<string> {
      const item = await pendingItem(install, owner);
      const res = await putCutout(h.app, owner.token, item.id, cutout, install);
      expect(res.statusCode, res.body).toBe(202);
      h.jobs.clear();
      return item.id;
    }
    const cutoutMedia = (id: string) => prisma.mediaFile.count({ where: { cutoutItemId: id } });

    it.each(['cutout', 'photo'] as const)(
      '(s) freni tutan çökme (%s): hiç denenmemiş bekleyen kesik görüntü toplu kapatmada işlenmeden kapanır',
      async (trigger) => {
        const waiting = await acceptedCutout();
        const foreign = await acceptedCutout(other);
        const freshPhoto = await insertItem(prisma, me.userId, { status: 'PROCESSING' });
        expect(await row(waiting)).toMatchObject({
          cutoutOpenAttempts: 0,
          cutoutAttemptStartedAt: null,
        });

        if (trigger === 'cutout') {
          const crashed = await acceptedCutout();
          await prisma.wardrobeItem.update({
            where: { id: crashed },
            data: { cutoutOpenAttempts: 2 },
          });
          await holdBrake(1); // bugün bir çöken iş daha önce
          await handleItemCutout(counting(), { data: { itemId: crashed }, retryCount: 2 });
          expect(await opsCount(prisma, 'cleanup_failed_crash')).toBe(1);
        } else {
          const crashed = await insertItem(prisma, me.userId, {
            status: 'PROCESSING',
            openAttempts: 2,
          });
          await holdBrake(1);
          await handleItemProcess(counting(), { data: { itemId: crashed.id }, retryCount: 2 });
          expect(await opsCount(prisma, 'upload_failed_crash')).toBe(1);
        }

        const closed = async () => {
          expect(calls).toBe(0);
          expect(await row(waiting)).toMatchObject({
            status: 'READY',
            cleanupStatus: 'FAILED',
            cutoutOpenAttempts: 0,
            cutoutAttemptStartedAt: null,
            uploaderInstallHash: null,
          });
          expect(await cutoutMedia(waiting)).toBe(0);
          expect(await opsCount(prisma, 'cleanup_failed_crash_user')).toBe(1);
          // Yalnız tetikleyen çökme sayıldı; kapatma iki kullanıcı sayacını da artırmaz.
          expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(2);
          expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(
            trigger === 'photo' ? 1 : 0,
          );
        };
        await closed();
        // Kapanan görüntünün kuyruktaki işi sonradan başlar: hiçbir şey yapmadan biter.
        await handleItemCutout(counting(), { data: { itemId: waiting }, retryCount: 0 });
        await closed();

        // Hiç denenmemiş asıl fotoğrafa ve başka kullanıcının kesik görüntüsüne dokunulmaz.
        expect((await row(freshPhoto.id)).status).toBe('PROCESSING');
        expect((await row(foreign)).cleanupStatus).toBe('PENDING');
        expect(await cutoutMedia(foreign)).toBe(1);
      },
    );

    it('(t) fren tutuluyken kabul edilen kesik görüntü 202 alır, ilk deneme başında işlenmeden kapanır', async () => {
      const item = await pendingItem();
      await holdBrake(2);
      expect((await putCutout(h.app, me.token, item.id, cutout, install)).statusCode).toBe(202);
      const noClosure = counting(() => {
        throw new Error('kapatma başlamamalı');
      });
      expect(await runQueued(h.jobs, noClosure, JOBS.itemCutout)).toBe(1);
      expect(calls).toBe(0);
      expect(await row(item.id)).toMatchObject({
        status: 'READY',
        cleanupStatus: 'FAILED',
        cutoutOpenAttempts: 0,
        uploaderInstallHash: null,
      });
      expect(await cutoutMedia(item.id)).toBe(0);
      expect(await opsCount(prisma, 'cleanup_failed_crash_user')).toBe(1);
      expect(await opsCount(prisma, 'cleanup_failed_crash')).toBe(0);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(2);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
      const get = await request(h.app, 'GET', `/api/v1/wardrobe/items/${item.id}`, me.token);
      expect(get.json().item).toMatchObject({ activeView: 'ORIGINAL', cutout: null });
    });

    it('(u) toplu kapatmanın yetişmediği hiç denenmemiş kesik görüntü deneme başında kapanır', async () => {
      const ids = [await acceptedCutout(), await acceptedCutout()].sort();
      const crashed = await acceptedCutout();
      await prisma.wardrobeItem.update({ where: { id: crashed }, data: { cutoutOpenAttempts: 2 } });
      await holdBrake(1);
      // Kapatma ilk kayıttan sonra kesilir (süreç ölümü; 20 sınırını aşan kayıtla aynı durum).
      await handleItemCutout(
        counting(() => false),
        { data: { itemId: crashed }, retryCount: 2 },
      );
      expect((await row(ids[0]!)).cleanupStatus).toBe('FAILED');
      expect((await row(ids[1]!)).cleanupStatus).toBe('PENDING');

      await handleItemCutout(counting(), { data: { itemId: ids[1]! }, retryCount: 0 });
      expect(calls).toBe(0);
      expect(await row(ids[1]!)).toMatchObject({ status: 'READY', cleanupStatus: 'FAILED' });
      expect(await opsCount(prisma, 'cleanup_failed_crash_user')).toBe(2);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(2);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
    });
  });

  describe('cleanup.hourly (4)', () => {
    it('(a) 1 saatlik yarım deneme: k < 2 yeniden kuyruk, k ≥ 2 FAILED; (b) 7 gün → timeout', async () => {
      const sweep = () =>
        runCleanupHourly({
          prisma,
          clock: h.clock,
          log: silentLog,
          media: { limiter: deps().limiter, storage, jobs: h.jobs },
        });
      const once = await pendingItem();
      const twice = await pendingItem();
      const never = await pendingItem();
      for (const item of [once, twice, never]) {
        expect((await putCutout(h.app, me.token, item.id, cutout, install)).statusCode).toBe(202);
      }
      h.jobs.clear();
      const started = new Date(h.clock.now().getTime() - 2 * HOUR_MS);
      await prisma.wardrobeItem.update({
        where: { id: once.id },
        data: { cutoutOpenAttempts: 1, cutoutAttemptStartedAt: started },
      });
      await prisma.wardrobeItem.update({
        where: { id: twice.id },
        data: { cutoutOpenAttempts: 2, cutoutAttemptStartedAt: started },
      });
      await sweep();
      expect(h.jobs.jobs.filter((j) => j.name === JOBS.itemCutout)).toEqual([
        {
          name: JOBS.itemCutout,
          data: { itemId: once.id },
          options: { singletonKey: `cutout:${once.id}` },
        },
      ]);
      expect((await row(once.id)).cleanupStatus).toBe('PENDING');
      expect((await row(twice.id)).cleanupStatus).toBe('FAILED');
      expect((await row(never.id)).cleanupStatus).toBe('PENDING');
      expect(await opsCount(prisma, 'cleanup_failed_crash')).toBe(1);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(1);

      // (b): hiç başlamamış iş 7 gün sonra kapanır.
      h.clock.advance(7 * DAY_MS + MINUTE_MS);
      await prisma.wardrobeItem.update({
        where: { id: once.id },
        data: { cutoutAttemptStartedAt: h.clock.now() },
      });
      await sweep();
      expect((await row(never.id)).cleanupStatus).toBe('FAILED');
      // Son 6 dakikada denemesi başlamış kayıt atlanır.
      expect((await row(once.id)).cleanupStatus).toBe('PENDING');
      expect(await opsCount(prisma, 'cleanup_failed_timeout')).toBe(1);
    });

    it('(r) son denemesi 30 dk önce başlamış yarım iş: süpürme dokunmaz, iş gönderilmez', async () => {
      const item = await pendingItem();
      expect((await putCutout(h.app, me.token, item.id, cutout, install)).statusCode).toBe(202);
      h.jobs.clear();
      await prisma.wardrobeItem.update({
        where: { id: item.id },
        data: {
          cutoutOpenAttempts: 2,
          cutoutAttemptStartedAt: new Date(h.clock.now().getTime() - 30 * MINUTE_MS),
        },
      });
      await runCleanupHourly({
        prisma,
        clock: h.clock,
        log: silentLog,
        media: { limiter: deps().limiter, storage, jobs: h.jobs },
      });
      expect((await row(item.id)).cleanupStatus).toBe('PENDING');
      expect(h.jobs.of(JOBS.itemCutout)).toHaveLength(0);
      expect(await cleanupFailedTotal(prisma)).toBe(0);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(0);
    });
  });

  describe('sözleşme test listesi tamamlama (8.5 (b)/(c), 8.10 (c), (e), (f), (h), (k), (m), 8.11 (f))', () => {
    it('8.10 (c) X-Install-Id olmadan yüklenen parçaya her gönderim 409; (c) başka kurulumdan sonra yükleyen kurulum 202', async () => {
      const anonymous = await pendingItem(null);
      expect((await row(anonymous.id)).uploaderInstallHash).toBeNull();
      for (const installId of [install, randomUUID()]) {
        const res = await putCutout(h.app, me.token, anonymous.id, cutout, installId);
        expect(res.statusCode).toBe(409);
        expect(res.json().error.code).toBe('CLEANUP_CLOSED');
      }
      expect((await row(anonymous.id)).cleanupStatus).toBe('PENDING');
      expect((await cleanupFailure(h.app, me.token, anonymous.id, install)).statusCode).toBe(409);

      const item = await pendingItem();
      expect((await putCutout(h.app, me.token, item.id, cutout, randomUUID())).statusCode).toBe(
        409,
      );
      const own = await putCutout(h.app, me.token, item.id, cutout, install);
      expect(own.statusCode, own.body).toBe(202);
    });

    it('8.10 (e) PROCESSING 409 → READY olunca aynı gönderim 202; FAILED parça 409 CLEANUP_CLOSED; silinmiş parça 404', async () => {
      const res = await upload(h.app, me.token, photo, { install });
      const id = res.json().item.id as string;
      const early = await putCutout(h.app, me.token, id, cutout, install);
      expect(early.json().error.code).toBe('ITEM_STILL_PROCESSING');
      await runQueued(h.jobs, deps(), JOBS.itemProcess);
      expect((await putCutout(h.app, me.token, id, cutout, install)).statusCode).toBe(202);

      const failed = await insertItem(prisma, me.userId, { status: 'FAILED' });
      const closed = await putCutout(h.app, me.token, failed.id, cutout, install);
      expect(closed.statusCode).toBe(409);
      expect(closed.json().error.code).toBe('CLEANUP_CLOSED');
      const failedNotice = await cleanupFailure(h.app, me.token, failed.id, install);
      expect(failedNotice.statusCode).toBe(409);
      expect(failedNotice.json().error.code).toBe('CLEANUP_CLOSED');

      const gone = await pendingItem();
      expect(
        (await request(h.app, 'DELETE', `/api/v1/wardrobe/items/${gone.id}`, me.token)).statusCode,
      ).toBe(204);
      expect((await putCutout(h.app, me.token, gone.id, cutout, install)).statusCode).toBe(404);
      expect((await cleanupFailure(h.app, me.token, gone.id, install)).statusCode).toBe(404);
    });

    it('8.11 (f) PROCESSING parça → 409 ITEM_STILL_PROCESSING, durum değişmez', async () => {
      const res = await upload(h.app, me.token, photo, { install });
      const id = res.json().item.id as string;
      const notice = await cleanupFailure(h.app, me.token, id, install);
      expect(notice.statusCode).toBe(409);
      expect(notice.json().error.code).toBe('ITEM_STILL_PROCESSING');
      expect(await row(id)).toMatchObject({ status: 'PROCESSING', cleanupStatus: null });
      expect(await cleanupFailedTotal(prisma)).toBe(0);
    });

    it('8.10 (f) sınır değerleri: 1080 × 1440 orijinal (large 810 × 1080) ve 60 × 100 orijinal', async () => {
      const tall = await solidJpeg(1080, 1440);
      const cases: { original: Buffer; size: [number, number]; status: number }[] = [
        { original: tall, size: [811, 1080], status: 202 }, // ±1 px
        { original: tall, size: [750, 1005], status: 202 }, // %0,5
        { original: tall, size: [810, 1094], status: 422 }, // %1,3 ve 14 px
        { original: tall, size: [1081, 1441], status: 422 }, // en uzun kenar > 1080
        { original: await solidJpeg(60, 100), size: [60, 102], status: 202 }, // %2 ama ±1 px
        { original: tall, size: [1080, 810], status: 422 }, // 90° döndürülmüş
      ];
      for (const [index, c] of cases.entries()) {
        const res = await upload(h.app, me.token, c.original, { install });
        expect(res.statusCode).toBe(202);
        await runQueued(h.jobs, deps(), JOBS.itemProcess);
        const id = res.json().item.id as string;
        const put = await putCutout(h.app, me.token, id, await cutoutPng(...c.size), install);
        expect(put.statusCode, `durum ${index}: ${put.body}`).toBe(c.status);
        if (c.status === 422) {
          expect(put.json().error.code).toBe('CUTOUT_INVALID');
          expect(await row(id)).toMatchObject({ status: 'READY', cleanupStatus: 'FAILED' });
          const item = (
            await request(h.app, 'GET', `/api/v1/wardrobe/items/${id}`, me.token)
          ).json().item;
          expect(item.activeView).toBe('ORIGINAL');
          expect((await putCutout(h.app, me.token, id, cutout, install)).json().error.code).toBe(
            'CLEANUP_CLOSED',
          );
        }
      }
      // Saydamlıksız JPEG de reddedilir.
      const jpegItem = await pendingItem();
      const jpeg = await putCutout(h.app, me.token, jpegItem.id, await solidJpeg(), install);
      expect(jpeg.json().error.code).toBe('CUTOUT_INVALID');
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
      expect(await uploadFileCount(storage)).toBe(3); // yalnız kabul edilen üç kesik görüntü
    });

    it('8.10 (h) tamamen saydam ve tamamen opak (alfa kanallı) → 202, item.cutout içerik hatası, işleme 1 kez', async () => {
      const transparent = await sharp({
        create: {
          width: 200,
          height: 300,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .webp({ lossless: true })
        .toBuffer();
      // Tamamen opak WebP'de libwebp alfa kanalını düşürür; alfa kanallı opak görüntü PNG RGBA ile.
      const opaque = await sharp({
        create: {
          width: 200,
          height: 300,
          channels: 4,
          background: { r: 9, g: 9, b: 9, alpha: 1 },
        },
      })
        .png()
        .toBuffer();
      for (const [index, image] of [transparent, opaque].entries()) {
        const item = await pendingItem();
        const res = await putCutout(h.app, me.token, item.id, image, install);
        expect(res.statusCode, res.body).toBe(202);
        let calls = 0;
        await runQueued(
          h.jobs,
          mediaDeps(prisma, h.clock, storage, {
            processCutout: (input) => {
              calls++;
              return processCutout(input);
            },
          }),
          JOBS.itemCutout,
        );
        expect(calls).toBe(1);
        expect(await row(item.id)).toMatchObject({ status: 'READY', cleanupStatus: 'FAILED' });
        expect(await opsCount(prisma, 'cleanup_failed_rejected')).toBe(index + 1);
      }
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
      expect(await prisma.mediaFile.count({ where: { kind: 'ITEM_CUTOUT' } })).toBe(0);
    });

    it('8.10 (k) 19 parça + 1 kesik görüntü işlenirken 429 UPLOAD_PROCESSING_LIMIT (Retry-After 30); bayt sayacı yalnız kabul edilen gövde kadar', async () => {
      const first = await pendingItem();
      const second = await pendingItem();
      const bytesBefore = await counter(prisma, RULES.uploadBytesHour.name);
      expect((await putCutout(h.app, me.token, first.id, cutout, install)).statusCode).toBe(202);
      const sent = multipart({}, { field: 'cutout', filename: 'kesik.png', data: cutout }).payload
        .length;
      expect(await counter(prisma, RULES.uploadBytesHour.name)).toBe(bytesBefore + sent);

      for (let i = 0; i < 19; i++) {
        await insertItem(prisma, me.userId, { status: 'PROCESSING' });
      }
      const busy = await putCutout(h.app, me.token, second.id, cutout, install);
      expect(busy.statusCode).toBe(429);
      expect(busy.json().error.code).toBe('UPLOAD_PROCESSING_LIMIT');
      expect(busy.headers['retry-after']).toBe('30');
      expect((await row(second.id)).cleanupStatus).toBe('PENDING');
      expect(await counter(prisma, RULES.uploadBytesHour.name)).toBe(bytesBefore + sent);
      expect(await prisma.mediaFile.count({ where: { cutoutItemId: second.id } })).toBe(0);

      // Kesik görüntü işlenince yer açılır: aynı gönderim 202.
      await runQueued(h.jobs, deps(), JOBS.itemCutout);
      expect((await putCutout(h.app, me.token, second.id, cutout, install)).statusCode).toBe(202);
    });

    it('8.5 (b)/(c), 8.10 (m): PENDING iken ORIGINAL seçimi DONE sonrası ezilmez; FAILED temizlemede CUTOUT etkisiz', async () => {
      const item = await pendingItem();
      const url = `/api/v1/wardrobe/items/${item.id}`;
      const pick = await request(h.app, 'PATCH', url, me.token, { preferredView: 'ORIGINAL' });
      expect(pick.statusCode).toBe(200);
      expect(pick.json().item).toMatchObject({ preferredView: 'ORIGINAL', activeView: 'ORIGINAL' });
      expect((await putCutout(h.app, me.token, item.id, cutout, install)).statusCode).toBe(202);
      await runQueued(h.jobs, deps(), JOBS.itemCutout);
      const done = (await request(h.app, 'GET', url, me.token)).json().item;
      expect(done).toMatchObject({
        cleanupStatus: 'DONE',
        preferredView: 'ORIGINAL',
        activeView: 'ORIGINAL',
      });
      expect(done.cutout).not.toBeNull();
      const back = await request(h.app, 'PATCH', url, me.token, { preferredView: 'CUTOUT' });
      expect(back.json().item.activeView).toBe('CUTOUT');

      const failed = await pendingItem();
      expect((await cleanupFailure(h.app, me.token, failed.id, install)).statusCode).toBe(200);
      const furl = `/api/v1/wardrobe/items/${failed.id}`;
      await request(h.app, 'PATCH', furl, me.token, { preferredView: 'ORIGINAL' });
      const cut = await request(h.app, 'PATCH', furl, me.token, { preferredView: 'CUTOUT' });
      expect(cut.statusCode).toBe(200);
      expect(cut.json().item).toMatchObject({
        preferredView: 'CUTOUT',
        activeView: 'ORIGINAL',
        cutout: null,
      });
    });
  });
});
