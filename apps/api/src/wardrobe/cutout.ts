// 8.10 `PUT /wardrobe/items/{itemId}/cutout` ve 8.11 `POST .../cleanup-failure` (rev. 1.8).
// Model telefonda çalışır; sunucu kesik görüntüyü yalnız denetler, kabul eder ve `item.cutout`'a
// verir. Kurulum kimliği yalnız aynı hesabın iki telefonunu ayırır; asıl yetki oturum + sahipliktir.
import { readFile } from 'node:fs/promises';
import { HEADERS, IMAGE_LIMITS, META_LIMITS, UUID_V4_PATTERN } from '@kombin/contract';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.ts';
import { dbErrorSummary, type PrismaClient, type Tx } from '../db.ts';
import { ApiError, rateLimitedError, validationError } from '../errors.ts';
import { isMultipart, readMultipart } from '../http/multipart.ts';
import { JOBS } from '../jobs/queues.ts';
import { withTx } from '../lib/tx.ts';
import { aspectMatches, parseCutoutHeader } from '../media/formats.ts';
import { RULES } from '../rate-limit/rules.ts';
import {
  CLEANUP_TIMEOUT_MS,
  CUTOUT_BODY_MAX,
  PROCESSING_MAX,
  SWEEP_ATTEMPT_AGE_MS,
} from './constants.ts';
import { installHash, requiredHeaderUuid } from './headers.ts';
import { processingLoad } from './items.ts';
import { failCleanupTx, type CleanupFailCause, type TransitionDeps } from './transitions.ts';
import {
  consumeUploadFile,
  declaredLength,
  rejectProcessingLimit,
  releaseUpload,
  sendItem,
} from './upload.ts';

/** Kesik görüntünün en kısa kenarı (8.10 "Boyut"). */
export const CUTOUT_MIN_SIDE = 32;

interface CleanupRow {
  status: 'PROCESSING' | 'READY' | 'FAILED';
  cleanup_status: 'PENDING' | 'DONE' | 'FAILED' | null;
  uploader_install_hash: Uint8Array | null;
  ready_at: Date | null;
  has_cutout: boolean;
}

async function readCleanupRow(
  db: PrismaClient | Tx,
  userId: string,
  itemId: string,
  lock: boolean,
): Promise<CleanupRow | null> {
  const rows = lock
    ? await db.$queryRaw<CleanupRow[]>`
        SELECT wi.status::text AS status, wi.cleanup_status::text AS cleanup_status,
               wi.uploader_install_hash, wi.ready_at,
               EXISTS (SELECT 1 FROM media_files m WHERE m.cutout_item_id = wi.id) AS has_cutout
          FROM wardrobe_items wi
         WHERE wi.id = ${itemId}::uuid AND wi.owner_id = ${userId}::uuid
         FOR UPDATE OF wi`
    : await db.$queryRaw<CleanupRow[]>`
        SELECT wi.status::text AS status, wi.cleanup_status::text AS cleanup_status,
               wi.uploader_install_hash, wi.ready_at,
               EXISTS (SELECT 1 FROM media_files m WHERE m.cutout_item_id = wi.id) AS has_cutout
          FROM wardrobe_items wi
         WHERE wi.id = ${itemId}::uuid AND wi.owner_id = ${userId}::uuid`;
  return rows[0] ?? null;
}

function sameHash(stored: Uint8Array | null, hash: Uint8Array): boolean {
  return stored !== null && Buffer.from(stored).equals(Buffer.from(hash));
}

function timedOut(row: CleanupRow, now: Date): boolean {
  return row.ready_at !== null && row.ready_at.getTime() < now.getTime() - CLEANUP_TIMEOUT_MS;
}

type Branch =
  | 'notFound'
  | 'processing'
  | 'closed'
  /** 8.10: zaten `DONE` veya kabul edilmiş → `200`. 8.11: son durumda veya işleniyor → `200`. */
  | 'ok'
  | 'timeout'
  | 'open';

/** 8.10 adım 3 dalları (sıra önemli). */
function uploadBranch(row: CleanupRow | null, hash: Uint8Array, now: Date): Branch {
  if (!row) return 'notFound';
  if (row.status === 'PROCESSING') return 'processing';
  if (row.status === 'FAILED') return 'closed';
  if (row.cleanup_status === 'DONE' || row.has_cutout) return 'ok';
  if (row.cleanup_status === 'FAILED') return 'closed';
  if (!sameHash(row.uploader_install_hash, hash)) return 'closed';
  if (timedOut(row, now)) return 'timeout';
  return 'open';
}

/** 8.11 adım 3 dalları (rev. 1.8.1 sırası). */
function failureBranch(row: CleanupRow | null, hash: Uint8Array, now: Date): Branch {
  if (!row) return 'notFound';
  if (row.status === 'PROCESSING') return 'processing';
  if (row.status === 'FAILED') return 'closed';
  if (row.cleanup_status === 'DONE' || row.cleanup_status === 'FAILED') return 'ok';
  if (row.has_cutout) return 'ok';
  if (!sameHash(row.uploader_install_hash, hash)) return 'closed';
  if (timedOut(row, now)) return 'timeout';
  return 'open';
}

function branchError(branch: 'notFound' | 'processing' | 'closed'): ApiError {
  if (branch === 'notFound') return new ApiError('NOT_FOUND');
  if (branch === 'processing') return new ApiError('ITEM_STILL_PROCESSING');
  return new ApiError('CLEANUP_CLOSED');
}

function transitionDeps(ctx: AppContext): TransitionDeps {
  return { prisma: ctx.prisma, clock: ctx.clock, limiter: ctx.limiter };
}

/** Zaman aşımı geçişi (şema 3.3): son 6 dakikada başlamış etkin deneme varsa geçiş yapılmaz. */
function timeoutOptions(now: Date) {
  return { noAttemptSince: new Date(now.getTime() - SWEEP_ATTEMPT_AGE_MS) };
}

function itemIdParam(request: FastifyRequest): string {
  const { itemId } = request.params as { itemId: string };
  // Desen yalnız küçük harf kabul eder (1.6); büyük harfli kimlik `404`.
  if (!UUID_V4_PATTERN.test(itemId)) throw new ApiError('NOT_FOUND');
  return itemId;
}

/**
 * Kabulden önce reddedilen kesik görüntü (413, 422, kota): ayrı kısa transaction'da parça kilidi ve
 * 3. adımın dalları yeniden; hâlâ açıksa temizleme `FAILED`. Dal değiştiyse ona göre hata ya da
 * `200` (kesik görüntü arada kabul edilmiş).
 */
async function rejectCleanup(
  ctx: AppContext,
  userId: string,
  itemId: string,
  hash: Uint8Array,
  cause: CleanupFailCause,
  error: ApiError,
): Promise<200> {
  const deps = transitionDeps(ctx);
  const branch = await withTx(ctx.prisma, async (tx) => {
    const now = ctx.clock.now();
    const b = uploadBranch(await readCleanupRow(tx, userId, itemId, true), hash, now);
    if (b === 'open') await failCleanupTx(deps, tx, itemId, cause);
    if (b === 'timeout') await failCleanupTx(deps, tx, itemId, 'timeout', timeoutOptions(now));
    return b;
  });
  if (branch === 'open') throw error;
  if (branch === 'timeout') throw new ApiError('CLEANUP_CLOSED');
  if (branch === 'ok') return 200;
  throw branchError(branch);
}

type AcceptOutcome = Branch | 'accepted' | 'quota' | 'processingLimit';

export async function handleCutoutUpload(
  ctx: AppContext,
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
): Promise<FastifyReply> {
  const itemId = itemIdParam(request);
  const status = await receiveCutout(ctx, request, userId, itemId);
  if (status === null) return reply.hijack();
  return sendItem(ctx, reply, userId, itemId, status);
}

/**
 * Yanıt dışındaki her şey; gövde yarıda kesildiyse `null`. Yanıt, geçici dosya silinip bayt iade
 * edildikten sonra yazılır (gerekçe: upload.ts `receiveUpload`).
 */
async function receiveCutout(
  ctx: AppContext,
  request: FastifyRequest,
  userId: string,
  itemId: string,
): Promise<200 | 202 | null> {
  // 2. Kurulum kimliği (yol kimliği çağıranda doğrulandı).
  const install = requiredHeaderUuid(request, HEADERS.installId, 'X-Install-Id');
  const hash = installHash(ctx.config.ipHmacKey, install);
  const deps = transitionDeps(ctx);

  // 3. Kilitsiz ön okuma.
  const now0 = ctx.clock.now();
  const pre = uploadBranch(await readCleanupRow(ctx.prisma, userId, itemId, false), hash, now0);
  if (pre === 'ok') return 200;
  if (pre === 'timeout') {
    // Dallar kilit altında yeniden (arada kabul edilmiş kesik görüntü → 200).
    return rejectCleanup(ctx, userId, itemId, hash, 'timeout', new ApiError('CLEANUP_CLOSED'));
  }
  if (pre !== 'open') throw branchError(pre);

  // 4. Sınırlar (UPLOAD_FAILURE_LIMIT bu uçta denetlenmez).
  await consumeUploadFile(ctx, userId);
  if ((await processingLoad(ctx, ctx.prisma, userId)) >= PROCESSING_MAX) {
    await rejectProcessingLimit(ctx);
  }
  const length = declaredLength(request);
  if (length !== null && length > CUTOUT_BODY_MAX) {
    return rejectCleanup(ctx, userId, itemId, hash, 'rejected', new ApiError('PAYLOAD_TOO_LARGE'));
  }
  const reservation = await ctx.limiter.reserveAmount(
    RULES.uploadBytesHour,
    userId,
    length ?? CUTOUT_BODY_MAX,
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
    // 5. Kota / boş alan: telefon beklemez, temizleme FAILED (503 dönmez).
    if (!(await ctx.capacity.current()).uploadsOpen) {
      return await rejectCleanup(
        ctx,
        userId,
        itemId,
        hash,
        'quota',
        new ApiError('CLEANUP_CLOSED'),
      );
    }
    // 6. Gövde.
    if (!isMultipart(request.headers['content-type'])) throw new ApiError('UNSUPPORTED_MEDIA_TYPE');
    const read = await readMultipart(request.raw, {
      fileField: 'cutout',
      textFields: [],
      maxFileBytes: META_LIMITS.cutoutBytes,
      maxTextBytes: 0,
      maxBodyBytes: length ?? CUTOUT_BODY_MAX,
      destination: uploadPath,
      timeouts: ctx.bodyTimeouts,
    });
    bytesRead = read.bytesRead;
    const outcome = read.outcome;
    if (outcome.kind === 'aborted') {
      // Yarıda kesilen gövde: hiçbir transaction yok, durum değişmez; yanıt yazılmaz.
      request.raw.destroy();
      return null;
    }
    if (outcome.kind === 'systemError') {
      // K5 K-2: disk/izin hatası; durum değişmez (kural çiğnemesi değil), geçici dosya silinir.
      request.log.error({ code: outcome.code }, 'Kesik görüntü geçici dosyası yazılamadı');
      throw new ApiError('INTERNAL_ERROR');
    }
    if (outcome.kind === 'tooLarge') {
      return await rejectCleanup(
        ctx,
        userId,
        itemId,
        hash,
        'rejected',
        new ApiError('PAYLOAD_TOO_LARGE'),
      );
    }
    if (outcome.kind === 'invalid') {
      throw validationError([{ path: outcome.path, issue: 'not_allowed' }]);
    }
    if (!outcome.file) throw validationError([{ path: 'cutout', issue: 'required' }]);

    // 7. Tam alınmış dosyada biçim (çözümleme yok).
    const header = parseCutoutHeader(await readFile(uploadPath));
    const photo = await ctx.prisma.mediaFile.findFirst({
      where: { wardrobeItemId: itemId, ownerId: userId },
      select: { width: true, height: true },
    });
    const valid =
      header !== null &&
      header.hasAlpha &&
      !header.animated &&
      Math.max(header.width, header.height) <= META_LIMITS.cutoutMaxSide &&
      Math.min(header.width, header.height) >= CUTOUT_MIN_SIDE &&
      photo?.width != null &&
      photo.height != null &&
      aspectMatches(
        { width: photo.width, height: photo.height },
        header,
        IMAGE_LIMITS.cutoutAspectTolerance,
      );
    if (!valid) {
      return await rejectCleanup(
        ctx,
        userId,
        itemId,
        hash,
        'rejected',
        new ApiError('CUTOUT_INVALID'),
      );
    }

    // 8. Transaction: users → parça → dallar yeniden → 20 → kota → en son medya.
    let result: AcceptOutcome;
    let mediaInserted = false;
    try {
      result = await withTx(ctx.prisma, async (tx): Promise<AcceptOutcome> => {
        mediaInserted = false; // withTx yeniden denerse
        await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
        const now = ctx.clock.now();
        const b = uploadBranch(await readCleanupRow(tx, userId, itemId, true), hash, now);
        if (b === 'timeout') {
          await failCleanupTx(deps, tx, itemId, 'timeout', timeoutOptions(now));
          return 'timeout';
        }
        if (b !== 'open') return b;
        if ((await processingLoad(ctx, tx, userId)) >= PROCESSING_MAX) return 'processingLimit';
        if (!(await ctx.capacity.current()).uploadsOpen) {
          await failCleanupTx(deps, tx, itemId, 'quota');
          return 'quota';
        }
        await tx.mediaFile.create({
          data: {
            ownerId: userId,
            kind: 'ITEM_CUTOUT',
            cutoutItemId: itemId,
            storageKey: ctx.media.newStorageKey('cutouts'),
            uploadKey,
            createdAt: now,
          },
        });
        mediaInserted = true;
        // İş aynı transaction'da (8.10 adım 8); gönderim hatası transaction'ı geri alır (uç `500`).
        await ctx.jobs.enqueueInTx(
          tx,
          JOBS.itemCutout,
          { itemId },
          { singletonKey: `cutout:${itemId}` },
        );
        return 'accepted';
      });
    } catch (err) {
      // Eşzamanlı ikinci gönderim `media_files_cutout_item_id_key`'e takıldı → 200. Yalnız medya
      // ekleme adımının çakışması; iş gönderiminin hatası `500` olarak kalır.
      if (mediaInserted || dbErrorSummary(err)?.sqlstate !== '23505') throw err;
      result = 'ok';
    }
    switch (result) {
      case 'accepted':
        keepFile = true;
        return 202;
      case 'ok':
        return 200;
      case 'processingLimit':
        return await rejectProcessingLimit(ctx);
      case 'quota':
      case 'timeout':
        throw new ApiError('CLEANUP_CLOSED');
      case 'open':
        throw new ApiError('INTERNAL_ERROR');
      default:
        throw branchError(result);
    }
  } finally {
    await releaseUpload(ctx, request, keepFile ? null : uploadPath, () =>
      reservation.settle(bytesRead),
    );
  }
}

export async function handleCleanupFailure(
  ctx: AppContext,
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
): Promise<FastifyReply> {
  const itemId = itemIdParam(request);
  const install = requiredHeaderUuid(request, HEADERS.installId, 'X-Install-Id');
  const length = declaredLength(request);
  if ((length !== null && length > 0) || request.headers['transfer-encoding'] !== undefined) {
    throw validationError([{ path: 'body', issue: 'not_allowed' }]);
  }
  const hash = installHash(ctx.config.ipHmacKey, install);
  const deps = transitionDeps(ctx);

  const pre = failureBranch(
    await readCleanupRow(ctx.prisma, userId, itemId, false),
    hash,
    ctx.clock.now(),
  );
  if (pre === 'ok') return sendItem(ctx, reply, userId, itemId, 200);
  if (pre !== 'open' && pre !== 'timeout') throw branchError(pre);

  // Parça kilidi (users kilidi yok), dallar kilit altında yeniden.
  const branch = await withTx(ctx.prisma, async (tx) => {
    const now = ctx.clock.now();
    const b = failureBranch(await readCleanupRow(tx, userId, itemId, true), hash, now);
    if (b === 'open') await failCleanupTx(deps, tx, itemId, 'device');
    if (b === 'timeout') await failCleanupTx(deps, tx, itemId, 'timeout', timeoutOptions(now));
    return b;
  });
  if (branch === 'notFound' || branch === 'processing' || branch === 'closed') {
    throw branchError(branch);
  }
  return sendItem(ctx, reply, userId, itemId, 200);
}
