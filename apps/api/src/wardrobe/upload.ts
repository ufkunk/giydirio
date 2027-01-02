// 8.1 `POST /api/v1/wardrobe/items` (tek fotoğraf yükleme). İşleme sırası sözleşmedeki gibidir:
// gövde okunmadan önce idempotent tekrar, sınırlar, kapasite ve 300 kotası; sonra gövde, tür ve
// piksel denetimi; en son `users` kilidi altında transaction. Saatlik bayt ayırmasının okunmayan kısmı
// her yolda iade edilir (`finally`).
import {
  HEADERS,
  IMAGE_LIMITS,
  META_LIMITS,
  RATE_LIMITS,
  sourceHashSchema,
} from '@kombin/contract';
import type { FastifyReply, FastifyRequest } from 'fastify';
import sharp, { type Metadata } from 'sharp';
import type { AppContext } from '../context.ts';
import { dbErrorSummary, type Tx } from '../db.ts';
import { ApiError, errorLogFields, rateLimitedError, validationError } from '../errors.ts';
import { isMultipart, readMultipart } from '../http/multipart.ts';
import { JOBS } from '../jobs/queues.ts';
import { withTx } from '../lib/tx.ts';
import { sniffImageType } from '../media/formats.ts';
import { fsErrorCode } from '../media/storage.ts';
import { RULES, UPLOAD_PROCESSING_REJECTION } from '../rate-limit/rules.ts';
import {
  MULTIPART_TEXT_MAX,
  PROCESSING_MAX,
  PROCESSING_RETRY_AFTER_SEC,
  UPLOAD_BODY_MAX,
} from './constants.ts';
import { headerUuid, idempotencyKey, installHash } from './headers.ts';
import {
  activeItemCount,
  findOwnItem,
  processingLoad,
  toWardrobeItem,
  type ItemRow,
} from './items.ts';

export function processingLimitError(): ApiError {
  return rateLimitedError(PROCESSING_RETRY_AFTER_SEC, 'UPLOAD_PROCESSING_LIMIT');
}

export function wardrobeFullError(): ApiError {
  return new ApiError('WARDROBE_FULL', { limit: META_LIMITS.wardrobeItems });
}

export function uploadsPausedError(): ApiError {
  const seconds = RATE_LIMITS.capacityRetryAfterSeconds;
  return new ApiError(
    'UPLOADS_PAUSED',
    { retryAfterSeconds: seconds },
    { 'retry-after': String(seconds) },
  );
}

/** `Content-Length` (yoksa `null`; bozuksa `400`). */
export function declaredLength(request: FastifyRequest): number | null {
  const raw = request.headers['content-length'];
  if (raw === undefined) return null;
  if (!/^\d+$/.test(String(raw))) throw validationError([]);
  return Number(raw);
}

/** Ortak dosya sayacı (8.1, 8.10): dakikada 120. */
export async function consumeUploadFile(ctx: AppContext, userId: string): Promise<void> {
  const files = await ctx.limiter.hit(RULES.uploadFilesMin, userId);
  if (!files.allowed) {
    await ctx.limiter.recordRejection(RULES.uploadFilesMin.name);
    throw rateLimitedError(files.retryAfterSeconds);
  }
}

/** İşlenmekte olan 20 sınırı (kilitsiz ön sayım veya kilit altında). */
export async function rejectProcessingLimit(ctx: AppContext): Promise<never> {
  await ctx.limiter.recordRejection(UPLOAD_PROCESSING_REJECTION);
  throw processingLimitError();
}

/** Günlük 20 başarısız yükleme sınırı (gövdeden önce veya kilit altında). */
export async function rejectFailureLimit(
  ctx: AppContext,
  retryAfterSeconds: number,
): Promise<never> {
  await ctx.limiter.recordRejection(RULES.uploadFailedDay.name);
  throw rateLimitedError(retryAfterSeconds, 'UPLOAD_FAILURE_LIMIT');
}

export type UploadLimitHit =
  { kind: 'processing' } | { kind: 'failures'; retryAfterSeconds: number };

/**
 * Kabul transaction'ında, `users` kilidi altında iki sınır birlikte (8.1 adım 9, 12.3 adım 6). Gövde
 * 180 sn sürebildiği için gövdeden önceki denetim yetmez. Sıra önemlidir: önce işlenmekte olanlar,
 * sonra günlük sayaç okunur. Arada başarısız olan kayıt böylece iki kez sayılabilir ama atlanamaz;
 * günde en çok 19 + 20 = 39 başarısız kayıt sınırı buna dayanır. Sayaç yalnız okunur, kilitlenmez.
 */
export async function uploadLimitHit(
  ctx: Pick<AppContext, 'limiter' | 'jobs'>,
  tx: Tx,
  userId: string,
): Promise<UploadLimitHit | null> {
  const processing = await processingLoad(ctx, tx, userId);
  const failures = await ctx.limiter.peek(RULES.uploadFailedDay, userId, tx);
  if (!failures.allowed) {
    return { kind: 'failures', retryAfterSeconds: failures.retryAfterSeconds };
  }
  return processing >= PROCESSING_MAX ? { kind: 'processing' } : null;
}

type TxOutcome =
  | { kind: 'created'; itemId: string }
  | { kind: 'existing'; itemId: string }
  | { kind: 'full' }
  | UploadLimitHit;

export async function handleUpload(
  ctx: AppContext,
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
): Promise<FastifyReply> {
  const result = await receiveUpload(ctx, request, userId);
  if (result === null) return reply.hijack();
  return sendItem(ctx, reply, userId, result.itemId, result.status);
}

/**
 * Yanıt dışındaki her şey; gövde yarıda kesildiyse `null`. `reply` bilerek verilmez: gönderilmiş
 * `reply`'yi `await` etmek yanıtın bitmesini bekler, `finally` (geçici dosyanın silinmesi, bayt
 * iadesi) yanıttan sonraya kalırdı. Sözleşme 8.1: geçici dosya yanıt dönmeden silinir.
 */
async function receiveUpload(
  ctx: AppContext,
  request: FastifyRequest,
  userId: string,
): Promise<{ itemId: string; status: 200 | 202 } | null> {
  // 2. Anahtar; kurulum kimliği isteğe bağlı (yoksa veya bozuksa yok sayılır).
  const key = idempotencyKey(request);
  const install = headerUuid(request, HEADERS.installId);
  const uploaderHash = install ? installHash(ctx.config.ipHmacKey, install) : null;

  // 3. Aynı anahtarla PROCESSING/READY kayıt: 200, gövde okunmaz, sınırlara sayılmaz.
  const existing = await ctx.prisma.wardrobeItem.findUnique({
    where: { ownerId_clientUploadId: { ownerId: userId, clientUploadId: key } },
    select: { id: true, status: true },
  });
  if (existing && existing.status !== 'FAILED') {
    return { itemId: existing.id, status: 200 };
  }

  // 4. Sınırlar.
  await consumeUploadFile(ctx, userId);
  const failures = await ctx.limiter.peek(RULES.uploadFailedDay, userId);
  if (!failures.allowed) await rejectFailureLimit(ctx, failures.retryAfterSeconds);
  if ((await processingLoad(ctx, ctx.prisma, userId)) >= PROCESSING_MAX) {
    await rejectProcessingLimit(ctx);
  }
  const length = declaredLength(request);
  if (length !== null && length > UPLOAD_BODY_MAX) throw new ApiError('PAYLOAD_TOO_LARGE');
  const reservation = await ctx.limiter.reserveAmount(
    RULES.uploadBytesHour,
    userId,
    length ?? UPLOAD_BODY_MAX,
  );
  if (!reservation.allowed) {
    await ctx.limiter.recordRejection(RULES.uploadBytesHour.name);
    throw rateLimitedError(reservation.retryAfterSeconds);
  }

  let bytesRead = 0;
  const uploadKey = ctx.media.newUploadKey();
  const uploadPath = ctx.media.uploadPath(uploadKey);
  let keepFile = false;
  try {
    // 5. Kapasite (medya kotası / boş alan koruması).
    if (!(await ctx.capacity.current()).uploadsOpen) throw uploadsPausedError();
    // 6. 300 kotası ön sayımı.
    if ((await activeItemCount(ctx.prisma, userId)) >= META_LIMITS.wardrobeItems) {
      throw wardrobeFullError();
    }
    // 7. Gövde.
    if (!isMultipart(request.headers['content-type'])) throw new ApiError('UNSUPPORTED_MEDIA_TYPE');
    const read = await readMultipart(request.raw, {
      fileField: 'photo',
      textFields: ['sourceHash'],
      maxFileBytes: META_LIMITS.uploadBytes,
      maxTextBytes: MULTIPART_TEXT_MAX,
      maxBodyBytes: length ?? UPLOAD_BODY_MAX,
      destination: uploadPath,
      timeouts: ctx.bodyTimeouts,
    });
    bytesRead = read.bytesRead;
    const outcome = read.outcome;
    if (outcome.kind === 'aborted') {
      // Bağlantı gitti: yanıt yazılmaz.
      request.raw.destroy();
      return null;
    }
    if (outcome.kind === 'systemError') {
      // K5 K-2: disk/izin hatası istemcinin suçu değil; geçici dosya aşağıda silinir, bayt iade edilir.
      request.log.error({ code: outcome.code }, 'Yükleme geçici dosyası yazılamadı');
      throw new ApiError('INTERNAL_ERROR');
    }
    if (outcome.kind === 'tooLarge') throw new ApiError('PAYLOAD_TOO_LARGE');
    if (outcome.kind === 'invalid') {
      throw validationError([{ path: outcome.path, issue: 'not_allowed' }]);
    }
    if (!outcome.file) throw validationError([{ path: 'photo', issue: 'required' }]);
    let sourceHash: Uint8Array<ArrayBuffer> | null = null;
    if (outcome.fields.sourceHash !== undefined) {
      const parsed = sourceHashSchema.safeParse(outcome.fields.sourceHash);
      if (!parsed.success) throw validationError([{ path: 'sourceHash', issue: 'invalid' }]);
      sourceHash = new Uint8Array(Buffer.from(parsed.data, 'hex'));
    }

    // 8. Tür (sihirli baytlar) ve piksel sınırı (başlıktan, çözümlemeden).
    if (sniffImageType(outcome.file.head) === null) throw new ApiError('UNSUPPORTED_IMAGE_TYPE');
    let meta: Metadata;
    try {
      meta = await sharp(uploadPath, { limitInputPixels: false }).metadata();
    } catch {
      throw new ApiError('UNSUPPORTED_IMAGE_TYPE');
    }
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    if (width <= 0 || height <= 0) throw new ApiError('UNSUPPORTED_IMAGE_TYPE');
    if (Math.max(width, height) > IMAGE_LIMITS.maxSide || width * height > IMAGE_LIMITS.maxPixels) {
      throw new ApiError('IMAGE_TOO_LARGE');
    }

    // 9. Transaction: users kilidi → anahtarla yeniden okuma → 300 → 20 işlenen ve günlük 20
    // başarısız → FAILED silme ve ekleme.
    const now = ctx.clock.now();
    let result: TxOutcome;
    try {
      result = await withTx(ctx.prisma, async (tx): Promise<TxOutcome> => {
        await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
        const again = await tx.wardrobeItem.findUnique({
          where: { ownerId_clientUploadId: { ownerId: userId, clientUploadId: key } },
          select: { id: true, status: true },
        });
        if (again && again.status !== 'FAILED') return { kind: 'existing', itemId: again.id };
        if ((await activeItemCount(tx, userId)) >= META_LIMITS.wardrobeItems) {
          return { kind: 'full' };
        }
        const limited = await uploadLimitHit(ctx, tx, userId);
        if (limited) return limited;
        if (again) await tx.wardrobeItem.delete({ where: { id: again.id } });
        const item = await tx.wardrobeItem.create({
          data: {
            ownerId: userId,
            clientUploadId: key,
            sourceHash,
            uploaderInstallHash: uploaderHash,
            createdAt: now,
            updatedAt: now,
          },
          select: { id: true },
        });
        // Medya yazısı en son (trigger media_usage).
        await tx.mediaFile.create({
          data: {
            ownerId: userId,
            kind: 'ITEM_PHOTO',
            wardrobeItemId: item.id,
            storageKey: ctx.media.newStorageKey('items'),
            uploadKey,
            createdAt: now,
          },
        });
        // İş aynı transaction'da (8.1 adım 9): kayıt ve iş birlikte commit edilir; gönderim hatası
        // transaction'ı geri alır (geçici dosya `finally`'de silinir, uç `500`).
        await ctx.jobs.enqueueInTx(tx, JOBS.itemProcess, { itemId: item.id });
        return { kind: 'created', itemId: item.id };
      });
    } catch (err) {
      // Kilit altında beklenmez; yine de anahtar çakışması → kazananın kaydı (1.10).
      if (dbErrorSummary(err)?.sqlstate !== '23505') throw err;
      const winner = await ctx.prisma.wardrobeItem.findUnique({
        where: { ownerId_clientUploadId: { ownerId: userId, clientUploadId: key } },
        select: { id: true, status: true },
      });
      if (!winner || winner.status === 'FAILED') throw err;
      result = { kind: 'existing', itemId: winner.id };
    }
    switch (result.kind) {
      case 'existing':
        return { itemId: result.itemId, status: 200 };
      case 'full':
        throw wardrobeFullError();
      case 'processing':
        return await rejectProcessingLimit(ctx);
      case 'failures':
        return await rejectFailureLimit(ctx, result.retryAfterSeconds);
      case 'created':
        keepFile = true;
        return { itemId: result.itemId, status: 202 };
    }
    throw new ApiError('INTERNAL_ERROR');
  } finally {
    await releaseUpload(ctx, request, keepFile ? null : uploadPath, () =>
      reservation.settle(bytesRead),
    );
  }
}

/**
 * Yanıttan önceki temizlik (8.1, 8.10, 12.3): kabul edilmeyen geçici dosyayı siler, okunmayan baytı
 * iade eder. Hatası belli olmuş yanıtı değiştirmez, yalnız loglanır: silinemeyen dosyayı saatlik
 * süpürme siler, iade edilemeyen bayt saat sonuna kadar sayılı kalır. Dosya hatasının mesajı yolu
 * içerdiği için yalnız kodu yazılır.
 */
export async function releaseUpload(
  ctx: Pick<AppContext, 'media'>,
  request: FastifyRequest,
  discardPath: string | null,
  settle: () => Promise<void>,
): Promise<void> {
  if (discardPath !== null) {
    try {
      await ctx.media.remove(discardPath);
    } catch (err) {
      request.log.error({ code: fsErrorCode(err) }, 'Geçici yükleme dosyası silinemedi');
    }
  }
  try {
    await settle();
  } catch (err) {
    request.log.error({ err: errorLogFields(err) }, 'Yükleme baytı iade edilemedi');
  }
}

/** Sahibin parçasını `{ item }` olarak yazar (yoksa `404`). */
export async function sendItem(
  ctx: AppContext,
  reply: FastifyReply,
  userId: string,
  itemId: string,
  status: 200 | 202,
): Promise<FastifyReply> {
  const row: ItemRow | null = await findOwnItem(ctx.prisma, userId, itemId);
  if (!row) throw new ApiError('NOT_FOUND');
  return reply.code(status).send({ item: toWardrobeItem(row) });
}
