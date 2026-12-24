// 9.1 `GET /api/v1/media/{mediaId}/{size}`: yetkili medya sunumu. Yetki her istekte veritabanından
// okunur (önbelleksiz). Yetkisiz, yok, işlenmemiş, geçersiz boyut: hepsi aynı `404` (var olduğu belli
// edilmez; `403` dönmez). Oturumsuz istek kancada `401` alır. `If-None-Match` yetkiden SONRA.
// K5: gardırop fotoğrafı ve kesik görüntü (yalnız sahibi). K7: paylaşım fotoğrafı ve kopyalar.
// K8: moderatörün açtığı kaydın kapsamındaki paylaşım medyası.
import { open, type FileHandle } from 'node:fs/promises';
import { mediaPathSchema, type MediaSize } from '@kombin/contract';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.ts';
import { ApiError } from '../errors.ts';
import { moderatorCanSeeShareSql } from '../moderation/visibility.ts';
import { canSeeShareSql } from '../social/access.ts';

/** 9.1 `Cache-Control`: telefon diskte tutar, ara önbellekler tutmaz. */
export const MEDIA_CACHE_CONTROL = 'private, max-age=300';

export function mediaEtag(mediaId: string, size: MediaSize): string {
  return `"${mediaId}-${size}"`;
}

function etagMatches(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false;
  return header
    .split(',')
    .map((part) => part.trim().replace(/^W\//, ''))
    .some((tag) => tag === etag || tag === '*');
}

interface MediaRow {
  storage_key: string;
}

export async function mediaRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get(
    '/media/:mediaId/:size',
    { config: { auth: 'session', mediaReadLimit: true } },
    async (request, reply) => {
      const userId = request.auth?.userId;
      if (!userId) throw new ApiError('UNAUTHORIZED');
      const params = mediaPathSchema.safeParse(request.params);
      if (!params.success) throw new ApiError('NOT_FOUND');
      const { mediaId, size } = params.data;

      // Gardırop fotoğrafı: sahibi + işlenmiş. Kesik görüntü: sahibi + işlenmiş + temizleme DONE.
      // Paylaşım fotoğrafı ve parça kopyası (K7, şema 4.2): paylaşımı görmeye yetkili olan (4.1;
      // sahibi veya koşulları sağlayan arkadaş). Kopyada yalnız `small` vardır. K8 moderatör dalı
      // (şema 4.4): paylaşımı kapsayan açık ve bana görünen kaydı kendim açtıysam (`VIEW_CASE`).
      const role = request.auth?.role ?? 'USER';
      const rows = await ctx.prisma.$queryRaw<MediaRow[]>`
        SELECT m.storage_key
          FROM media_files m
          LEFT JOIN wardrobe_items ci ON ci.id = m.cutout_item_id
          LEFT JOIN share_item_copies c ON c.id = m.share_item_copy_id
          LEFT JOIN shares s ON s.id = COALESCE(m.share_id, c.share_id)
         WHERE m.id = ${mediaId}::uuid
           AND m.processed_at IS NOT NULL
           AND (
             (m.owner_id = ${userId}::uuid
              AND (m.kind = 'ITEM_PHOTO'
                   OR (m.kind = 'ITEM_CUTOUT' AND ci.cleanup_status = 'DONE')))
             OR (m.kind IN ('SHARE_PHOTO', 'SHARE_ITEM_COPY') AND s.id IS NOT NULL
                 AND (m.kind = 'SHARE_PHOTO' OR ${size} = 'small')
                 AND (${canSeeShareSql(userId, 's')} OR ${moderatorCanSeeShareSql(userId, role, 's')})))`;
      const row = rows[0];
      if (!row) throw new ApiError('NOT_FOUND');

      // Önce dosya açılır, boyut AÇIK dosyadan okunur (Kugisaki K5 K-5): `stat` ile açma arasında
      // silme kuyruğu dosyayı silerse yanıt yarım kalmaz; açık tanıtıcı içeriği sonuna kadar verir.
      const etag = mediaEtag(mediaId, size);
      const conditional = etagMatches(request.headers['if-none-match'], etag);
      let handle: FileHandle;
      let length: number;
      try {
        handle = await open(ctx.media.variantPath(row.storage_key, size), 'r');
      } catch {
        // Satır var ama dosya yok (silme kuyruğu ile yarış): dışarıya yine 404.
        throw new ApiError('NOT_FOUND');
      }
      try {
        length = (await handle.stat()).size;
      } catch (err) {
        await handle.close().catch(() => {});
        throw err;
      }

      void reply.header('cache-control', MEDIA_CACHE_CONTROL).header('etag', etag);
      if (conditional) {
        await handle.close();
        return reply.code(304).send();
      }
      return reply
        .code(200)
        .header('content-type', 'image/webp')
        .header('content-length', String(length))
        .send(handle.createReadStream());
    },
  );
}
