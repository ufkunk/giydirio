// K5 gardırop testlerinin ortak yardımcıları: multipart gövde, test görselleri, işleri elle çalıştırma,
// sayaç okuma ve doğrudan parça ekleme.
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import sharp from 'sharp';
import type { Prisma, PrismaClient } from '../src/db.ts';
import type { ItemJob, MemoryJobQueue, ShareJob } from '../src/jobs/enqueue.ts';
import {
  handleItemCutout,
  handleItemProcess,
  handleShareProcess,
  type MediaJobDeps,
} from '../src/jobs/media-jobs.ts';
import { JOBS } from '../src/jobs/queues.ts';
import { SharpGate } from '../src/jobs/sharp-gate.ts';
import type { Clock } from '../src/lib/clock.ts';
import type { MediaStorage } from '../src/media/storage.ts';
import { RateLimiter } from '../src/rate-limit/limiter.ts';
import { PgRateLimitStore } from '../src/rate-limit/store.ts';
import { nextIp } from './auth-helpers.ts';
import { TEST_CONFIG } from './helpers.ts';

export const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

export interface FilePart {
  field: string;
  filename?: string;
  contentType?: string;
  data: Buffer;
}

/** Elle kurulan multipart gövde (metin parçaları önce, dosya sonra). */
export function multipart(
  fields: Record<string, string>,
  file: FilePart | null,
): { payload: Buffer; contentType: string } {
  const boundary = `----kombin${randomUUID().replace(/-/g, '')}`;
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  if (file) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${
          file.filename ?? 'foto.jpg'
        }"\r\nContent-Type: ${file.contentType ?? 'application/octet-stream'}\r\n\r\n`,
      ),
      file.data,
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/** Düz renkli JPEG (varsayılan kırmızı, 200 × 300). */
export function solidJpeg(
  width = 200,
  height = 300,
  color = { r: 210, g: 20, b: 30 },
): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: color } })
    .jpeg()
    .toBuffer();
}

/** Saydam zeminde ortada dolu dikdörtgen (kaplama ~%25) PNG kesik görüntü. */
export function cutoutPng(width = 200, height = 300, alpha = true): Promise<Buffer> {
  const channels = alpha ? 4 : 3;
  const data = Buffer.alloc(width * height * channels, 0);
  for (let y = Math.floor(height / 4); y < Math.floor((3 * height) / 4); y++) {
    for (let x = Math.floor(width / 4); x < Math.floor((3 * width) / 4); x++) {
      const i = (y * width + x) * channels;
      data[i] = 20;
      data[i + 1] = 40;
      data[i + 2] = 200;
      if (alpha) data[i + 3] = 255;
    }
  }
  return sharp(data, { raw: { width, height, channels } }).png().toBuffer();
}

// ---------- Parçalı aktarım (Content-Length yok) ----------

/** Kapanmayan tek dosya parçasının başı (multipart sınırı ve başlıkları). */
export function filePartHead(field: string): { head: Buffer; contentType: string } {
  const boundary = `----kombin${randomUUID().replace(/-/g, '')}`;
  return {
    head: Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="x.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    ),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/**
 * Akış gövdesi: `head`, ardından toplam `total` bayta kadar 64 KB dolgu. inject akışı istendikçe
 * çeker; `produced()` sunucunun çektiği bayt (okuma kesildiyse `total`'a ulaşmaz).
 */
export function chunkedPayload(
  head: Buffer,
  total: number,
): { stream: Readable; produced: () => number } {
  let produced = 0;
  const chunk = Buffer.alloc(64 * 1024, 5);
  function* generate() {
    produced += head.length;
    yield head;
    while (produced < total) {
      produced += chunk.length;
      yield chunk;
    }
  }
  return { stream: Readable.from(generate(), { objectMode: false }), produced: () => produced };
}

/** Medya klasöründeki geçici yükleme dosyalarının sayısı. */
export async function uploadFileCount(storage: MediaStorage): Promise<number> {
  return (await readdir(path.join(storage.root, 'uploads'))).length;
}

// ---------- Animasyonlu kesik görüntüler (8.10 (p)) ----------

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** APNG: `cutoutPng`'nin IHDR'ından hemen sonra `acTL` parçası (2 kare bildirir). */
export async function apngCutout(width = 200, height = 300): Promise<Buffer> {
  const png = await cutoutPng(width, height);
  const actl = Buffer.alloc(8);
  actl.writeUInt32BE(2, 0); // kare sayısı
  actl.writeUInt32BE(0, 4); // sonsuz döngü
  // 8 bayt imza + IHDR (4 uzunluk + 4 tür + 13 veri + 4 CRC) = 33.
  return Buffer.concat([png.subarray(0, 33), pngChunk('acTL', actl), png.subarray(33)]);
}

function riffChunk(fourcc: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(fourcc, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
}

function uint24(value: number): Buffer {
  const b = Buffer.alloc(3);
  b.writeUIntLE(value, 0, 3);
  return b;
}

/**
 * Saydam animasyonlu WebP. `flag`: geçerli dosya (VP8X animasyon + alfa bayrağı, `ANIM`, iki `ANMF`
 * kare). `anim`: bayrak kapalı ama `ANIM` parçası var. `anmf`: bayrak ve `ANIM` yok, `ANMF` var.
 * Son ikisi yalnız başlık okuyucuyu sınar (her animasyon izi yakalanmalı).
 */
export async function animatedWebpCutout(
  width = 200,
  height = 300,
  mode: 'flag' | 'anim' | 'anmf' = 'flag',
): Promise<Buffer> {
  const still = await sharp(await cutoutPng(width, height))
    .webp({ lossless: true })
    .toBuffer();
  // Kare verisi: VP8X dışındaki görüntü parçaları (kayıpsız: tek VP8L; kayıplı: ALPH + VP8).
  const frameChunks: Buffer[] = [];
  let offset = 12;
  while (offset + 8 <= still.length) {
    const fourcc = still.toString('latin1', offset, offset + 4);
    const size = still.readUInt32LE(offset + 4);
    const end = offset + 8 + size + (size % 2);
    if (fourcc === 'VP8L' || fourcc === 'VP8 ' || fourcc === 'ALPH') {
      frameChunks.push(still.subarray(offset, end));
    }
    offset = end;
  }
  const frame = Buffer.concat([
    uint24(0), // X / 2
    uint24(0), // Y / 2
    uint24(width - 1),
    uint24(height - 1),
    uint24(100), // süre (ms)
    Buffer.from([0]), // karıştırma/atma bayrakları
    ...frameChunks,
  ]);
  const vp8x = Buffer.concat([
    Buffer.from([mode === 'flag' ? 0x12 : 0x10, 0, 0, 0]), // 0x10 alfa, 0x02 animasyon
    uint24(width - 1),
    uint24(height - 1),
  ]);
  const chunks = [riffChunk('VP8X', vp8x)];
  if (mode !== 'anmf') chunks.push(riffChunk('ANIM', Buffer.from([0, 0, 0, 0, 0, 0])));
  chunks.push(riffChunk('ANMF', frame));
  if (mode === 'flag') chunks.push(riffChunk('ANMF', frame));
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), ...chunks]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'latin1');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

export interface UploadOptions {
  key?: string;
  install?: string;
  sourceHash?: string;
  contentType?: string;
}

export function upload(
  app: FastifyInstance,
  token: string,
  image: Buffer,
  options: UploadOptions = {},
): Promise<LightMyRequestResponse> {
  const body = multipart(options.sourceHash ? { sourceHash: options.sourceHash } : {}, {
    field: 'photo',
    data: image,
  });
  return app.inject({
    method: 'POST',
    url: '/api/v1/wardrobe/items',
    payload: body.payload,
    headers: {
      authorization: `Bearer ${token}`,
      'x-forwarded-for': nextIp(),
      'content-type': options.contentType ?? body.contentType,
      'idempotency-key': options.key ?? randomUUID(),
      ...(options.install ? { 'x-install-id': options.install } : {}),
    },
  });
}

export function putCutout(
  app: FastifyInstance,
  token: string,
  itemId: string,
  image: Buffer,
  install: string | null,
): Promise<LightMyRequestResponse> {
  const body = multipart({}, { field: 'cutout', filename: 'kesik.png', data: image });
  return app.inject({
    method: 'PUT',
    url: `/api/v1/wardrobe/items/${itemId}/cutout`,
    payload: body.payload,
    headers: {
      authorization: `Bearer ${token}`,
      'x-forwarded-for': nextIp(),
      'content-type': body.contentType,
      ...(install ? { 'x-install-id': install } : {}),
    },
  });
}

export function cleanupFailure(
  app: FastifyInstance,
  token: string,
  itemId: string,
  install: string | null,
  payload?: string,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url: `/api/v1/wardrobe/items/${itemId}/cleanup-failure`,
    ...(payload === undefined ? {} : { payload }),
    headers: {
      authorization: `Bearer ${token}`,
      'x-forwarded-for': nextIp(),
      ...(payload === undefined ? {} : { 'content-type': 'text/plain' }),
      ...(install ? { 'x-install-id': install } : {}),
    },
  });
}

export function request(
  app: FastifyInstance,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  token: string | null,
  payload?: unknown,
  headers: Record<string, string> = {},
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'x-forwarded-for': nextIp(),
      ...headers,
    },
  });
}

export function mediaDeps(
  prisma: PrismaClient,
  clock: Clock,
  storage: MediaStorage,
  extra: Partial<MediaJobDeps> = {},
): MediaJobDeps {
  return {
    prisma,
    clock,
    limiter: new RateLimiter(new PgRateLimitStore(prisma), TEST_CONFIG.ipHmacKey, clock),
    storage,
    gate: new SharpGate(),
    log: silentLog,
    ...extra,
  };
}

/** Kuyruktaki `item.process` / `item.cutout` / `share.process` işlerini çalıştırır ve kuyruktan çıkarır. */
export async function runQueued(
  jobs: MemoryJobQueue,
  deps: MediaJobDeps,
  name: typeof JOBS.itemProcess | typeof JOBS.itemCutout | typeof JOBS.shareProcess,
  retryCount = 0,
): Promise<number> {
  const pending = jobs.jobs.filter((j) => j.name === name);
  for (let i = jobs.jobs.length - 1; i >= 0; i--) {
    if (jobs.jobs[i]!.name === name) jobs.jobs.splice(i, 1);
  }
  for (const job of pending) {
    if (name === JOBS.shareProcess) {
      await handleShareProcess(deps, { data: job.data as ShareJob, retryCount });
    } else {
      const handler = name === JOBS.itemProcess ? handleItemProcess : handleItemCutout;
      await handler(deps, { data: job.data as ItemJob, retryCount });
    }
  }
  return pending.length;
}

export async function opsCount(prisma: PrismaClient, key: string): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint | null }[]>`
    SELECT sum(count)::bigint AS n FROM ops_daily_counters WHERE counter_key = ${key}`;
  return Number(rows[0]?.n ?? 0);
}

export async function counter(prisma: PrismaClient, rule: string): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint | null }[]>`
    SELECT sum(count)::bigint AS n FROM rate_limit_counters WHERE rule = ${rule}`;
  return Number(rows[0]?.n ?? 0);
}

/** Doğrudan parça satırı (medyasız). `READY` varsayılanı şema CHECK'lerine uyar. */
export function insertItem(
  prisma: PrismaClient,
  ownerId: string,
  data: Partial<Prisma.WardrobeItemUncheckedCreateInput> = {},
  now = new Date('2026-12-14T10:00:00.000Z'),
) {
  const status = data.status ?? 'READY';
  return prisma.wardrobeItem.create({
    data: {
      ownerId,
      clientUploadId: randomUUID(),
      status,
      ...(status === 'READY' ? { cleanupStatus: 'FAILED', readyAt: now } : {}),
      createdAt: now,
      updatedAt: now,
      ...data,
    },
  });
}
