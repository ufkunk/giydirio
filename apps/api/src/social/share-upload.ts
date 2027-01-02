// 12.3 `POST /api/v1/shares` (paylaşım oluşturma). Sıra sözleşmedeki gibidir: idempotent tekrar
// sınırlardan önce; sınırlar, bayt ayırması ve kapasite gövdeden önce; metin parçaları (yetki ve iş
// kuralları) dosya denetiminden önce; en son `users` kilidi altında transaction. Gövde tek seferde
// okunduğu için `413` (akış kesildi) metin parçası denetimlerinden önce gelebilir (rev. 1.11 notu).
import {
  createShareFieldsSchema,
  IMAGE_LIMITS,
  META_LIMITS,
  type CreateShareFields,
  type ShareResponse,
} from '@kombin/contract';
import type { FastifyReply, FastifyRequest } from 'fastify';
import sharp, { type Metadata } from 'sharp';
import type { AppContext } from '../context.ts';
import { dbErrorSummary, Prisma, type Tx } from '../db.ts';
import { ApiError, rateLimitedError, validationError, validationFields } from '../errors.ts';
import { isMultipart, readMultipart } from '../http/multipart.ts';
import { JOBS } from '../jobs/queues.ts';
import { DAY_MS } from '../lib/clock.ts';
import { withTx } from '../lib/tx.ts';
import { sniffImageType } from '../media/formats.ts';
import { RULES } from '../rate-limit/rules.ts';
import { MULTIPART_TEXT_MAX, PROCESSING_MAX, UPLOAD_BODY_MAX } from '../wardrobe/constants.ts';
import { idempotencyKey } from '../wardrobe/headers.ts';
import { processingLoad } from '../wardrobe/items.ts';
import {
  consumeUploadFile,
  declaredLength,
  rejectFailureLimit,
  rejectProcessingLimit,
  releaseUpload,
  uploadLimitHit,
  uploadsPausedError,
  type UploadLimitHit,
} from '../wardrobe/upload.ts';
import { loadShare } from './shares.ts';

/** Paylaşım yalnız "Bunu giydim"den sonraki 24 saatte tamamlanabilir (12.3 adım 4). */
export const SHARE_WINDOW_MS = DAY_MS;

type TxOutcome =
  | { kind: 'created'; shareId: string }
  | { kind: 'existing'; shareId: string }
  | { kind: 'alreadyShared' }
  | { kind: 'gone' }
  | UploadLimitHit;

interface WearLogRow {
  id: string;
  created_at: Date;
  active_share: boolean;
}

async function findActiveByKey(
  db: AppContext['prisma'] | Tx,
  userId: string,
  key: string,
): Promise<string | null> {
  const [row] = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM shares
     WHERE author_id = ${userId}::uuid AND client_request_id = ${key}::uuid AND status <> 'FAILED'`;
  return row?.id ?? null;
}

async function sendShare(
  ctx: AppContext,
  reply: FastifyReply,
  userId: string,
  shareId: string,
  status: 200 | 202,
): Promise<FastifyReply> {
  const share = await loadShare(
    ctx.prisma,
    userId,
    shareId,
    Prisma.sql`s.author_id = ${userId}::uuid`,
  );
  if (!share) throw new ApiError('NOT_FOUND');
  return reply.code(status).send({ share } satisfies ShareResponse);
}

/**
 * 12.3 adım 4 (metin parçaları): kayıt benim ve duruyor (`404`), etkin paylaşım yok (`409
 * ALREADY_SHARED`; `FAILED` yok sayılır), 24 saat içinde (`409 SHARE_WINDOW_CLOSED`), açıklama
 * yasaklı değil (`422 BANNED_CONTENT`), `itemIds` süzme (rev. 1.6.7). Kalan kimlikler sırayla döner.
 */
async function checkFields(
  ctx: AppContext,
  userId: string,
  fields: CreateShareFields,
): Promise<string[]> {
  const [log] = await ctx.prisma.$queryRaw<WearLogRow[]>`
    SELECT wl.id, wl.created_at,
           EXISTS (SELECT 1 FROM shares s WHERE s.wear_log_id = wl.id AND s.status <> 'FAILED') AS active_share
      FROM wear_logs wl
     WHERE wl.id = ${fields.wearLogId}::uuid AND wl.user_id = ${userId}::uuid`;
  if (!log) throw new ApiError('NOT_FOUND');
  if (log.active_share) throw new ApiError('ALREADY_SHARED');
  if (ctx.clock.now().getTime() - log.created_at.getTime() > SHARE_WINDOW_MS) {
    throw new ApiError('SHARE_WINDOW_CLOSED');
  }
  if (fields.caption && (await ctx.bannedWords.isBanned(fields.caption))) {
    throw new ApiError('BANNED_CONTENT', { field: 'caption' });
  }
  if (fields.itemIds.length === 0) return [];
  // (i) kaydın parçası → kalır; (ii) var ama bu kaydın değil → 422; (iii) hiç yok → sessizce çıkar.
  const rows = await ctx.prisma.$queryRaw<{ id: string; in_log: boolean }[]>`
    SELECT wi.id, (wli.wear_log_id IS NOT NULL) AS in_log
      FROM wardrobe_items wi
      LEFT JOIN wear_log_items wli ON wli.wardrobe_item_id = wi.id AND wli.wear_log_id = ${log.id}::uuid
     WHERE wi.id = ANY(${fields.itemIds}::uuid[])`;
  if (rows.some((r) => !r.in_log)) throw new ApiError('INVALID_SHARE_ITEMS');
  const present = new Set(rows.map((r) => r.id));
  return fields.itemIds.filter((id) => present.has(id));
}

/** Dosya (12.3 adım 5; 8.1 ile aynı): sihirli baytlar ve başlıktan piksel sınırı. */
async function checkFile(uploadPath: string, head: Buffer): Promise<void> {
  if (sniffImageType(head) === null) throw new ApiError('UNSUPPORTED_IMAGE_TYPE');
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
}

export async function handleShareUpload(
  ctx: AppContext,
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
): Promise<FastifyReply> {
  const result = await receiveShare(ctx, request, userId);
  if (result === null) return reply.hijack();
  return sendShare(ctx, reply, userId, result.shareId, result.status);
}

/**
 * Yanıt dışındaki her şey; gövde yarıda kesildiyse `null`. Yanıt, geçici dosya silinip bayt iade
 * edildikten sonra yazılır (gerekçe: wardrobe/upload.ts `receiveUpload`).
 */
async function receiveShare(
  ctx: AppContext,
  request: FastifyRequest,
  userId: string,
): Promise<{ shareId: string; status: 200 | 202 } | null> {
  // 2. Anahtar; aynı anahtarla PROCESSING/READY → 200, gövde okunmaz, sınırlara sayılmaz.
  const key = idempotencyKey(request);
  const existing = await findActiveByKey(ctx.prisma, userId, key);
  if (existing) return { shareId: existing, status: 200 };

  // 3. Sınırlar (parça yüklemeyle ortak sayaçlar) ve saatte 30 yeni paylaşım.
  await consumeUploadFile(ctx, userId);
  await ctx.limiter.consume(RULES.shareCreateHour, userId);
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
    if (!(await ctx.capacity.current()).uploadsOpen) throw uploadsPausedError();
    if (!isMultipart(request.headers['content-type'])) throw new ApiError('UNSUPPORTED_MEDIA_TYPE');
    const read = await readMultipart(request.raw, {
      fileField: 'photo',
      textFields: ['wearLogId', 'caption', 'itemIds'],
      maxFileBytes: META_LIMITS.uploadBytes,
      maxTextBytes: MULTIPART_TEXT_MAX,
      maxBodyBytes: length ?? UPLOAD_BODY_MAX,
      destination: uploadPath,
      timeouts: ctx.bodyTimeouts,
    });
    bytesRead = read.bytesRead;
    const outcome = read.outcome;
    if (outcome.kind === 'aborted') {
      request.raw.destroy();
      return null;
    }
    if (outcome.kind === 'systemError') {
      request.log.error({ code: outcome.code }, 'Paylaşım geçici dosyası yazılamadı');
      throw new ApiError('INTERNAL_ERROR');
    }
    if (outcome.kind === 'tooLarge') throw new ApiError('PAYLOAD_TOO_LARGE');
    if (outcome.kind === 'invalid') {
      throw validationError([{ path: outcome.path, issue: 'not_allowed' }]);
    }

    // 4. Metin parçaları.
    const parsed = createShareFieldsSchema.safeParse(outcome.fields);
    if (!parsed.success) throw validationError(validationFields(parsed.error, outcome.fields));
    if (!outcome.file) throw validationError([{ path: 'photo', issue: 'required' }]);
    const fields = parsed.data;
    const itemIds = await checkFields(ctx, userId, fields);

    // 5. Dosya.
    await checkFile(uploadPath, outcome.file.head);

    // 6. Transaction.
    const now = ctx.clock.now();
    let result: TxOutcome;
    try {
      result = await withTx(ctx.prisma, async (tx): Promise<TxOutcome> => {
        await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
        const again = await findActiveByKey(tx, userId, key);
        if (again) return { kind: 'existing', shareId: again };
        const [active] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM shares WHERE wear_log_id = ${fields.wearLogId}::uuid AND status <> 'FAILED'`;
        if (active) return { kind: 'alreadyShared' };
        const limited = await uploadLimitHit(ctx, tx, userId);
        if (limited) return limited;
        // Kilit sırası `shares` → `wardrobe_items` → `wear_logs` (8.8 ile aynı yön). `FAILED` satırlar
        // burada yalnız kilitlenir, son denetimden sonra silinir: reddedilen istekte kalırlar (1.10).
        const failed = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM shares
           WHERE author_id = ${userId}::uuid AND status = 'FAILED'
             AND (client_request_id = ${key}::uuid OR wear_log_id = ${fields.wearLogId}::uuid)
           ORDER BY id FOR UPDATE`;
        // Bu arada silinen parça çıkarılır.
        const locked =
          itemIds.length === 0
            ? []
            : await tx.$queryRaw<{ id: string; slot: string }[]>`
                SELECT wi.id, l.slot::text AS slot FROM wardrobe_items wi
                  JOIN wear_log_items l ON l.wardrobe_item_id = wi.id
                                       AND l.wear_log_id = ${fields.wearLogId}::uuid
                 WHERE wi.id = ANY(${itemIds}::uuid[])
                 ORDER BY wi.id
                 FOR KEY SHARE OF wi`;
        const [log] = await tx.$queryRaw<
          {
            activity: string;
            temp_max_c: string | null;
            precipitation: boolean | null;
            manual_season: string | null;
          }[]
        >`
          SELECT activity::text AS activity, temp_max_c::text AS temp_max_c, precipitation,
                 manual_season::text AS manual_season
            FROM wear_logs WHERE id = ${fields.wearLogId}::uuid AND user_id = ${userId}::uuid
           FOR KEY SHARE`;
        if (!log) return { kind: 'gone' };
        await tx.$executeRaw`DELETE FROM shares WHERE id = ANY(${failed.map((f) => f.id)}::uuid[])`;
        const [share] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO shares (author_id, client_request_id, wear_log_id, caption, activity, temp_max_c,
                              precipitation, manual_season, status, visibility, created_at, updated_at)
          VALUES (${userId}::uuid, ${key}::uuid, ${fields.wearLogId}::uuid, ${fields.caption ?? ''},
                  ${log.activity}::"Activity", ${log.temp_max_c}::numeric, ${log.precipitation},
                  ${log.manual_season}::"Season", 'PROCESSING', 'NORMAL', ${now}, ${now})
          RETURNING id`;
        const slotOf = new Map(locked.map((r) => [r.id, r.slot]));
        const shown = itemIds.filter((id) => slotOf.has(id));
        for (const [position, itemId] of shown.entries()) {
          await tx.$executeRaw`
            INSERT INTO share_item_copies (share_id, wardrobe_item_id, category, position, created_at)
            VALUES (${share!.id}::uuid, ${itemId}::uuid, ${slotOf.get(itemId)}::"ItemCategory",
                    ${position}, ${now})`;
        }
        // Medya en son (trigger media_usage); iş aynı transaction'da.
        await tx.$executeRaw`
          INSERT INTO media_files (owner_id, kind, share_id, storage_key, upload_key, created_at)
          VALUES (${userId}::uuid, 'SHARE_PHOTO', ${share!.id}::uuid,
                  ${ctx.media.newStorageKey('shares')}, ${uploadKey}, ${now})`;
        await ctx.jobs.enqueueInTx(tx, JOBS.shareProcess, { shareId: share!.id });
        return { kind: 'created', shareId: share!.id };
      });
    } catch (err) {
      // Kilit altında beklenmez; yine de benzersizlik: aynı anahtar → kazanan; etkin paylaşım → 409.
      if (dbErrorSummary(err)?.sqlstate !== '23505') throw err;
      const winner = await findActiveByKey(ctx.prisma, userId, key);
      result = winner ? { kind: 'existing', shareId: winner } : { kind: 'alreadyShared' };
    }
    switch (result.kind) {
      case 'existing':
        return { shareId: result.shareId, status: 200 };
      case 'alreadyShared':
        throw new ApiError('ALREADY_SHARED');
      case 'processing':
        return await rejectProcessingLimit(ctx);
      case 'failures':
        return await rejectFailureLimit(ctx, result.retryAfterSeconds);
      case 'gone':
        throw new ApiError('NOT_FOUND');
      case 'created':
        keepFile = true;
        return { shareId: result.shareId, status: 202 };
    }
    throw new ApiError('INTERNAL_ERROR');
  } finally {
    await releaseUpload(ctx, request, keepFile ? null : uploadPath, () =>
      reservation.settle(bytesRead),
    );
  }
}
