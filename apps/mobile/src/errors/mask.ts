// İstemci hata kaydının istemci tarafı maskelemesi (mimari 8.4: "istemci de aynısını yapar";
// sözleşme 17.1 "Maskeleme ayrıntıları"). Desenler ve sıra sunucudaki
// apps/api/src/client-errors/mask.ts ile aynıdır: Bearer → e-posta → UUID → jeton → rakam.
// Ek olarak istemci kuralı: avatar kimliği ve avatar adı yazılmaz (17.1 rev. 1.7, karar 42);
// sunucu maskelemesi 1..20 gibi küçük sayıları yakalamaz.
import { AVATAR_GROUP_LABELS_TR, FIELD_LIMITS } from '@kombin/contract';

const BEARER = /\bBearer\s+\S+/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const SECRET_RUN = /[A-Za-z0-9+_=-]{24,}/g;
const HAS_DIGIT = /\d/;
const HAS_LETTER = /[A-Za-z]/;
const MESSAGE_DIGITS = /\d{4,}/g;
const STACK_POSITION_OR_DIGITS = /(:\d+:\d+)|\d{6,}/g;

/** Grup adları ve Türkçe karaktersiz yazımları ("Kadın" → "Kadin"). */
const GROUP_LABELS = Object.values(AVATAR_GROUP_LABELS_TR)
  .flatMap((label) => [label, label.replace(/ı/g, 'i')])
  .join('|');
/**
 * İsteğe bağlı grup adı ("Kadın avatar 4", "kadin-avatar-4") ve "avatar" (ya da "avatars",
 * "avatarId", "avatar_id") ile ardından en çok 4 harf/rakam dışı karakterle gelen sayı:
 * `avatarId: 14`, `"avatarId":14`, `avatar_id=3`, `avatar 12`, `avatar/7`, `avatar-7`,
 * `avatar_7`, `avatar7`, `avatars/7`, `avatars[3]`, `avatar-07.svg` (Kugisaki M1 bulgu 3).
 * Tek geçişte uygulanır ki "[avatar]" yer tutucusu ardındaki `:12:3` ile yeniden eşleşmesin.
 * Yığın izindeki `avatar/[avatarId].tsx:12:3` gibi yollar sayıya ulaşmadığı için korunur.
 */
const AVATAR = new RegExp(
  `(?:(?:${GROUP_LABELS})[\\s_-]*)?avatars?(?:[\\s_-]*id)?[^\\p{L}\\p{N}\\n]{0,4}\\d+`,
  'giu',
);

export const MASKS = {
  email: '[e-posta]',
  id: '[kimlik]',
  number: '[sayı]',
  secret: '[gizli]',
  bearer: 'Bearer [gizli]',
  avatar: '[avatar]',
} as const;

function maskSecretRun(run: string): string {
  return HAS_DIGIT.test(run) && HAS_LETTER.test(run) ? MASKS.secret : run;
}

function maskAvatar(text: string): string {
  return text.replace(AVATAR, MASKS.avatar);
}

function maskCommon(text: string): string {
  return maskAvatar(text)
    .replace(BEARER, MASKS.bearer)
    .replace(EMAIL, MASKS.email)
    .replace(UUID, MASKS.id)
    .replace(SECRET_RUN, maskSecretRun);
}

export function truncateCodePoints(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join('');
}

const L = FIELD_LIMITS.clientError;

export function maskMessage(message: string): string {
  const masked = maskCommon(message).replace(MESSAGE_DIGITS, MASKS.number);
  return truncateCodePoints(masked, L.message.max);
}

export function maskStack(stack: string, max: number = L.stack.max): string {
  const masked = maskCommon(stack).replace(
    STACK_POSITION_OR_DIGITS,
    (match: string, position: string | undefined) => (position ? match : MASKS.number),
  );
  return truncateCodePoints(masked, max);
}

/**
 * Ekran adı `^[a-z0-9/_-]+$`. Rota şablonundan üretilir (köşeli parantezli parametre adları,
 * değerleri değil): `(tabs)/gardirop/[itemId]` → `gardirop/itemid`. Avatar ekranı yalnız ekran
 * adıyla bildirilir (`kombin/avatar`); sayı içeren her parça kaldırılır.
 */
export function toScreenName(segments: readonly string[]): string {
  const parts = segments
    .filter((segment) => !(segment.startsWith('(') && segment.endsWith(')')))
    .map((segment) =>
      segment
        .toLocaleLowerCase('tr')
        .replace(/ı/g, 'i')
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9_-]/g, ''),
    )
    .map((segment) => segment.replace(UUID, '').replace(/\d+/g, ''))
    .filter((segment) => segment !== '');
  const name = parts.length === 0 ? 'akis' : parts.join('/');
  return truncateCodePoints(name, L.screen.max);
}
