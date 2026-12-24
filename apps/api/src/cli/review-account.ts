// `create-review-account` (sözleşme 19.1, mimari 8.3; requirements KOMBIN-NFR-05 "Deneme hesabının
// içeriği", karar 49): mağaza incelemesi için deneme hesabı. Oluşturulanlar:
//   - doğrulanmış, yasal metinleri kabul etmiş hesap (şifre rastgele, yalnız bir kez komut çıktısında;
//     veritabanında yalnız argon2id özeti);
//   - 8 örnek gardırop parçası (işlenmiş fotoğraf + kesik görüntü, etiketli; review-sample.ts);
//   - 2 örnek arkadaş (gerçek kişi değil, giriş yapılamaz: şifreleri rastgele ve hiçbir yere yazılmaz,
//     e-postaları teslim edilemeyen `.invalid` alanında) ve deneme hesabıyla arkadaşlıkları;
//   - her örnek arkadaştan bir `READY` paylaşım (akışta görünür; inceleyici şikayet ve engelleme
//     akışını deneyebilir) ve deneme hesabına `FRIEND_NEW_SHARE` bildirimi.
// Hepsi tek transaction'dır. Görseller önce `tmp/`'ye yazılır, transaction'ın son adımında kalıcı
// yerlerine taşınır. Commit'ten önceki her hata (ad/e-posta çakışması dahil, eşzamanlı çalıştırmanın
// `23505`'i de; çıkış 1) bütün satırları geri alır ve yazılan bütün dosyaları siler. Hata commit'in
// kendisinde olursa sonuç belirsizdir: kalıcı dosyalar silinmez (satırlar yazılmışsa adresleri
// çalışır; yazılmamışsa satırsız dosyayı haftalık `media.reconcile` 24 saat sonra siler).
// Görünürlük ve kaldırma (karar 49, yönetici kararı K8b): örnek arkadaşlar aramada hiç çıkmaz, profil
// ve istek uçlarında yalnız arkadaşlarına (deneme hesabı) görünür (social/access.ts). Deneme hesabı
// uygulamadan veya web sayfasından silinince ona bağlı örnek arkadaşlar aynı silme yoluyla silinir
// (account/deletion.ts adım 1a/7).
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { emailSchema, usernameSchema } from '@kombin/contract';
import { dbErrorSummary, type PrismaClient, type Tx } from '../db.ts';
import { LEGAL_DOCUMENT_VERSIONS } from '../legal/documents.ts';
import type { Clock } from '../lib/clock.ts';
import type { PasswordHasher } from '../lib/password.ts';
import { withTx } from '../lib/tx.ts';
import { configureSharp } from '../media/image.ts';
import type { MediaArea, MediaStorage } from '../media/storage.ts';
import { fanOutNewShare } from '../social/notifications.ts';
import {
  prepareSampleMedia,
  SAMPLE_EMAIL_DOMAIN,
  SAMPLE_FRIENDS,
  SAMPLE_USERNAME_PREFIX,
  type PreparedItem,
  type PreparedShare,
  type PreparedVariants,
} from './review-sample.ts';

export const REVIEW_DEFAULT_USERNAME = 'giydirio_inceleme';
export const REVIEW_DISPLAY_NAME = 'İnceleme Hesabı';

export interface ReviewAccountDeps {
  prisma: PrismaClient;
  passwords: PasswordHasher;
  clock: Clock;
  storage: MediaStorage;
  /** Test kancası: transaction'ın commit'inden hemen önce (geri alma denemesi). */
  beforeCommit?: (tx: Tx) => Promise<void>;
}

export interface ReviewAccount {
  userId: string;
  username: string;
  email: string;
  password: string;
  sample: { items: number; friends: string[]; shares: number };
}

export class ReviewAccountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReviewAccountError';
  }
}

/** `--username <ad>` ve `--email <adres>` seçenekleri. Varsayılan e-posta `inceleme@<alan adı>`. */
export function parseReviewArgs(
  args: readonly string[],
  domain: string,
): { username: string; email: string } {
  let username = REVIEW_DEFAULT_USERNAME;
  let email = `inceleme@${domain.replace(/:\d+$/, '')}`;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const value = args[i + 1];
    if ((flag === '--username' || flag === '--email') && value !== undefined) {
      if (flag === '--username') username = value;
      else email = value;
      i++;
    } else {
      throw new ReviewAccountError(`Bilinmeyen argüman: ${String(flag)}`);
    }
  }
  const u = usernameSchema.safeParse(username);
  if (!u.success) throw new ReviewAccountError('Geçersiz kullanıcı adı');
  if (u.data.toLowerCase().startsWith(SAMPLE_USERNAME_PREFIX)) {
    // Örnek arkadaşların öneki deneme hesabına verilmez (ayırt edilebilirlik).
    throw new ReviewAccountError('Geçersiz kullanıcı adı');
  }
  const e = emailSchema.safeParse(email);
  if (!e.success) throw new ReviewAccountError('Geçersiz e-posta adresi');
  if (e.data.endsWith(`@${SAMPLE_EMAIL_DOMAIN}`)) {
    // Örnek arkadaşların alanı deneme hesabına verilmez: hesap örnek hesap sayılır (görünürlük ve
    // silme kuralları, social/access.ts) ve kendi e-postası teslim edilemez olur.
    throw new ReviewAccountError('Geçersiz e-posta adresi');
  }
  return { username: u.data, email: e.data };
}

const TAKEN_MESSAGE = 'Bu kullanıcı adı veya e-posta zaten kullanılıyor';

async function isTaken(
  db: PrismaClient | Tx,
  usernameKey: string,
  email: string,
): Promise<boolean> {
  const [row] = await db.$queryRaw<{ taken: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM usernames WHERE username_key = ${usernameKey})
        OR EXISTS (SELECT 1 FROM users WHERE email = ${email}) AS taken`;
  return row?.taken === true;
}

/** Diske yazılacak bir medya: kalıcı anahtar, ara (`tmp/`) ve kalıcı yollar. */
interface StagedMedia {
  storageKey: string;
  files: { staged: string; final: string }[];
  variants: PreparedVariants;
}

async function stage(
  storage: MediaStorage,
  area: MediaArea,
  variants: PreparedVariants,
  written: { staged: string[]; final: string[] },
): Promise<StagedMedia> {
  const storageKey = storage.newStorageKey(area);
  const files: StagedMedia['files'] = [];
  for (const size of ['large', 'small'] as const) {
    const staged = storage.stagedPath(storageKey, size);
    const final = storage.variantPath(storageKey, size);
    written.staged.push(staged);
    written.final.push(final);
    await writeFile(staged, variants[size]);
    files.push({ staged, final });
  }
  return { storageKey, files, variants };
}

/** Ara dosyayı kalıcı yerine taşır; `withTx` yeniden denemesinde zaten taşınmışsa geçer. */
async function moveStaged(storage: MediaStorage, media: StagedMedia): Promise<void> {
  for (const { staged, final } of media.files) {
    if (!(await storage.exists(staged)) && (await storage.exists(final))) continue;
    await storage.move(staged, final);
  }
}

async function insertMedia(
  tx: Tx,
  ownerId: string,
  kind: 'ITEM_PHOTO' | 'ITEM_CUTOUT' | 'SHARE_PHOTO',
  link: string,
  media: StagedMedia,
  now: Date,
): Promise<void> {
  const v = media.variants;
  const itemId = kind === 'ITEM_PHOTO' ? link : null;
  const cutoutId = kind === 'ITEM_CUTOUT' ? link : null;
  const shareId = kind === 'SHARE_PHOTO' ? link : null;
  await tx.$executeRaw`
    INSERT INTO media_files (owner_id, kind, wardrobe_item_id, cutout_item_id, share_id, storage_key,
                             processed_at, width, height, large_bytes, small_bytes, created_at)
    VALUES (${ownerId}::uuid, ${kind}::"MediaKind", ${itemId}::uuid, ${cutoutId}::uuid,
            ${shareId}::uuid, ${media.storageKey}, ${now}, ${v.width}, ${v.height},
            ${v.large.length}, ${v.small.length}, ${now})`;
}

/** Örnek arkadaş hesabı: rastgele `ornek_` adı (çakışırsa yeniden), giriş yapılamaz. */
async function insertSampleFriend(
  tx: Tx,
  displayName: string,
  passwordHash: string,
  now: Date,
): Promise<{ id: string; username: string }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const username = `${SAMPLE_USERNAME_PREFIX}${randomBytes(5).toString('hex')}`;
    const reserved = await tx.$queryRaw<{ username_key: string }[]>`
      INSERT INTO usernames (username_key, created_at) VALUES (${username}, ${now})
      ON CONFLICT (username_key) DO NOTHING
      RETURNING username_key`;
    if (reserved.length === 0) continue;
    const email = `${SAMPLE_USERNAME_PREFIX.replace('_', '-')}${randomBytes(8).toString('hex')}@${SAMPLE_EMAIL_DOMAIN}`;
    const [user] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO users (email, username, username_key, display_name, password_hash,
                         email_verified_at, age_check_passed_at, created_at, updated_at)
      VALUES (${email}, ${username}, ${username}, ${displayName}, ${passwordHash},
              ${now}, ${now}, ${now}, ${now})
      RETURNING id`;
    return { id: user!.id, username };
  }
  throw new Error('Örnek arkadaş için boş kullanıcı adı bulunamadı');
}

export async function createReviewAccount(
  deps: ReviewAccountDeps,
  input: { username: string; email: string },
): Promise<ReviewAccount> {
  const usernameKey = input.username.toLowerCase();
  // Erken denetim: çakışmada görsel üretmeye ve dosya yazmaya hiç başlanmaz. Kesin denetim yine
  // transaction içindedir (ad satırının birincil anahtarı eşzamanlı yarışı ayrıca keser).
  if (await isTaken(deps.prisma, usernameKey, input.email)) {
    throw new ReviewAccountError(TAKEN_MESSAGE);
  }

  const password = randomBytes(18).toString('base64url');
  const passwordHash = await deps.passwords.hash(password);
  // Örnek arkadaşların şifresi hiçbir yere yazılmaz: bu hesaplarla giriş yapılamaz.
  const friendHashes: string[] = [];
  for (let i = 0; i < SAMPLE_FRIENDS.length; i++) {
    friendHashes.push(await deps.passwords.hash(randomBytes(32).toString('base64url')));
  }

  configureSharp();
  const prepared = await prepareSampleMedia();
  await deps.storage.init();

  const written = { staged: [] as string[], final: [] as string[] };
  // Commit isteği gönderildi mi: bundan sonraki hatada commit'in sonucu belirsizdir (bağlantı koptu
  // vb.); satırlar yazılmış olabileceği için kalıcı dosyalar silinmez (aşağıda `catch`).
  let committing = false;
  try {
    const items: { item: PreparedItem; photo: StagedMedia; cutout: StagedMedia }[] = [];
    for (const item of prepared.items) {
      items.push({
        item,
        photo: await stage(deps.storage, 'items', item.photo, written),
        cutout: await stage(deps.storage, 'cutouts', item.cutout, written),
      });
    }
    const shares: { share: PreparedShare; photo: StagedMedia }[] = [];
    for (const share of prepared.shares) {
      shares.push({ share, photo: await stage(deps.storage, 'shares', share.photo, written) });
    }

    const now = deps.clock.now();
    const result = await withTx(deps.prisma, async (tx) => {
      committing = false; // `withTx` yeniden denemesi
      if (await isTaken(tx, usernameKey, input.email)) {
        throw new ReviewAccountError(TAKEN_MESSAGE);
      }
      // 1. Deneme hesabı.
      await tx.$executeRaw`
        INSERT INTO usernames (username_key, created_at) VALUES (${usernameKey}, ${now})`;
      const [user] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO users (email, username, username_key, display_name, password_hash,
                           email_verified_at, age_check_passed_at, created_at, updated_at)
        VALUES (${input.email}, ${input.username}, ${usernameKey}, ${REVIEW_DISPLAY_NAME},
                ${passwordHash}, ${now}, ${now}, ${now}, ${now})
        RETURNING id`;
      const userId = user!.id;
      await tx.$executeRaw`
        INSERT INTO legal_acceptances (user_id, document, version, accepted_at)
        VALUES (${userId}::uuid, 'TERMS_OF_USE', ${LEGAL_DOCUMENT_VERSIONS.TERMS_OF_USE}, ${now}),
               (${userId}::uuid, 'COMMUNITY_GUIDELINES', ${LEGAL_DOCUMENT_VERSIONS.COMMUNITY_GUIDELINES}, ${now})`;

      // 2. Gardırop: sırayla, listede ilk parça en yeni görünsün diye 1'er saniye arayla.
      for (const [index, { item, photo, cutout }] of items.entries()) {
        const at = new Date(now.getTime() - (items.length - index) * 1000);
        const spec = item.spec;
        const row = await tx.wardrobeItem.create({
          data: {
            ownerId: userId,
            clientUploadId: randomUUID(),
            status: 'READY',
            category: spec.category,
            colors: [...spec.colors],
            seasons: [...spec.seasons],
            activities: [...spec.activities],
            suggestedColor: item.suggestedColor,
            isTagged: true,
            readyAt: at,
            cleanupStatus: 'DONE',
            preferredView: 'CUTOUT',
            createdAt: at,
            updatedAt: at,
          },
          select: { id: true },
        });
        await insertMedia(tx, userId, 'ITEM_PHOTO', row.id, photo, now);
        await insertMedia(tx, userId, 'ITEM_CUTOUT', row.id, cutout, now);
      }

      // 3. Örnek arkadaşlar, arkadaşlıklar ve paylaşımları (+ deneme hesabına bildirim).
      const friends: string[] = [];
      for (const [index, { share, photo }] of shares.entries()) {
        const friend = await insertSampleFriend(
          tx,
          share.friend.displayName,
          friendHashes[index]!,
          now,
        );
        friends.push(friend.username);
        await tx.$executeRaw`
          INSERT INTO friendships (user_low_id, user_high_id, created_at)
          VALUES (LEAST(${userId}::uuid, ${friend.id}::uuid),
                  GREATEST(${userId}::uuid, ${friend.id}::uuid), ${now})`;
        const at = new Date(now.getTime() - share.friend.hoursAgo * 3_600_000);
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO shares (author_id, client_request_id, caption, activity, temp_max_c,
                              precipitation, status, created_at, updated_at)
          VALUES (${friend.id}::uuid, ${randomUUID()}::uuid, ${share.friend.caption},
                  ${share.friend.activity}::"Activity", ${share.friend.tempMaxC},
                  ${share.friend.precipitation}, 'READY', ${at}, ${at})
          RETURNING id`;
        await insertMedia(tx, friend.id, 'SHARE_PHOTO', row!.id, photo, now);
        await fanOutNewShare(tx, row!.id, friend.id, at);
      }

      await deps.beforeCommit?.(tx);
      // 4. Dosyalar en son: taşıma hatasında transaction geri alınır ve dosyalar silinir.
      for (const { photo, cutout } of items) {
        await moveStaged(deps.storage, photo);
        await moveStaged(deps.storage, cutout);
      }
      for (const { photo } of shares) await moveStaged(deps.storage, photo);
      committing = true; // bu fonksiyon dönünce Prisma COMMIT gönderir
      return { userId, friends };
    }).catch((err: unknown) => {
      // Eşzamanlı aynı ad/e-posta: içerideki denetim öteki transaction'ın commit'ini göremez, birincil
      // anahtar veya tekil e-posta (`23505`) keser; çakışma mesajına çevrilir (çıkış 1). Örnek
      // arkadaş adları `ON CONFLICT` ile yazıldığı için bu hata yalnız deneme hesabından gelir.
      if (!committing && dbErrorSummary(err)?.sqlstate === '23505') {
        throw new ReviewAccountError(TAKEN_MESSAGE);
      }
      throw err;
    });
    return {
      userId: result.userId,
      username: input.username,
      email: input.email,
      password,
      sample: { items: items.length, friends: result.friends, shares: shares.length },
    };
  } catch (err) {
    // Commit'ten önceki hata: transaction kesin geri alındı, bütün dosyalar silinir. Commit sırasındaki
    // hata: sonuç belirsiz; kalıcı dosyalar bırakılır (satırlar yazıldıysa adresler çalışır, yazılmadıysa
    // satırsız dosyayı `media.reconcile` 24 saat sonra siler). Ara dosyalar her durumda silinir.
    const paths = committing ? written.staged : [...written.staged, ...written.final];
    await Promise.all(paths.map((p) => deps.storage.remove(p).catch(() => {})));
    throw err;
  }
}
