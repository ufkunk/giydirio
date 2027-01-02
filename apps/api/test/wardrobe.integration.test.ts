// K5 gardırop uçları (sözleşme 8.1-8.9) ve yetkili medya sunumu (9.1) gerçek Postgres ile.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  bulkUpdateResponseSchema,
  wardrobeItemResponseSchema,
  wardrobeListResponseSchema,
  wardrobeStatsResponseSchema,
} from '@kombin/contract';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import { JOBS } from '../src/jobs/queues.ts';
import { runCleanupHourly } from '../src/jobs/cleanup-hourly.ts';
import { sweepProcessingItems } from '../src/jobs/media-sweep.ts';
import {
  DeadlineExceeded,
  handleItemProcess,
  LockWaitExceeded,
  type MediaJobDeps,
} from '../src/jobs/media-jobs.ts';
import { SharpGate } from '../src/jobs/sharp-gate.ts';
import { HOUR_MS, MINUTE_MS } from '../src/lib/clock.ts';
import { ContentError, processItemPhoto } from '../src/media/image.ts';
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
  abortWhileReading,
  captureLogger,
  chunkedPayload,
  counter,
  failingRefundStore,
  fillFailuresMidway,
  filePartHead,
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

describeDb('gardırop uçları ve medya (Postgres, K5)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;
  let storage: MediaStorage;
  let me: { token: string; userId: string };
  let other: { token: string; userId: string };
  let red: Buffer;
  /** Medya kotası / boş alan koruması (testte elle kapatılır). */
  let uploadsOpen = true;

  beforeAll(async () => {
    prisma = createTestPrisma();
    red = await solidJpeg();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K5_TABLES);
    storage = createTestMediaStorage();
    uploadsOpen = true;
    h = await buildAuthApp(prisma, {
      media: storage,
      capacity: { current: () => Promise.resolve({ registrationOpen: true, uploadsOpen }) },
    });
    me = await registerAndVerify(h);
    other = await registerAndVerify(h);
  });
  afterEach(async () => {
    await h.app.close();
  });

  const deps = (extra = {}) => mediaDeps(prisma, h.clock, storage, extra);
  const processAll = (extra = {}, retryCount = 0) =>
    runQueued(h.jobs, deps(extra), JOBS.itemProcess, retryCount);

  /** Yükle + işle → READY parça. */
  async function readyItem(token = me.token) {
    const res = await upload(h.app, token, red);
    expect(res.statusCode, res.body).toBe(202);
    await processAll();
    const get = await request(h.app, 'GET', `/api/v1/wardrobe/items/${res.json().item.id}`, token);
    return wardrobeItemResponseSchema.parse(get.json()).item;
  }

  // ---------------- 8.1 + item.process ----------------
  describe('8.1 POST /wardrobe/items ve item.process', () => {
    it('202 PROCESSING → işçi → READY, renk önerisi RED, temizleme PENDING; aynı anahtar 200', async () => {
      const key = randomUUID();
      const res = await upload(h.app, me.token, red, { key });
      expect(res.statusCode, res.body).toBe(202);
      const created = wardrobeItemResponseSchema.parse(res.json()).item;
      expect(created).toMatchObject({
        status: 'PROCESSING',
        clientUploadId: key,
        photo: null,
        cleanupStatus: null,
        activeView: null,
      });
      expect(h.jobs.of(JOBS.itemProcess)).toEqual([{ itemId: created.id }]);

      // Aynı anahtar: gövde okunmadan 200, yeni iş yok.
      const again = await upload(h.app, me.token, red, { key });
      expect(again.statusCode).toBe(200);
      expect(again.json().item.id).toBe(created.id);
      expect(h.jobs.of(JOBS.itemProcess)).toHaveLength(1);

      expect(await processAll()).toBe(1);
      const item = await prisma.wardrobeItem.findUniqueOrThrow({ where: { id: created.id } });
      expect(item).toMatchObject({
        status: 'READY',
        suggestedColor: 'RED',
        cleanupStatus: 'PENDING',
        openAttempts: 0,
      });
      const media = await prisma.mediaFile.findFirstOrThrow({
        where: { wardrobeItemId: created.id },
      });
      expect(media).toMatchObject({ width: 200, height: 300, uploadKey: null });
      expect(media.processedAt).not.toBeNull();
      expect(existsSync(storage.variantPath(media.storageKey, 'large'))).toBe(true);
      expect(existsSync(storage.variantPath(media.storageKey, 'small'))).toBe(true);

      const get = await request(h.app, 'GET', `/api/v1/wardrobe/items/${created.id}`, me.token);
      expect(wardrobeItemResponseSchema.parse(get.json()).item).toMatchObject({
        status: 'READY',
        photo: { mediaId: media.id, width: 200, height: 300 },
        cleanupStatus: 'PENDING',
        activeView: 'ORIGINAL',
        suggestedColor: 'RED',
        isTagged: false,
      });
    });

    it('400 anahtar yok, 415 multipart değil, 422 resim değil; saatlik bayt okunan kadar kalır', async () => {
      const body = multipart({}, { field: 'photo', data: red });
      const noKey = await h.app.inject({
        method: 'POST',
        url: '/api/v1/wardrobe/items',
        payload: body.payload,
        headers: { authorization: `Bearer ${me.token}`, 'content-type': body.contentType },
      });
      expect(noKey.statusCode).toBe(400);
      expect(noKey.json().error.details.fields[0].path).toBe('Idempotency-Key');

      const json = await upload(h.app, me.token, red, { contentType: 'application/json' });
      expect(json.statusCode).toBe(415);

      const text = Buffer.from('bu bir resim değil '.repeat(20));
      const notImage = await upload(h.app, me.token, text);
      expect(notImage.statusCode).toBe(422);
      expect(notImage.json().error.code).toBe('UNSUPPORTED_IMAGE_TYPE');
      // Ayrılan 10 MB iade edildi: sayaçta yalnız okunan gövdeler (415'te gövde okunmadı).
      const sent = multipart({}, { field: 'photo', data: text }).payload.length;
      expect(await counter(prisma, RULES.uploadBytesHour.name)).toBe(sent);
      expect(await prisma.wardrobeItem.count()).toBe(0);
      expect(await prisma.mediaFile.count()).toBe(0);
    });

    it('K5 K-6 422 IMAGE_TOO_LARGE: kenar 4.096 px üstü (iki yönde) ve başlığı 20.000 × 20.000 diyen PNG; 4.096 × 4.096 kabul', async () => {
      for (const [w, h2] of [
        [4097, 16],
        [16, 4097],
      ] as const) {
        const res = await upload(h.app, me.token, await solidJpeg(w, h2));
        expect(res.statusCode, `${w}×${h2}`).toBe(422);
        expect(res.json().error.code).toBe('IMAGE_TOO_LARGE');
      }
      // Piksel sınırı başlıktan okunur, çözümleme yapılmaz: IHDR'si 20.000 × 20.000 (4·10⁸ piksel) diyen
      // küçük PNG de reddedilir.
      const png = await sharp({
        create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } },
      })
        .png()
        .toBuffer();
      png.writeUInt32BE(20_000, 16);
      png.writeUInt32BE(20_000, 20);
      png.writeUInt32BE(crc32(png.subarray(12, 29)), 29); // IHDR CRC'si (tür + 13 bayt veri)
      const huge = await upload(h.app, me.token, png);
      expect(huge.statusCode).toBe(422);
      expect(huge.json().error.code).toBe('IMAGE_TOO_LARGE');
      expect(await prisma.wardrobeItem.count()).toBe(0);
      expect(await uploadFileCount(storage)).toBe(0);
      // Sınırda (en uzun kenar 4.096, piksel tam 16.777.216) kabul.
      const edge = await upload(h.app, me.token, await solidJpeg(4096, 4096));
      expect(edge.statusCode, edge.body).toBe(202);
    });

    it('K5 K-6 sihirli bayt: GIF ve HEIC (dosya adı/türü .jpg dese de) → 422 UNSUPPORTED_IMAGE_TYPE, dosya ve kayıt yok', async () => {
      const gif = await sharp({
        create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } },
      })
        .gif()
        .toBuffer();
      expect(gif.subarray(0, 6).toString('latin1')).toBe('GIF89a');
      const heic = Buffer.concat([
        Buffer.from([0, 0, 0, 0x18]),
        Buffer.from('ftypheic\0\0\0\0mif1heic', 'latin1'),
        Buffer.alloc(256, 7),
      ]);
      for (const [name, data] of [
        ['GIF', gif],
        ['HEIC', heic],
      ] as const) {
        const res = await upload(h.app, me.token, data);
        expect(res.statusCode, name).toBe(422);
        expect(res.json().error.code, name).toBe('UNSUPPORTED_IMAGE_TYPE');
      }
      expect(await prisma.wardrobeItem.count()).toBe(0);
      expect(await prisma.mediaFile.count()).toBe(0);
      expect(await uploadFileCount(storage)).toBe(0);
    });

    it('K5 K-3 bilinmeyen parça adı details path’ine ham yazılmaz (unknownPart); bilinen ad olduğu gibi', async () => {
      const send = (fields: Record<string, string>) => {
        const body = multipart(fields, { field: 'photo', data: red });
        return h.app.inject({
          method: 'POST',
          url: '/api/v1/wardrobe/items',
          payload: body.payload,
          headers: {
            authorization: `Bearer ${me.token}`,
            'x-forwarded-for': nextIp(),
            'content-type': body.contentType,
            'idempotency-key': randomUUID(),
          },
        });
      };
      const raw = 'gizli<script>' + 'x'.repeat(300);
      const res = await send({ [raw]: 'deger' });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.details.fields).toEqual([
        { path: 'unknownPart', issue: 'not_allowed' },
      ]);
      expect(res.body).not.toContain('gizli');
      const tooLong = await send({ sourceHash: 'a'.repeat(5000) });
      expect(tooLong.statusCode).toBe(400);
      expect(tooLong.json().error.details.fields[0].path).toBe('sourceHash');
    });

    it('K5 K-2 geçici dosya yazılamazsa (ENOENT/ENOSPC gibi sistem hatası) 500 INTERNAL_ERROR; kayıt yok, bayt iade, sonra 202', async () => {
      const key = randomUUID();
      const spy = vi
        .spyOn(storage, 'uploadPath')
        .mockReturnValue(path.join(os.tmpdir(), `kombin-yok-${randomUUID()}`, 'dosya'));
      const res = await upload(h.app, me.token, red, { key });
      spy.mockRestore();
      expect(res.statusCode).toBe(500);
      expect(res.json().error.code).toBe('INTERNAL_ERROR');
      expect(await prisma.wardrobeItem.count()).toBe(0);
      expect(await prisma.mediaFile.count()).toBe(0);
      const again = await upload(h.app, me.token, red, { key });
      expect(again.statusCode, again.body).toBe(202);
    });

    it('K5 Ö-1: iş kuyruğa eklenemezse transaction geri alınır: 500, kayıt/medya/geçici dosya yok; aynı anahtarla sonra 202', async () => {
      const key = randomUUID();
      h.jobs.failNextTxEnqueue = new Error('kuyruk yok');
      const res = await upload(h.app, me.token, red, { key });
      expect(res.statusCode).toBe(500);
      expect(await prisma.wardrobeItem.count()).toBe(0);
      expect(await prisma.mediaFile.count()).toBe(0);
      expect(await uploadFileCount(storage)).toBe(0);
      const again = await upload(h.app, me.token, red, { key });
      expect(again.statusCode).toBe(202);
      expect(h.jobs.of(JOBS.itemProcess)).toEqual([{ itemId: again.json().item.id }]);
    });

    it('bayt iadesi hata verirse kabul edilen yükleme 202 kalır; hata mesajı olmadan loglanır', async () => {
      await h.app.close();
      const { logger, lines } = captureLogger();
      h = await buildAuthApp(prisma, {
        media: storage,
        logger,
        rateLimitStore: failingRefundStore(prisma),
      });
      const body = multipart({}, { field: 'photo', data: red });
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/wardrobe/items',
        payload: slowPayload(body.payload, () => Promise.resolve()),
        headers: {
          authorization: `Bearer ${me.token}`,
          'x-forwarded-for': nextIp(),
          'content-type': body.contentType,
          'idempotency-key': randomUUID(),
        },
      });
      expect(res.statusCode, res.body).toBe(202);
      expect(h.jobs.of(JOBS.itemProcess)).toHaveLength(1);
      expect(await uploadFileCount(storage)).toBe(1);
      const log = lines.join('');
      expect(log).toContain('Yükleme baytı iade edilemedi');
      expect(log).not.toContain('gizli-iade-hatasi');
    });

    it('geçici dosya silinemezse yanıt değişmez (422); yalnız hata kodu loglanır, yol yazılmaz', async () => {
      await h.app.close();
      const { logger, lines } = captureLogger();
      h = await buildAuthApp(prisma, { media: storage, logger });
      vi.spyOn(storage, 'remove').mockImplementation((file) =>
        Promise.reject(Object.assign(new Error(`EACCES: unlink '${file}'`), { code: 'EACCES' })),
      );
      const res = await upload(h.app, me.token, Buffer.from('bu bir resim değil'));
      expect(res.statusCode).toBe(422);
      const line = lines.find((l) => l.includes('Geçici yükleme dosyası silinemedi'));
      expect(JSON.parse(line!)).toMatchObject({ code: 'EACCES' });
      const [name] = await readdir(path.join(storage.root, 'uploads'));
      expect(name).toMatch(/^[0-9a-f]{32}$/);
      expect(lines.join('')).not.toContain(name);
    });

    it('bağlantı gövde ortasında koparsa kayıt, iş ve geçici dosya kalmaz; okunmayan bayt iade edilir', async () => {
      await h.app.listen({ port: 0, host: '127.0.0.1' });
      const body = multipart({}, { field: 'photo', data: Buffer.alloc(1_500_000, 3) });
      const sent = 600_000;
      const result = await abortWhileReading(h.app, storage, {
        method: 'POST',
        path: '/api/v1/wardrobe/items',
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
          const bytes = await counter(prisma, RULES.uploadBytesHour.name);
          expect(bytes).toBeGreaterThan(0);
          expect(bytes).toBeLessThanOrEqual(sent);
        },
        { timeout: 5_000 },
      );
      expect(await prisma.wardrobeItem.count()).toBe(0);
      expect(await prisma.mediaFile.count()).toBe(0);
      expect(h.jobs.of(JOBS.itemProcess)).toHaveLength(0);
    });

    it('413 PAYLOAD_TOO_LARGE: 10 MB + 64 KB üstü gövde', async () => {
      const big = Buffer.alloc(10_551_297 + 1024, 1);
      const res = await upload(h.app, me.token, big);
      expect(res.statusCode).toBe(413);
      expect(await prisma.wardrobeItem.count()).toBe(0);
    });

    it('503 UPLOADS_PAUSED (Retry-After 3600); o hâldeyken READY kaydın aynı anahtarla tekrarı 200', async () => {
      const key = randomUUID();
      expect((await upload(h.app, me.token, red, { key })).statusCode).toBe(202);
      await processAll();
      uploadsOpen = false;
      const paused = await upload(h.app, me.token, red);
      expect(paused.statusCode).toBe(503);
      expect(paused.json().error.code).toBe('UPLOADS_PAUSED');
      expect(paused.headers['retry-after']).toBe('3600');
      const again = await upload(h.app, me.token, red, { key });
      expect(again.statusCode).toBe(200);
      expect(again.json().item.status).toBe('READY');
      expect(await prisma.wardrobeItem.count()).toBe(1);
      expect(await prisma.mediaFile.count()).toBe(1);
    });

    // Kugisaki K5 Ö-1 regresyonu: parçalı aktarımda sınır aşımı isteği asılı bırakıyordu.
    it('parçalı aktarım (Content-Length yok): gövde ve dosya sınırında akış kesilir, hemen 413', async () => {
      const send = (payload: Readable, contentType: string) =>
        h.app.inject({
          method: 'POST',
          url: '/api/v1/wardrobe/items',
          payload,
          headers: {
            authorization: `Bearer ${me.token}`,
            'x-forwarded-for': nextIp(),
            'content-type': contentType,
            'idempotency-key': randomUUID(),
          },
        });
      const total = 30 * 1024 * 1024;
      const bodyMax = 10_551_296;

      // (a) Dosya 10 MB'ı aşar (busboy dosya sınırı): okuma o anda durur.
      const file = filePartHead('photo');
      const big = chunkedPayload(file.head, total);
      const res = await send(big.stream, file.contentType);
      expect(res.statusCode).toBe(413);
      expect(res.json().error.code).toBe('PAYLOAD_TOO_LARGE');
      expect(big.produced()).toBeLessThan(total);
      // Ayırma gövde üst sınırı kadardı; okunmayan kısım iade edildi, okunan sayılı kaldı.
      const afterFile = await counter(prisma, RULES.uploadBytesHour.name);
      expect(afterFile).toBeGreaterThan(10 * 1024 * 1024);
      expect(afterFile).toBeLessThanOrEqual(bodyMax);

      // (b) Dosya parçası hiç başlamadan gövde 10 MB + 64 KB'ı aşar (gövde sınırı).
      const preamble = chunkedPayload(Buffer.alloc(0), total);
      const res2 = await send(preamble.stream, file.contentType);
      expect(res2.statusCode).toBe(413);
      expect(preamble.produced()).toBeLessThan(total);
      // Okunan ayırmayı aştı: sayaç ayrılan kadar (sınırda) kalır.
      expect((await counter(prisma, RULES.uploadBytesHour.name)) - afterFile).toBe(bodyMax);

      expect(await prisma.wardrobeItem.count()).toBe(0);
      expect(await uploadFileCount(storage)).toBe(0);
    });

    it('eşzamanlı aynı Idempotency-Key: ilk yüklemede ve FAILED sonrasında biri 202, biri 200, tek satır', async () => {
      slowRemove(storage);
      const key = randomUUID();
      const first = await Promise.all([
        upload(h.app, me.token, red, { key }),
        upload(h.app, me.token, red, { key }),
      ]);
      expect(first.map((r) => r.statusCode).sort()).toEqual([200, 202]);
      expect(first[0]!.json().item.id).toBe(first[1]!.json().item.id);
      expect(await prisma.wardrobeItem.count({ where: { clientUploadId: key } })).toBe(1);
      expect(await prisma.mediaFile.count()).toBe(1);
      expect(await uploadFileCount(storage)).toBe(1); // yalnız kabul edilen dosya
      const oldId = first[0]!.json().item.id as string;

      await processAll({ processPhoto: () => Promise.reject(new ContentError('bozuk')) });
      expect((await prisma.wardrobeItem.findUniqueOrThrow({ where: { id: oldId } })).status).toBe(
        'FAILED',
      );

      const retry = await Promise.all([
        upload(h.app, me.token, red, { key }),
        upload(h.app, me.token, red, { key }),
      ]);
      expect(retry.map((r) => r.statusCode).sort()).toEqual([200, 202]);
      const rows = await prisma.wardrobeItem.findMany({ where: { clientUploadId: key } });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'PROCESSING' });
      expect(rows[0]!.id).not.toBe(oldId);
      expect(retry[0]!.json().item.id).toBe(rows[0]!.id);
      expect(retry[1]!.json().item.id).toBe(rows[0]!.id);
      // 200 alan isteğin geçici dosyası silindi: yeni kaydın dosyası + FAILED kaydın silme kuyruğundaki
      // (media.purge'ün sileceği) eski dosyası.
      expect(await uploadFileCount(storage)).toBe(2);
    });

    it('eşzamanlı saatlik bayt: sayaçta tek yüklemelik yer varken üç istekten biri 202, ikisi 429; sayaç sınırı geçmez', async () => {
      const length = multipart({}, { field: 'photo', data: red }).payload.length;
      const limit = 524_288_000;
      const preset = limit - length - 10;
      const held = await deps().limiter.reserveAmount(RULES.uploadBytesHour, me.userId, preset);
      expect(held.allowed).toBe(true);

      const results = await Promise.all([
        upload(h.app, me.token, red),
        upload(h.app, me.token, red),
        upload(h.app, me.token, red),
      ]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([202, 429, 429]);
      for (const r of results.filter((x) => x.statusCode === 429)) {
        expect(r.json().error.code).toBe('RATE_LIMITED');
      }
      const total = await counter(prisma, RULES.uploadBytesHour.name);
      expect(total).toBe(preset + length);
      expect(total).toBeLessThanOrEqual(limit);
      expect(await uploadFileCount(storage)).toBe(1);
    });

    it('19 PROCESSING kayıtta aynı anda iki yükleme: biri 202, öbürü 429 UPLOAD_PROCESSING_LIMIT (kilit altında), geçici dosya silinir', async () => {
      for (let i = 0; i < 19; i++) {
        await insertItem(prisma, me.userId, { status: 'PROCESSING' });
      }
      const results = await Promise.all([
        upload(h.app, me.token, red),
        upload(h.app, me.token, red),
      ]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([202, 429]);
      const rejected = results.find((r) => r.statusCode === 429)!;
      expect(rejected.json().error.code).toBe('UPLOAD_PROCESSING_LIMIT');
      expect(rejected.headers['retry-after']).toBe('30');
      expect(await prisma.wardrobeItem.count({ where: { status: 'PROCESSING' } })).toBe(20);
      expect(await uploadFileCount(storage)).toBe(1);
    });

    it('409 WARDROBE_FULL (300), 429 UPLOAD_PROCESSING_LIMIT (20), 429 UPLOAD_FAILURE_LIMIT (20)', async () => {
      // 300: READY satırları doğrudan.
      await prisma.wardrobeItem.createMany({
        data: Array.from({ length: 300 }, () => ({
          ownerId: me.userId,
          clientUploadId: randomUUID(),
          status: 'READY' as const,
          cleanupStatus: 'FAILED' as const,
          readyAt: h.clock.now(),
        })),
      });
      const full = await upload(h.app, me.token, red);
      expect(full.statusCode).toBe(409);
      expect(full.json().error).toMatchObject({ code: 'WARDROBE_FULL', details: { limit: 300 } });

      // Başka kullanıcıda 20 PROCESSING.
      for (let i = 0; i < 20; i++) {
        await insertItem(prisma, other.userId, { status: 'PROCESSING' });
      }
      const busy = await upload(h.app, other.token, red);
      expect(busy.statusCode).toBe(429);
      expect(busy.json().error.code).toBe('UPLOAD_PROCESSING_LIMIT');
      expect(busy.headers['retry-after']).toBe('30');

      // Üçüncü kullanıcı: günde 20 başarısız yükleme.
      const third = await registerAndVerify(h);
      const limiter = deps().limiter;
      for (let i = 0; i < 20; i++) await limiter.hit(RULES.uploadFailedDay, third.userId);
      const failing = await upload(h.app, third.token, red);
      expect(failing.statusCode).toBe(429);
      expect(failing.json().error.code).toBe('UPLOAD_FAILURE_LIMIT');
    });

    it('gövde yavaş gelirken günlük 20 dolarsa 429 UPLOAD_FAILURE_LIMIT (kilit altında): kayıt, iş ve geçici dosya yok', async () => {
      const body = multipart({}, { field: 'photo', data: red });
      const before = await opsCount(prisma, 'rate_limited:upload_failed_day');
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/wardrobe/items',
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
      expect(await opsCount(prisma, 'rate_limited:upload_failed_day')).toBe(before + 1);
      expect(await prisma.wardrobeItem.count({ where: { ownerId: me.userId } })).toBe(0);
      expect(h.jobs.of(JOBS.itemProcess)).toHaveLength(0);
      expect(await uploadFileCount(storage)).toBe(0);
    });

    it('oturumsuz 401', async () => {
      const res = await upload(h.app, 'gecersiz-jeton-gecersiz-jeton-gecersiz-jeto', red);
      expect(res.statusCode).toBe(401);
    });

    it('içerik hatası → FAILED, upload_failed_day +1, medya satırı silinir; aynı anahtarla yeniden 202', async () => {
      const key = randomUUID();
      const res = await upload(h.app, me.token, red, { key });
      const id = res.json().item.id as string;
      await processAll({
        processPhoto: () => Promise.reject(new ContentError('decode')),
      });
      expect(await prisma.wardrobeItem.findUniqueOrThrow({ where: { id } })).toMatchObject({
        status: 'FAILED',
        openAttempts: 0,
      });
      expect(await prisma.mediaFile.count()).toBe(0);
      expect(await prisma.mediaDeletionQueue.count()).toBe(1);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(1);
      const again = await upload(h.app, me.token, red, { key });
      expect(again.statusCode).toBe(202);
      expect(again.json().item.id).not.toBe(id);
    });

    it('sistem hatası: ilk denemede yeniden denenir (sayaç geri), son denemede FAILED + upload_failed_system', async () => {
      const res = await upload(h.app, me.token, red);
      const id = res.json().item.id as string;
      const boom = { processPhoto: () => Promise.reject(new Error('disk')) };
      await expect(processAll(boom, 0)).rejects.toThrow();
      expect(await prisma.wardrobeItem.findUniqueOrThrow({ where: { id } })).toMatchObject({
        status: 'PROCESSING',
        openAttempts: 0,
      });
      h.jobs.enqueue(JOBS.itemProcess, { itemId: id });
      await processAll(boom, 2);
      expect((await prisma.wardrobeItem.findUniqueOrThrow({ where: { id } })).status).toBe(
        'FAILED',
      );
      expect(await opsCount(prisma, 'upload_failed_system')).toBe(1);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
    });

    it('çöken iş (deneme başı ≥ 3) → upload_crash_day; ikinci çöküş freni ve toplu kapatmayı tetikler', async () => {
      const a = await insertItem(prisma, me.userId, { status: 'PROCESSING', openAttempts: 2 });
      const b = await insertItem(prisma, me.userId, { status: 'PROCESSING', openAttempts: 2 });
      const c = await insertItem(prisma, me.userId, { status: 'PROCESSING', openAttempts: 1 });
      const fresh = await insertItem(prisma, me.userId, { status: 'PROCESSING' });
      let calls = 0;
      const counting = {
        processPhoto: () => {
          calls++;
          return Promise.reject(new ContentError('x'));
        },
      };
      h.jobs.enqueue(JOBS.itemProcess, { itemId: a.id });
      await processAll(counting);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(1);
      expect(await opsCount(prisma, 'upload_failed_crash')).toBe(1);
      expect(calls).toBe(0);

      // İkinci çöküş: crash_day 2 → kullanıcının open_attempts ≥ 1 kayıtları kapanır (c), fresh kalır.
      h.jobs.enqueue(JOBS.itemProcess, { itemId: b.id });
      await processAll(counting);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(2);
      const status = async (id: string) =>
        (await prisma.wardrobeItem.findUniqueOrThrow({ where: { id } })).status;
      expect(await status(c.id)).toBe('FAILED');
      expect(await status(fresh.id)).toBe('PROCESSING');
      expect(await opsCount(prisma, 'upload_failed_crash_user')).toBe(1);

      // Fren: open_attempts ≥ 1 olan yeni deneme işlenmeden FAILED (3. sınıf).
      await prisma.wardrobeItem.update({ where: { id: fresh.id }, data: { openAttempts: 1 } });
      h.jobs.enqueue(JOBS.itemProcess, { itemId: fresh.id });
      await processAll(counting);
      expect(await status(fresh.id)).toBe('FAILED');
      expect(calls).toBe(0);
      expect(await opsCount(prisma, 'upload_failed_crash_user')).toBe(2);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(2);
    });

    it('saatlik süpürme: 1 saattir PROCESSING → FAILED (upload_failed_sweep); yeni deneme atlanır', async () => {
      const old = new Date(h.clock.now().getTime() - 2 * HOUR_MS);
      const stale = await insertItem(prisma, me.userId, { status: 'PROCESSING' }, old);
      const active = await insertItem(
        prisma,
        me.userId,
        { status: 'PROCESSING', openAttempts: 1, attemptStartedAt: h.clock.now() },
        old,
      );
      await runCleanupHourly({
        prisma,
        clock: h.clock,
        log: silentLog,
        media: { limiter: deps().limiter, storage, jobs: h.jobs },
      });
      expect(
        (await prisma.wardrobeItem.findUniqueOrThrow({ where: { id: stale.id } })).status,
      ).toBe('FAILED');
      expect(
        (await prisma.wardrobeItem.findUniqueOrThrow({ where: { id: active.id } })).status,
      ).toBe('PROCESSING');
      expect(await opsCount(prisma, 'upload_failed_sweep')).toBe(1);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
    });

    it('K5 K-1 süpürmede bir kaydın hatası öbürlerini durdurmaz: o kayıt PROCESSING kalır, sonraki saatte kapanır', async () => {
      const old = new Date(h.clock.now().getTime() - 2 * HOUR_MS);
      const a = await insertItem(prisma, me.userId, { status: 'PROCESSING' }, old);
      const b = await insertItem(prisma, me.userId, { status: 'PROCESSING' }, old);
      let calls = 0;
      const result = await sweepProcessingItems(
        deps({
          beforeFailCounters: () => {
            calls++;
            return calls === 1 ? Promise.reject(new Error('kilit zaman aşımı')) : Promise.resolve();
          },
        }),
        h.clock.now(),
      );
      expect(result).toEqual({ items: 1, errors: 1 });
      const statuses = await prisma.wardrobeItem.findMany({
        where: { id: { in: [a.id, b.id] } },
        select: { status: true },
      });
      expect(statuses.map((s) => s.status).sort()).toEqual(['FAILED', 'PROCESSING']);
      expect(await opsCount(prisma, 'upload_failed_sweep')).toBe(1);
      // cleanup.hourly hatayı iş sonunda bildirir (pg-boss yeniden dener); sonraki çalışmada kapanır.
      await runCleanupHourly({
        prisma,
        clock: h.clock,
        log: silentLog,
        media: { limiter: deps().limiter, storage, jobs: h.jobs },
      });
      expect(await prisma.wardrobeItem.count({ where: { status: 'PROCESSING' } })).toBe(0);
      expect(await opsCount(prisma, 'upload_failed_sweep')).toBe(2);
    });
  });

  // ---------------- 8.1 worker test listesi (rev. 1.3-1.5) ----------------
  // TAKLİT (sözleşme 8.1 "Testler (rev. 1.3)"): gerçek SIGKILL yok. Kontrolsüz biten deneme, deneme başı
  // artırımından sonra hiçbir şey yazmadan biten iş olarak taklit edilir (işleme kancası
  // `DeadlineExceeded` atar; worker bu yolda −1 yazmaz, tıpkı ölen süreç gibi). pg-boss'un yeniden
  // denemesi işleyicinin `retryCount` ile yeniden çağrılmasıdır.
  describe('8.1 worker: çöken iş, k hesabı, fren, süpürme, yalıtım', () => {
    const crash = () => Promise.reject(new DeadlineExceeded());
    const item = (id: string) => prisma.wardrobeItem.findUniqueOrThrow({ where: { id } });
    const run = (id: string, retryCount: number, extra: Partial<MediaJobDeps> = {}) =>
      handleItemProcess(deps(extra), { data: { itemId: id }, retryCount });
    const sweep = () =>
      runCleanupHourly({
        prisma,
        clock: h.clock,
        log: silentLog,
        media: { limiter: deps().limiter, storage, jobs: h.jobs },
      });
    async function uploaded(image = red): Promise<string> {
      const res = await upload(h.app, me.token, image);
      expect(res.statusCode, res.body).toBe(202);
      h.jobs.clear();
      return res.json().item.id as string;
    }
    const noCounters = async () => {
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(0);
      for (const key of [
        'upload_failed_crash',
        'upload_failed_crash_user',
        'upload_failed_system',
        'upload_failed_sweep',
      ]) {
        expect(await opsCount(prisma, key), key).toBe(0);
      }
    };

    it('(b) tek çökme + başarı → READY, open_attempts = 1, sayaçlar değişmez', async () => {
      const id = await uploaded();
      await expect(run(id, 0, { processPhoto: crash })).rejects.toBeInstanceOf(DeadlineExceeded);
      expect(await item(id)).toMatchObject({ status: 'PROCESSING', openAttempts: 1 });
      await run(id, 1);
      expect(await item(id)).toMatchObject({ status: 'READY', openAttempts: 1 });
      await noCounters();
    });

    it('(a) her denemede çöken dosya en çok 2 kez işlenir: FAILED, upload_failed_day +1, upload_failed_crash +1, medya yok', async () => {
      const id = await uploaded();
      let calls = 0;
      const crashing = {
        processPhoto: () => {
          calls++;
          return crash();
        },
      };
      for (let retry = 0; retry < 3; retry++) {
        await run(id, retry, crashing).catch((err: unknown) => {
          expect(err).toBeInstanceOf(DeadlineExceeded);
        });
      }
      expect(calls).toBe(2);
      expect((await item(id)).status).toBe('FAILED');
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(1);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(1);
      expect(await opsCount(prisma, 'upload_failed_crash')).toBe(1);
      expect(await prisma.mediaFile.count({ where: { wardrobeItemId: id } })).toBe(0);
    });

    it('(c) süpürme: open_attempts 2 → 2. sınıf, 1 ve 0 → yalnız upload_failed_sweep; (j) 7 dk önceki deneme kapanır, 5 dk önceki atlanır', async () => {
      const old = new Date(h.clock.now().getTime() - 2 * HOUR_MS);
      const ago = (min: number) => new Date(h.clock.now().getTime() - min * MINUTE_MS);
      const two = await insertItem(
        prisma,
        me.userId,
        { status: 'PROCESSING', openAttempts: 2, attemptStartedAt: ago(7) },
        old,
      );
      const one = await insertItem(
        prisma,
        me.userId,
        { status: 'PROCESSING', openAttempts: 1, attemptStartedAt: ago(30) },
        old,
      );
      const zero = await insertItem(prisma, me.userId, { status: 'PROCESSING' }, old);
      const active = await insertItem(
        prisma,
        me.userId,
        { status: 'PROCESSING', openAttempts: 2, attemptStartedAt: ago(5) },
        old,
      );
      await sweep();
      for (const r of [two, one, zero]) expect((await item(r.id)).status).toBe('FAILED');
      expect((await item(active.id)).status).toBe('PROCESSING');
      expect(await opsCount(prisma, 'upload_failed_crash')).toBe(1);
      expect(await opsCount(prisma, 'upload_failed_sweep')).toBe(2);
      expect(await opsCount(prisma, 'upload_failed_crash_user')).toBe(0);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(1);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(1);
    });

    it('(d) komşu haksız sayılmaz: birlikte ölen A ve B ikinci denemede tek tek çalışır; B READY sayaçsız, A FAILED + upload_failed_day', async () => {
      const blue = await solidJpeg(200, 300, { r: 30, g: 60, b: 200 });
      const a = await uploaded(red);
      const b = await uploaded(blue);
      const gate = new SharpGate();
      let inFlight = 0;
      let maxInFlight = 0;
      const shared = (killA: boolean) =>
        deps({
          gate,
          processPhoto: async (input: Buffer) => {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            try {
              await sleep(40);
              if (input.equals(red) && killA) throw new DeadlineExceeded();
              return await processItemPhoto(input);
            } finally {
              inFlight--;
            }
          },
        });
      // 1. deneme: ikisi birlikte çalışırken süreç ölür (ikisi de kontrolsüz biter).
      const killBoth = deps({
        gate,
        processPhoto: async () => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          // Sabit bekleme yerine öbür işin gelmesi beklenir (yavaş makinede iş geç başlayabilir).
          for (let i = 0; i < 1000 && maxInFlight < 2; i++) await sleep(5);
          inFlight--;
          throw new DeadlineExceeded();
        },
      });
      await Promise.allSettled([
        handleItemProcess(killBoth, { data: { itemId: a }, retryCount: 0 }),
        handleItemProcess(killBoth, { data: { itemId: b }, retryCount: 0 }),
      ]);
      expect(maxInFlight).toBe(2); // ilk denemede paylaşımlı kilit
      expect(await item(a)).toMatchObject({ openAttempts: 1 });
      expect(await item(b)).toMatchObject({ openAttempts: 1 });

      // 2. deneme: open_attempts ≥ 1 → özel kilit; A yine ölür, B başarılı.
      maxInFlight = 0;
      const second = shared(true);
      await Promise.allSettled([
        handleItemProcess(second, { data: { itemId: a }, retryCount: 1 }),
        handleItemProcess(second, { data: { itemId: b }, retryCount: 1 }),
      ]);
      expect(maxInFlight).toBe(1);
      expect(gate.maxObservedActive).toBe(2);
      expect((await item(b)).status).toBe('READY');
      await noCounters();

      // 3. deneme: A işlenmeden FAILED (çöken iş).
      await handleItemProcess(shared(true), { data: { itemId: a }, retryCount: 2 });
      expect((await item(a)).status).toBe('FAILED');
      expect((await item(b)).status).toBe('READY');
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(1);
      expect(await opsCount(prisma, 'upload_failed_crash')).toBe(1);
    });

    it('(g) toplu kapatma kancayla yarıda kesilir: kalan kayıt deneme başı freniyle aynı sınıfla kapanır; başkasının ve open_attempts 0 kaydı PROCESSING', async () => {
      await deps().limiter.hit(RULES.uploadCrashDay, me.userId); // bugün bir çöken iş daha önce
      const trigger = await insertItem(prisma, me.userId, {
        status: 'PROCESSING',
        openAttempts: 2,
      });
      const p1 = await insertItem(prisma, me.userId, { status: 'PROCESSING', openAttempts: 1 });
      const p2 = await insertItem(prisma, me.userId, { status: 'PROCESSING', openAttempts: 2 });
      const fresh = await insertItem(prisma, me.userId, { status: 'PROCESSING' });
      const foreign = await insertItem(prisma, other.userId, {
        status: 'PROCESSING',
        openAttempts: 1,
      });
      const steps: number[] = [];
      let calls = 0;
      await run(trigger.id, 2, {
        onClosureStep: (index) => {
          steps.push(index);
          return false; // ilk kayıttan sonra kesilir
        },
        processPhoto: () => {
          calls++;
          return crash();
        },
      });
      expect(steps).toEqual([0]);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(2);
      const closedFirst = [p1.id, p2.id].sort()[0]!;
      const remaining = [p1.id, p2.id].sort()[1]!;
      expect((await item(closedFirst)).status).toBe('FAILED');
      expect((await item(remaining)).status).toBe('PROCESSING');

      // Kalan kayıt sonraki deneme başında fren yoluyla, işlenmeden kapanır.
      await run(remaining, 1, {
        processPhoto: () => {
          calls++;
          return crash();
        },
      });
      expect((await item(remaining)).status).toBe('FAILED');
      expect(calls).toBe(0);
      expect((await item(fresh.id)).status).toBe('PROCESSING');
      expect((await item(foreign.id)).status).toBe('PROCESSING');
      // trigger (2. sınıf) + iki kapanış (3. sınıf, k ≥ 2 olan p2 dahil; rev. 1.5 test (l)).
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(3);
      expect(await opsCount(prisma, 'upload_failed_crash')).toBe(1);
      expect(await opsCount(prisma, 'upload_failed_crash_user')).toBe(2);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(2);
    });

    it('(k) ilk deneme çöker, sonraki ikisi sistem hatası: k = 1, upload_failed_system, geçişten sonra open_attempts = 1', async () => {
      const id = await uploaded();
      await expect(run(id, 0, { processPhoto: crash })).rejects.toBeInstanceOf(DeadlineExceeded);
      const disk = { processPhoto: () => Promise.reject(new Error('disk')) };
      await expect(run(id, 1, disk)).rejects.toThrow();
      // Sistem hatası −1'i ayrı ifadede yazdı: yalnız çöken denemenin +1'i kaldı.
      expect(await item(id)).toMatchObject({ status: 'PROCESSING', openAttempts: 1 });
      await run(id, 2, disk);
      expect(await item(id)).toMatchObject({ status: 'FAILED', openAttempts: 1 });
      expect(await opsCount(prisma, 'upload_failed_system')).toBe(1);
      expect(await opsCount(prisma, 'upload_failed_crash')).toBe(0);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(0);
    });

    it('(n) önceki denemesi çökmüş kayıtta içerik hatası: 1. sınıf, geçişten sonra open_attempts = 1', async () => {
      const id = await uploaded();
      await expect(run(id, 0, { processPhoto: crash })).rejects.toBeInstanceOf(DeadlineExceeded);
      await run(id, 1, { processPhoto: () => Promise.reject(new ContentError('decode')) });
      expect(await item(id)).toMatchObject({ status: 'FAILED', openAttempts: 1 });
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(1);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(0);
      expect(await opsCount(prisma, 'upload_failed_crash')).toBe(0);
      expect(await opsCount(prisma, 'upload_failed_crash_user')).toBe(0);
    });

    it('(m) deneme başı freninde artırım 3 döner: sınıf yine crash_user, işleme çağrılmaz, crash sayaçları değişmez', async () => {
      const limiter = deps().limiter;
      await limiter.hit(RULES.uploadCrashDay, me.userId);
      await limiter.hit(RULES.uploadCrashDay, me.userId);
      const r = await insertItem(prisma, me.userId, { status: 'PROCESSING', openAttempts: 2 });
      let calls = 0;
      await run(r.id, 2, {
        processPhoto: () => {
          calls++;
          return crash();
        },
        onClosureStep: () => {
          throw new Error('kapatma başlamamalı');
        },
      });
      expect(calls).toBe(0);
      expect(await item(r.id)).toMatchObject({ status: 'FAILED', openAttempts: 2 });
      expect(await opsCount(prisma, 'upload_failed_crash_user')).toBe(1);
      expect(await opsCount(prisma, 'upload_failed_crash')).toBe(0);
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(2);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(1);
    });

    it('(o) aynı kullanıcının iki kaydı aynı anda 2. sınıfla kapanırken (sayaç yazısında buluşturulur) 40P01 olmaz', async () => {
      const a = await insertItem(prisma, me.userId, { status: 'PROCESSING', openAttempts: 2 });
      const b = await insertItem(prisma, me.userId, { status: 'PROCESSING', openAttempts: 2 });
      let arrived = 0;
      let open!: () => void;
      const barrier = new Promise<void>((resolve) => (open = resolve));
      const meet = async () => {
        // Yalnız iki asıl geçiş buluşur (sonraki toplu kapatma beklemez).
        if (arrived >= 2) return;
        arrived++;
        if (arrived === 2) open();
        await barrier;
      };
      const results = await Promise.allSettled([
        run(a.id, 2, { beforeFailCounters: meet }),
        run(b.id, 2, { beforeFailCounters: meet }),
      ]);
      expect(arrived).toBe(2);
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      expect((await item(a.id)).status).toBe('FAILED');
      expect((await item(b.id)).status).toBe('FAILED');
      expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(2);
      expect(await opsCount(prisma, 'upload_failed_crash')).toBe(2);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(2);
    });

    it('K-2 kilit beklerken son tarih dolarsa deneme başlatılmaz: LockWaitExceeded, sayaç ve open_attempts değişmez', async () => {
      const id = await uploaded();
      const gate = new SharpGate();
      const hold = await gate.acquire(true); // başka bir iş özel kilidi tutuyor
      let calls = 0;
      const pending = handleItemProcess(
        deps({
          gate,
          deadlineMs: 30,
          processPhoto: (input: Buffer) => {
            calls++;
            return processItemPhoto(input);
          },
        }),
        { data: { itemId: id }, retryCount: 0 },
      );
      // Son tarih işin ön okumasından sonra başlar; pay, yavaş makinede ön okumanın süresini de karşılar.
      await sleep(1000);
      hold();
      await expect(pending).rejects.toBeInstanceOf(LockWaitExceeded);
      expect(calls).toBe(0);
      expect(await item(id)).toMatchObject({
        status: 'PROCESSING',
        openAttempts: 0,
        attemptStartedAt: null,
      });
      expect(gate.activeCount).toBe(0);
      await noCounters();
    });
  });

  // ---------------- 8.8 çökmüş kaydın silinmesi (A29) ----------------
  // Süreç ölümü yukarıdaki gibi taklittir; iş sürerken ve öldükten sonra kuyrukta `active` kalır.
  describe('8.8 (d)-(h) çökmüş parçanın silinmesi', () => {
    const crash = () => Promise.reject(new DeadlineExceeded());
    const del = async (id: string) => {
      const res = await request(h.app, 'DELETE', `/api/v1/wardrobe/items/${id}`, me.token);
      expect(res.statusCode, res.body).toBe(204);
    };
    const totals = async () => ({
      crash: await counter(prisma, RULES.uploadCrashDay.name),
      failed: await counter(prisma, RULES.uploadFailedDay.name),
      ops: await opsCount(prisma, 'upload_failed_crash'),
    });
    async function uploaded(): Promise<string> {
      const res = await upload(h.app, me.token, red);
      expect(res.statusCode, res.body).toBe(202);
      return res.json().item.id as string;
    }
    /** pg-boss süresi dolan işi yeniden dener (`active` işareti korunur). */
    const retry = (id: string) =>
      handleItemProcess(deps({ jobs: h.jobs }), { data: { itemId: id }, retryCount: 1 });

    it('(d) çökmeden hemen sonra silinir (iş hâlâ active): yeniden denemede bir kez sayılır', async () => {
      const id = await uploaded();
      await expect(processAll({ processPhoto: crash })).rejects.toBeInstanceOf(DeadlineExceeded);
      await del(id);
      expect(await totals()).toEqual({ crash: 0, failed: 0, ops: 0 });
      await retry(id);
      await retry(id);
      expect(await totals()).toEqual({ crash: 1, failed: 1, ops: 1 });
    });

    it('(e) deneme sürerken silinir, sonra süreç ölür: sayılır; o ana kadar 20 sınırında yer tutar', async () => {
      const id = await uploaded();
      await expect(
        processAll({
          processPhoto: async () => {
            await del(id);
            return crash();
          },
        }),
      ).rejects.toBeInstanceOf(DeadlineExceeded);
      for (let i = 0; i < 19; i++) await insertItem(prisma, me.userId, { status: 'PROCESSING' });
      const full = await upload(h.app, me.token, red);
      expect(full.json().error.code).toBe('UPLOAD_PROCESSING_LIMIT');
      await retry(id);
      expect(await totals()).toEqual({ crash: 1, failed: 1, ops: 1 });
      expect((await upload(h.app, me.token, red)).statusCode).toBe(202);
    });

    it('(f) sorunsuz ya da sistem hatasıyla biten deneme sürerken, hiç denenmemişken, READY ve FAILED iken silme sayılmaz', async () => {
      const ok = await uploaded();
      await processAll({
        processPhoto: async (input: Buffer) => {
          await del(ok);
          return processItemPhoto(input);
        },
      });
      const system = await uploaded();
      await processAll({
        processPhoto: async () => {
          await del(system);
          throw new Error('disk');
        },
      });
      await retry(system);
      const waiting = await uploaded();
      await del(waiting);
      await processAll();
      for (const data of [
        { status: 'READY' as const, openAttempts: 1 },
        { status: 'FAILED' as const, openAttempts: 2 },
      ]) {
        await del((await insertItem(prisma, me.userId, data)).id);
      }
      expect(await totals()).toEqual({ crash: 0, failed: 0, ops: 0 });
    });

    it('(g) iş etkin değilken sayaç 1 ve sayaç 2: silmede sayılır; ikincisi freni tutar, şüpheli kayıtlar kapanır', async () => {
      const one = await insertItem(prisma, me.userId, { status: 'PROCESSING', openAttempts: 1 });
      const two = await insertItem(prisma, me.userId, { status: 'PROCESSING', openAttempts: 2 });
      const suspect = await insertItem(prisma, me.userId, {
        status: 'PROCESSING',
        openAttempts: 1,
      });
      const fresh = await insertItem(prisma, me.userId, { status: 'PROCESSING' });
      await del(one.id);
      expect(await totals()).toEqual({ crash: 1, failed: 1, ops: 1 });
      h.jobs.setActive(JOBS.itemProcess, two.id); // ikinci deneme sürüyor: ilk çökme yine sayılır
      await del(two.id);
      // Toplu kapatma yanıttan sonra arka planda sürer; varsayılan 1 sn yavaş CI'da yetmeyebilir.
      await vi.waitFor(
        async () => {
          const row = await prisma.wardrobeItem.findUniqueOrThrow({ where: { id: suspect.id } });
          expect(row.status).toBe('FAILED');
        },
        { timeout: 10_000 },
      );
      expect(await totals()).toEqual({ crash: 2, failed: 3, ops: 2 });
      expect(
        (await prisma.wardrobeItem.findUniqueOrThrow({ where: { id: fresh.id } })).status,
      ).toBe('PROCESSING');
    });

    it('(h) kilit beklerken silinen (önceki denemesi çökmüş) kayıt sayılır, dosya işlenmez', async () => {
      const id = await uploaded();
      await expect(processAll({ processPhoto: crash })).rejects.toBeInstanceOf(DeadlineExceeded);
      const gate = new SharpGate();
      const hold = await gate.acquire(true);
      let calls = 0;
      const pending = handleItemProcess(
        deps({
          gate,
          jobs: h.jobs,
          processPhoto: () => {
            calls++;
            return crash();
          },
        }),
        { data: { itemId: id }, retryCount: 1 },
      );
      await sleep(200);
      await del(id);
      hold();
      await pending;
      expect(calls).toBe(0);
      expect(await totals()).toEqual({ crash: 1, failed: 1, ops: 1 });
    });

    it('(i) deneme sürerken silinir, deneme içerik hatasıyla biter: sayılmaz, işaret iş bitmeden kalkar; complete kaybolsa da sayılmaz', async () => {
      const id = await uploaded();
      h.jobs.setActive(JOBS.itemProcess, id);
      await handleItemProcess(
        deps({
          jobs: h.jobs,
          processPhoto: async () => {
            await del(id);
            expect(await h.jobs.countUnsettledDeletions(prisma, me.userId)).toBe(1);
            throw new ContentError('decode');
          },
        }),
        { data: { itemId: id }, retryCount: 0 },
      );
      expect(await h.jobs.countUnsettledDeletions(prisma, me.userId)).toBe(0);
      await retry(id);
      expect(await totals()).toEqual({ crash: 0, failed: 0, ops: 0 });
    });
  });

  // ---------------- 9.1 ----------------
  describe('9.1 GET /media/{mediaId}/{size}', () => {
    it('sahibi 200 (WebP, private önbellek, ETag), 304; başkası 404, oturumsuz 401, bozuk boyut 404', async () => {
      const item = await readyItem();
      const url = `/api/v1/media/${item.photo!.mediaId}/large`;
      const ok = await request(h.app, 'GET', url, me.token);
      expect(ok.statusCode).toBe(200);
      expect(ok.headers['content-type']).toBe('image/webp');
      expect(ok.headers['cache-control']).toBe('private, max-age=300');
      expect(ok.headers.etag).toBe(`"${item.photo!.mediaId}-large"`);
      expect(ok.headers['x-content-type-options']).toBe('nosniff');
      expect(ok.rawPayload.subarray(8, 12).toString('ascii')).toBe('WEBP');
      expect(Number(ok.headers['content-length'])).toBe(ok.rawPayload.length);

      const small = await request(h.app, 'GET', url.replace('large', 'small'), me.token);
      expect(small.statusCode).toBe(200);

      const cached = await request(h.app, 'GET', url, me.token, undefined, {
        'if-none-match': `"${item.photo!.mediaId}-large"`,
      });
      expect(cached.statusCode).toBe(304);

      const stranger = await request(h.app, 'GET', url, other.token);
      expect(stranger.statusCode).toBe(404);
      // ETag bilinse de yetki önce: 304 değil 404.
      const strangerCached = await request(h.app, 'GET', url, other.token, undefined, {
        'if-none-match': `"${item.photo!.mediaId}-large"`,
      });
      expect(strangerCached.statusCode).toBe(404);
      expect((await request(h.app, 'GET', url, null)).statusCode).toBe(401);
      const badSize = `/api/v1/media/${item.photo!.mediaId}/medium`;
      expect((await request(h.app, 'GET', badSize, me.token)).statusCode).toBe(404);
      expect((await request(h.app, 'GET', '/api/v1/media/x/large', me.token)).statusCode).toBe(404);
    });

    it('işlenmemiş medya 404; silinen parçanın medyası 404 ve dosya silme kuyruğunda', async () => {
      const res = await upload(h.app, me.token, red);
      const media = await prisma.mediaFile.findFirstOrThrow();
      expect(
        (await request(h.app, 'GET', `/api/v1/media/${media.id}/large`, me.token)).statusCode,
      ).toBe(404);
      await processAll();
      const url = `/api/v1/media/${media.id}/large`;
      expect((await request(h.app, 'GET', url, me.token)).statusCode).toBe(200);
      const del = await request(
        h.app,
        'DELETE',
        `/api/v1/wardrobe/items/${res.json().item.id}`,
        me.token,
      );
      expect(del.statusCode).toBe(204);
      expect((await request(h.app, 'GET', url, me.token)).statusCode).toBe(404);
      expect(
        await prisma.mediaDeletionQueue.count({ where: { storageKey: media.storageKey } }),
      ).toBe(1);
    });
  });

  // ---------------- 8.2-8.9 ----------------
  describe('8.2-8.9 gardırop okuma ve düzenleme', () => {
    it('8.2 duplicate-check: yalnız FAILED olmayan kendi parçalarım', async () => {
      const hashA = 'a'.repeat(64);
      const hashB = 'b'.repeat(64);
      const hashC = 'c'.repeat(64);
      await insertItem(prisma, me.userId, { sourceHash: Buffer.from(hashA, 'hex') });
      await insertItem(prisma, me.userId, {
        status: 'FAILED',
        sourceHash: Buffer.from(hashB, 'hex'),
      });
      await insertItem(prisma, other.userId, { sourceHash: Buffer.from(hashC, 'hex') });
      const res = await request(h.app, 'POST', '/api/v1/wardrobe/items/duplicate-check', me.token, {
        sourceHashes: [hashA, hashB, hashC],
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ existing: [hashA] });
      const bad = await request(h.app, 'POST', '/api/v1/wardrobe/items/duplicate-check', me.token, {
        sourceHashes: ['xyz'],
      });
      expect(bad.statusCode).toBe(400);
    });

    it('8.1 sourceHash metin parçası yazılır, 8.2 bulur; bozuk sourceHash 400, fazla parça 400', async () => {
      const hash = 'd'.repeat(64);
      const res = await upload(h.app, me.token, red, { sourceHash: hash });
      expect(res.statusCode, res.body).toBe(202);
      const dup = await request(h.app, 'POST', '/api/v1/wardrobe/items/duplicate-check', me.token, {
        sourceHashes: [hash],
      });
      expect(dup.json()).toEqual({ existing: [hash] });
      const bad = await upload(h.app, me.token, red, { sourceHash: 'XYZ' });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error.details.fields[0].path).toBe('sourceHash');
      const extra = multipart({ sourceHash: hash, note: 'x' }, { field: 'photo', data: red });
      const tooMany = await h.app.inject({
        method: 'POST',
        url: '/api/v1/wardrobe/items',
        payload: extra.payload,
        headers: {
          authorization: `Bearer ${me.token}`,
          'content-type': extra.contentType,
          'idempotency-key': randomUUID(),
        },
      });
      expect(tooMany.statusCode).toBe(400);
      expect(await prisma.wardrobeItem.count()).toBe(1);
    });

    it('8.3 liste: varsayılan FAILED hariç, süzgeçler, sayfalama, ids, INVALID_CURSOR; başkasınınki yok', async () => {
      const t = (m: number) => new Date(h.clock.now().getTime() - m * 60_000);
      const a = await insertItem(prisma, me.userId, { isDirty: true }, t(3));
      const b = await insertItem(
        prisma,
        me.userId,
        { category: 'TOP', colors: ['RED'], seasons: ['WINTER'], isTagged: true },
        t(2),
      );
      const failed = await insertItem(prisma, me.userId, { status: 'FAILED' }, t(1));
      await insertItem(prisma, other.userId);

      const list = async (query: string) => {
        const res = await request(h.app, 'GET', `/api/v1/wardrobe/items${query}`, me.token);
        expect(res.statusCode, res.body).toBe(200);
        return wardrobeListResponseSchema.parse(res.json());
      };
      expect((await list('')).items.map((i) => i.id)).toEqual([b.id, a.id]);
      expect((await list('?dirty=true')).items.map((i) => i.id)).toEqual([a.id]);
      expect((await list('?tagged=false')).items.map((i) => i.id)).toEqual([a.id]);
      expect((await list('?category=TOP,BOTTOM&color=RED&season=WINTER')).items).toHaveLength(1);
      expect((await list('?status=FAILED')).items.map((i) => i.id)).toEqual([failed.id]);

      const page1 = await list('?limit=1');
      expect(page1.items.map((i) => i.id)).toEqual([b.id]);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await list(`?limit=1&cursor=${page1.nextCursor}`);
      expect(page2.items.map((i) => i.id)).toEqual([a.id]);
      expect(page2.nextCursor).toBeNull();

      const byIds = await list(`?ids=${failed.id},${a.id}&dirty=false`);
      expect(byIds.items.map((i) => i.id).sort()).toEqual([a.id, failed.id].sort());
      expect(byIds.nextCursor).toBeNull();

      const bad = await request(h.app, 'GET', '/api/v1/wardrobe/items?cursor=bozuk', me.token);
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error.code).toBe('INVALID_CURSOR');
      const badQuery = await request(h.app, 'GET', '/api/v1/wardrobe/items?limit=500', me.token);
      expect(badQuery.statusCode).toBe(400);
    });

    it('8.4 başkasının parçası ve bozuk kimlik 404', async () => {
      const mine = await insertItem(prisma, other.userId);
      expect(
        (await request(h.app, 'GET', `/api/v1/wardrobe/items/${mine.id}`, me.token)).statusCode,
      ).toBe(404);
      expect((await request(h.app, 'GET', '/api/v1/wardrobe/items/abc', me.token)).statusCode).toBe(
        404,
      );
    });

    it('8.5 PATCH: etiketler + isTagged; PROCESSING + preferredView 409 (hiçbiri yazılmaz); FAILED ve başkası 404; BOTH 400', async () => {
      const item = await insertItem(prisma, me.userId);
      const url = `/api/v1/wardrobe/items/${item.id}`;
      const res = await request(h.app, 'PATCH', url, me.token, {
        category: 'TOP',
        colors: ['BLACK', 'WHITE'],
        seasons: ['SUMMER'],
        isDirty: true,
        preferredView: 'ORIGINAL',
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(wardrobeItemResponseSchema.parse(res.json()).item).toMatchObject({
        category: 'TOP',
        colors: ['BLACK', 'WHITE'],
        isTagged: true,
        isDirty: true,
        preferredView: 'ORIGINAL',
        activeView: 'ORIGINAL',
      });
      const untag = await request(h.app, 'PATCH', url, me.token, { seasons: [] });
      expect(untag.json().item.isTagged).toBe(false);

      const processing = await insertItem(prisma, me.userId, { status: 'PROCESSING' });
      const p = await request(h.app, 'PATCH', `/api/v1/wardrobe/items/${processing.id}`, me.token, {
        preferredView: 'ORIGINAL',
        isDirty: true,
      });
      expect(p.statusCode).toBe(409);
      expect(p.json().error.code).toBe('ITEM_STILL_PROCESSING');
      expect(
        (await prisma.wardrobeItem.findUniqueOrThrow({ where: { id: processing.id } })).isDirty,
      ).toBe(false);
      // PROCESSING parça etiketlenebilir.
      const tagWhileProcessing = await request(
        h.app,
        'PATCH',
        `/api/v1/wardrobe/items/${processing.id}`,
        me.token,
        { category: 'SHOES' },
      );
      expect(tagWhileProcessing.statusCode).toBe(200);

      const failed = await insertItem(prisma, me.userId, { status: 'FAILED' });
      expect(
        (
          await request(h.app, 'PATCH', `/api/v1/wardrobe/items/${failed.id}`, me.token, {
            isDirty: true,
          })
        ).statusCode,
      ).toBe(404);
      const stranger = await request(h.app, 'PATCH', url, other.token, { isDirty: false });
      expect(stranger.statusCode).toBe(404);
      expect(
        (await prisma.wardrobeItem.findUniqueOrThrow({ where: { id: item.id } })).isDirty,
      ).toBe(true);
      const both = await request(h.app, 'PATCH', url, me.token, { preferredView: 'BOTH' });
      expect(both.statusCode).toBe(400);
      expect((await request(h.app, 'PATCH', url, me.token, {})).statusCode).toBe(400);
    });

    it('8.6 bulk-update: ADD/REMOVE/REPLACE ve isTagged; başkasının kimliği varsa hiçbiri değişmez (404 itemIds)', async () => {
      const a = await insertItem(prisma, me.userId, {
        category: 'TOP',
        colors: ['RED'],
        seasons: ['SUMMER'],
        activities: ['SPORT'],
        isTagged: true,
      });
      const b = await insertItem(prisma, me.userId, { category: 'BOTTOM', colors: ['BLUE'] });
      const res = await request(h.app, 'POST', '/api/v1/wardrobe/items/bulk-update', me.token, {
        itemIds: [a.id, b.id],
        changes: {
          seasons: { mode: 'ADD', values: ['WINTER'] },
          activities: { mode: 'REMOVE', values: ['SPORT'] },
          isDirty: true,
        },
      });
      expect(res.statusCode, res.body).toBe(200);
      const json = bulkUpdateResponseSchema.parse(res.json());
      expect(json.updated).toBe(2);
      const byId = new Map(json.items.map((i) => [i.id, i]));
      expect(byId.get(a.id)).toMatchObject({
        seasons: ['SUMMER', 'WINTER'],
        activities: [],
        isDirty: true,
        isTagged: true,
      });
      expect(byId.get(b.id)).toMatchObject({ seasons: ['WINTER'], isTagged: true });

      const replace = await request(h.app, 'POST', '/api/v1/wardrobe/items/bulk-update', me.token, {
        itemIds: [a.id],
        changes: { seasons: { mode: 'REPLACE', values: [] } },
      });
      expect(replace.json().items[0].isTagged).toBe(false);

      const foreign = await insertItem(prisma, other.userId);
      const failed = await insertItem(prisma, me.userId, { status: 'FAILED' });
      const blocked = await request(h.app, 'POST', '/api/v1/wardrobe/items/bulk-update', me.token, {
        itemIds: [b.id, foreign.id, failed.id],
        changes: { isDirty: false },
      });
      expect(blocked.statusCode).toBe(404);
      expect(blocked.json().error.details.itemIds.sort()).toEqual([foreign.id, failed.id].sort());
      expect((await prisma.wardrobeItem.findUniqueOrThrow({ where: { id: b.id } })).isDirty).toBe(
        true,
      );
    });

    it('8.7 mark-all-clean ve 8.9 stats', async () => {
      await insertItem(prisma, me.userId, { isDirty: true });
      await insertItem(prisma, me.userId, {
        isDirty: true,
        category: 'TOP',
        colors: ['RED'],
        seasons: ['WINTER'],
        isTagged: true,
      });
      await insertItem(prisma, me.userId, { status: 'PROCESSING' });
      await insertItem(prisma, me.userId, { status: 'FAILED' });
      await insertItem(prisma, other.userId, { isDirty: true });

      const stats = await request(h.app, 'GET', '/api/v1/wardrobe/stats', me.token);
      expect(wardrobeStatsResponseSchema.parse(stats.json())).toEqual({
        total: 3,
        limit: 300,
        untagged: 2,
        dirty: 2,
        processing: 1,
        failed: 1,
      });
      const clean = await request(h.app, 'POST', '/api/v1/wardrobe/items/mark-all-clean', me.token);
      expect(clean.statusCode).toBe(200);
      expect(clean.json()).toEqual({ updated: 2 });
      expect(await prisma.wardrobeItem.count({ where: { isDirty: true } })).toBe(1);
      expect((await request(h.app, 'GET', '/api/v1/wardrobe/stats', null)).statusCode).toBe(401);
    });

    it('K5 uçlarının hepsi oturumsuz ve geçersiz jetonla 401 UNAUTHORIZED; hiçbir şey değişmez', async () => {
      const item = await insertItem(prisma, me.userId, { isDirty: true });
      const media = await prisma.mediaFile.create({
        data: {
          ownerId: me.userId,
          kind: 'ITEM_PHOTO',
          wardrobeItemId: item.id,
          storageKey: `items/${randomUUID().replaceAll('-', '')}`,
          processedAt: new Date(),
        },
      });
      const id = item.id;
      const calls: [string, string, unknown?][] = [
        ['POST', '/api/v1/wardrobe/items'],
        ['POST', '/api/v1/wardrobe/items/duplicate-check', { sourceHashes: ['a'.repeat(64)] }],
        ['GET', '/api/v1/wardrobe/items'],
        ['GET', `/api/v1/wardrobe/items/${id}`],
        ['PATCH', `/api/v1/wardrobe/items/${id}`, { isDirty: false }],
        [
          'POST',
          '/api/v1/wardrobe/items/bulk-update',
          { itemIds: [id], changes: { isDirty: false } },
        ],
        ['POST', '/api/v1/wardrobe/items/mark-all-clean'],
        ['DELETE', `/api/v1/wardrobe/items/${id}`],
        ['GET', '/api/v1/wardrobe/stats'],
        ['PUT', `/api/v1/wardrobe/items/${id}/cutout`],
        ['POST', `/api/v1/wardrobe/items/${id}/cleanup-failure`],
        ['GET', `/api/v1/media/${media.id}/large`],
      ];
      for (const token of [null, 'gecersiz-jeton']) {
        for (const [method, url, payload] of calls) {
          const res = await h.app.inject({
            method: method as 'GET',
            url,
            ...(payload === undefined ? {} : { payload: payload as object }),
            headers: {
              ...(token ? { authorization: `Bearer ${token}` } : {}),
              'x-forwarded-for': nextIp(),
              'x-install-id': randomUUID(),
              'idempotency-key': randomUUID(),
            },
          });
          expect(res.statusCode, `${method} ${url}`).toBe(401);
          expect(res.json().error.code).toBe('UNAUTHORIZED');
        }
      }
      expect(await prisma.wardrobeItem.findUnique({ where: { id } })).toMatchObject({
        isDirty: true,
        status: 'READY',
      });
    });

    it('8.8 DELETE: FAILED ve PROCESSING parça 204; başkasının parçası 404 ve duruyor', async () => {
      const failed = await insertItem(prisma, me.userId, { status: 'FAILED' });
      const del = (id: string, token: string) =>
        request(h.app, 'DELETE', `/api/v1/wardrobe/items/${id}`, token);
      expect((await del(failed.id, me.token)).statusCode).toBe(204);
      expect(await prisma.wardrobeItem.count({ where: { id: failed.id } })).toBe(0);

      const foreign = await insertItem(prisma, other.userId, { status: 'FAILED' });
      expect((await del(foreign.id, me.token)).statusCode).toBe(404);
      expect(await prisma.wardrobeItem.count({ where: { id: foreign.id } })).toBe(1);

      // PROCESSING: medya satırı gider, kuyruktaki iş satırı bulamadan biter (sayaç artmaz).
      const res = await upload(h.app, me.token, red);
      const id = res.json().item.id as string;
      expect((await del(id, me.token)).statusCode).toBe(204);
      expect(await prisma.mediaFile.count()).toBe(0);
      await processAll();
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(0);
      expect(await opsCount(prisma, 'upload_failed_system')).toBe(0);
      expect((await del(randomUUID(), me.token)).statusCode).toBe(404);
    });

    it('8.7 ve 8.8 "gövde yok": dolu gövde 400, hiçbir şey değişmez (1.5)', async () => {
      const item = await insertItem(prisma, me.userId, { isDirty: true });
      const markAll = await request(
        h.app,
        'POST',
        '/api/v1/wardrobe/items/mark-all-clean',
        me.token,
        { all: true },
      );
      expect(markAll.statusCode).toBe(400);
      expect(markAll.json().error.code).toBe('VALIDATION_ERROR');
      const del = await request(h.app, 'DELETE', `/api/v1/wardrobe/items/${item.id}`, me.token, {
        force: true,
      });
      expect(del.statusCode).toBe(400);
      expect(del.json().error.code).toBe('VALIDATION_ERROR');
      const row = await prisma.wardrobeItem.findUnique({ where: { id: item.id } });
      expect(row?.isDirty).toBe(true);
      // Gövdesiz: çalışır.
      const ok = await request(h.app, 'POST', '/api/v1/wardrobe/items/mark-all-clean', me.token);
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({ updated: 1 });
    });

    it('8.8 (a) işlenemeyen parça silinir: media_usage ve upload_failed_day değişmez, stats failed 1 azalır, aynı anahtarla yeni id', async () => {
      const key = randomUUID();
      const res = await upload(h.app, me.token, red, { key });
      const id = res.json().item.id as string;
      await processAll({ processPhoto: () => Promise.reject(new ContentError('decode')) });
      const usage = () =>
        prisma.mediaUsage.findUnique({ where: { id: 1 } }).then((u) => u?.totalBytes ?? 0n);
      const stats = async () =>
        wardrobeStatsResponseSchema.parse(
          (await request(h.app, 'GET', '/api/v1/wardrobe/stats', me.token)).json(),
        );
      const usageBefore = await usage();
      expect(await stats()).toMatchObject({ total: 0, failed: 1 });

      const del = await request(h.app, 'DELETE', `/api/v1/wardrobe/items/${id}`, me.token);
      expect(del.statusCode).toBe(204);
      expect(await prisma.wardrobeItem.count({ where: { id } })).toBe(0);
      expect(await usage()).toBe(usageBefore);
      expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(1);
      expect(await stats()).toMatchObject({ total: 0, failed: 0 });

      const again = await upload(h.app, me.token, red, { key });
      expect(again.statusCode).toBe(202);
      expect(again.json().item.id).not.toBe(id);
    });
  });
});
