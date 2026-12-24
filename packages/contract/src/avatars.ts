// Hazır avatar kimlikleri ve grup eşlemesi (KOMBIN-AVATAR-01 "Kimlik ve sıra", karar 42, 43;
// sözleşme 6.5). Eşleme YALNIZ burada tutulur: sunucu kimliği yalnız 1..20 aralığı olarak
// denetler, grup sorgulamaz; öneri motoru avatarı okumaz.
// Kural: Erkek 1-10 → kimlik 1-10, Kadın 1-10 → kimlik 11-20. Bir avatarın kimliği
// yayından sonra DEĞİŞMEZ (bu dosyadaki eşleme yayından sonra değiştirilemez).
import { z } from 'zod';
import { FIELD_LIMITS } from './limits.ts';

export const AVATAR_GROUPS = ['MALE', 'FEMALE'] as const;
export type AvatarGroup = (typeof AVATAR_GROUPS)[number];

/** Seçim ekranındaki bölüm başlıkları ve ad öneki ("Erkek avatar 3"). */
export const AVATAR_GROUP_LABELS_TR: Readonly<Record<AvatarGroup, string>> = {
  MALE: 'Erkek',
  FEMALE: 'Kadın',
};

export const AVATAR_ID_MIN = FIELD_LIMITS.avatarId.min;
export const AVATAR_ID_MAX = FIELD_LIMITS.avatarId.max;
/** Her gruptaki avatar sayısı. */
export const AVATARS_PER_GROUP = 10;

/** Grup başına ilk kimlik: Erkek 1, Kadın 11. */
const GROUP_FIRST_ID: Readonly<Record<AvatarGroup, number>> = { MALE: 1, FEMALE: 11 };

/** Bütün geçerli kimlikler, artan sırada (1..20). */
export const AVATAR_IDS: readonly number[] = Object.freeze(
  Array.from({ length: AVATAR_ID_MAX - AVATAR_ID_MIN + 1 }, (_, i) => AVATAR_ID_MIN + i),
);

/**
 * İstekteki `avatarId` (6.5): tam sayı 1..20. `null` reddedilir (seçim kaldırılamaz);
 * dize ("14"), kesirli (1.5) ve aralık dışı (0, 21) değerler reddedilir.
 */
export const avatarIdSchema = z.number().int().min(AVATAR_ID_MIN).max(AVATAR_ID_MAX);
export type AvatarId = z.infer<typeof avatarIdSchema>;

export function isAvatarId(value: unknown): value is AvatarId {
  return avatarIdSchema.safeParse(value).success;
}

export interface AvatarInfo {
  readonly id: AvatarId;
  readonly group: AvatarGroup;
  /** Grup içi sıra 1..10 (ekranda ve ekran okuyucuda kullanılan numara). */
  readonly order: number;
}

/** Kimlikten grup ve grup içi sıra. Geçersiz kimlikte hata atar. */
export function avatarInfo(id: number): AvatarInfo {
  if (!isAvatarId(id)) {
    // Değer mesaja yazılmaz: hata kaydına avatar kimliği düşmemeli (17.1 istemci kuralı).
    throw new RangeError('Geçersiz avatar kimliği.');
  }
  const group: AvatarGroup = id >= GROUP_FIRST_ID.FEMALE ? 'FEMALE' : 'MALE';
  return { id, group, order: id - GROUP_FIRST_ID[group] + 1 };
}

/** Grup ve grup içi sıradan (1..10) kimlik. Geçersiz sırada hata atar. */
export function avatarIdFor(group: AvatarGroup, order: number): AvatarId {
  if (!Number.isInteger(order) || order < 1 || order > AVATARS_PER_GROUP) {
    throw new RangeError('Geçersiz avatar sırası.');
  }
  return GROUP_FIRST_ID[group] + order - 1;
}

/** Bir grubun kimlikleri, ekrandaki sırayla. */
export function avatarIdsOfGroup(group: AvatarGroup): AvatarId[] {
  return Array.from({ length: AVATARS_PER_GROUP }, (_, i) => avatarIdFor(group, i + 1));
}

/** Görünen ad: "Erkek avatar 3", "Kadın avatar 4" (KOMBIN-AVATAR-01 seçim ekranı, Ayarlar satırı). */
export function avatarName(id: number): string {
  const { group, order } = avatarInfo(id);
  return `${AVATAR_GROUP_LABELS_TR[group]} avatar ${order}`;
}
