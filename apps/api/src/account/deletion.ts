// Hesap silme (sözleşme 6.7, 5.8, 18.3; şema bölüm 5; mimari 7.4). Üç yol (uygulama içi, askı ekranı,
// web sayfası) aynı tek transaction'ı kullanır. Kilit sırası (şema 4.7, sözleşme 1.10 rev. 1.12.11
// toplam sıra): `users` `FOR UPDATE` (silinen hesap + onun moderatör olarak askıya aldığı hesaplar, tek
// ifadede `ORDER BY id`; adım 1) → kodları tuzağa çevirme (`verification_codes`; 1b) → kullanıcının
// paylaşımları kimlik sırasıyla (2b) → kullanıcının parçaları kimlik sırasıyla (2c) → hakkındaki açık
// şikayet kayıtları (`moderation_cases`; 3) → açık askı eylem satırları (`moderation_actions`; 4, 4b)
// → ad satırı (`usernames`; 5) → silme (6; cascade: medya satırları ve `media_usage` en sonda).
// `wear_logs` ayrıca kilitlenmez: toplam sırada `wardrobe_items`'tan sonradır, satırları 6. adımın
// cascade'iyle gider. Dosyalar `media.purge` giden kutusundan silinir.
// Bilinen istisna (sözleşme 1.10): mağaza deneme hesabı silinince ona bağlı örnek arkadaş hesapları
// (karar 49; 1a'da belirlenir) en sonda aynı yolla silinir (7); bu, toplam sıranın tersine yeniden
// `users` kilidi alır. Örnek hesaplara başka işlem dokunmaz; olağan dışı `40P01`'i yeniden deneme kapatır.
import { convertCodesToDecoy } from '../auth/codes.ts';
import { emailBlockHmac } from '../auth/keys.ts';
import { assertLoginIpAllowed, checkCredentials } from '../auth/login.ts';
import type { AppConfig, AppContext } from '../context.ts';
import { Prisma, type Tx } from '../db.ts';
import { DELETED_ACTOR_USERNAME } from '../moderation/cases.ts';
import { sampleAccountSql } from '../social/access.ts';
import { DAY_MS } from '../lib/clock.ts';
import { withTx } from '../lib/tx.ts';

/** Askıdayken silinen hesabın e-posta özeti engel listesinde 1 yıl kalır (KOMBIN-HESAP-05). */
export const SUSPENDED_EMAIL_BLOCK_MS = 365 * DAY_MS;

interface LockedUser {
  email: string;
  username_key: string;
  suspended: boolean;
}

/**
 * Hesabı ve bağlı satırları siler (çağıranın transaction'ında). Hesap yoksa (bu arada silinmiş)
 * `false`. Şifre ve yetki denetimi çağırandadır.
 */
export async function deleteAccountTx(
  tx: Tx,
  keys: Pick<AppConfig, 'ipHmacKey' | 'codeHmacKey' | 'emailBlockHmacKey'>,
  userId: string,
  now: Date,
): Promise<boolean> {
  // 1. Hesap (rol ve askı aynı okumadan) ve kişinin moderatör olarak askıya aldığı hesaplar, tek
  // ifadede kimlik sırasıyla (toplam sıra "users önce"; Y1o Kugisaki küçük 3). 4b. adım bu kişinin açık
  // askı eylem satırlarını, 6. adımın `users_suspended_by_id_fkey ON DELETE SET NULL`'u askıdaki
  // hesapların `users` satırlarını yazar; askı kaldırma (16.7) `users` → `moderation_actions` sırasıyla
  // kilitlediği için o satırlar burada `moderation_actions`'tan önce alınmazsa 40P01 oluşabilirdi.
  const locked = await tx.$queryRaw<(LockedUser & { id: string })[]>`
    SELECT id::text AS id, email, username_key, suspended_at IS NOT NULL AS suspended
      FROM users WHERE id = ${userId}::uuid OR suspended_by_id = ${userId}::uuid
     ORDER BY id FOR UPDATE`;
  const user = locked.find((row) => row.id === userId.toLowerCase());
  if (!user) return false;

  // 1a. Mağaza deneme hesabının örnek arkadaşları (karar 49; sözleşme 6.7, 19.1): bu hesapla arkadaş
  // olan ya da bu hesabın engellediği, `@ornek.invalid` e-postalı ve bu hesap dışında hiç arkadaşı
  // olmayan hesaplar. Silmeden önce belirlenir (cascade arkadaşlık ve engel satırlarını götürür),
  // en sonda aynı yolla silinir. Örnek hesap kendisi silinirken (iç çağrı) bu adım boş döner: örnek
  // hesabın arkadaşı olan başka örnek hesap yoktur. Bağı daha önce kopmuş (arkadaşlıktan çıkarılmış
  // ya da engeli kaldırılmış) örnek hesap burada bulunamaz; onu `cleanup.daily` siler (sözleşme 19.2).
  const samples = await tx.$queryRaw<{ id: string }[]>`
    SELECT s.id FROM users s
     WHERE s.id IN (SELECT user_high_id FROM friendships WHERE user_low_id = ${userId}::uuid
                    UNION SELECT user_low_id FROM friendships WHERE user_high_id = ${userId}::uuid
                    UNION SELECT blocked_id FROM user_blocks WHERE blocker_id = ${userId}::uuid)
       AND ${sampleAccountSql(Prisma.sql`s`)}
       AND NOT EXISTS (SELECT 1 FROM friendships o
                        WHERE (o.user_low_id = s.id AND o.user_high_id <> ${userId}::uuid)
                           OR (o.user_high_id = s.id AND o.user_low_id <> ${userId}::uuid))
     ORDER BY s.id`;

  // 1b. Kodlar tuzağa çevrilir (silinmez; şema 3.2, sözleşme 1.11). Bu adım olmadan 6. adım RESTRICT'e
  // takılır.
  await convertCodesToDecoy(tx, [userId]);

  // 2. Askıdaysa e-postanın HMAC özeti 1 yıl engel listesine (S-223 = A: askıda değilse tutulmaz).
  if (user.suspended) {
    await tx.$executeRaw`
      INSERT INTO email_block_list (email_hmac, created_at, expires_at)
      VALUES (${emailBlockHmac(keys, user.email)}, ${now},
              ${new Date(now.getTime() + SUSPENDED_EMAIL_BLOCK_MS)})
      ON CONFLICT (email_hmac) DO UPDATE SET expires_at = EXCLUDED.expires_at`;
  }

  // 2b, 2c. Paylaşımlar ve parçalar kimlik sırasıyla kilitlenir (veri yazılmaz).
  await tx.$queryRaw`
    SELECT id FROM shares WHERE author_id = ${userId}::uuid ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`
    SELECT id FROM wardrobe_items WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE`;

  // 3. Hakkındaki bütün açık kayıtlar (paylaşım + kullanıcı, otomatik gizli olanlar dahil) kapanır.
  await tx.$executeRaw`
    UPDATE moderation_cases
       SET status = 'RESOLVED', outcome = 'CONTENT_DELETED', resolved_at = ${now}
     WHERE target_user_id = ${userId}::uuid AND status = 'OPEN'`;

  // 4. Açık askı eylem kayıtlarının 2 yıllık saklaması başlar.
  await tx.$executeRaw`
    UPDATE moderation_actions SET retention_starts_at = ${now}
     WHERE target_user_id = ${userId}::uuid AND action = 'SUSPEND_ACCOUNT'
       AND retention_starts_at IS NULL`;

  // 4b. Kişinin moderatör olarak açtığı, hâlâ süren askı kayıtlarında adı işaretle değiştirilir: bu
  // satırların saklaması askı kalkana kadar başlamaz, ad kalsaydı 2 yıllık kilidi (karar 57) aşardı
  // (Y1o K-1; sözleşme 16.6 `suspendedByDeleted`). Kapanmış satırlar saklama süresiyle gider (o süre
  // silmeden önce başladığı için kilitten önce biter). `actor_id` 6. adımda `SET NULL` olur.
  await tx.$executeRaw`
    UPDATE moderation_actions SET actor_username = ${DELETED_ACTOR_USERNAME}
     WHERE actor_id = ${userId}::uuid AND action = 'SUSPEND_ACCOUNT'
       AND retention_starts_at IS NULL`;

  // 5. Kullanıcı adı silmeden 2 yıl kilitli kalır; sonra `cleanup.daily` satırı siler (karar 57).
  await tx.$executeRaw`
    UPDATE usernames
       SET account_deleted_at = ${now}, reserved_until = NULL, reserved_by_key_hash = NULL
     WHERE username_key = ${user.username_key}`;

  // 6. Silme. Cascade: oturumlar, tercihler, rıza/kabul, gardırop, paylaşımlar, kopyalar, beğeniler,
  // gizlenenler, istekler, arkadaşlıklar, engeller, bildirimler, giydiklerim, geri bildirimler,
  // moderatör uyarı durumu. SET NULL: kendi şikayetleri, hakkındaki kayıtlar, eylem kayıtları.
  await tx.$executeRaw`DELETE FROM users WHERE id = ${userId}::uuid`;

  // 7. Örnek arkadaşlar (1a) aynı silme yoluyla, kimlik sırasıyla (kayıtları kapanır, adları kilitlenir,
  // medyası giden kutusuna girer). Bu arada silinmiş olan atlanır.
  for (const sample of samples) await deleteAccountTx(tx, keys, sample.id, now);
  return true;
}

/**
 * 5.8 ve web 18.3 (şifreyle, oturumsuz). Biçim denetimi çağırandadır (biçim hatasında buraya
 * gelinmez, kilit sayacına deneme yazılmaz). Giriş (5.4) ile ortak sayaçlar ve aynı kararlar:
 * IP engeli → tanımlayıcı + IP kilidi (`429 LOGIN_LOCKED`) → şifre; doğrulanmamış hesap doğru şifrede
 * de `401 INVALID_CREDENTIALS` (1.11 K-2). Askıdaki hesap silinebilir (e-posta özeti 1 yıl engelde).
 */
export async function deleteAccountWithCredentials(
  ctx: AppContext,
  input: { identifier: string; password: string; ip: string },
): Promise<void> {
  await assertLoginIpAllowed(ctx, input.ip);
  const user = await checkCredentials(ctx, input);
  await withTx(ctx.prisma, (tx) => deleteAccountTx(tx, ctx.config, user.id, ctx.clock.now()));
}
