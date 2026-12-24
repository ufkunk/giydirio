// Parça durumundan ekran kararları (README 6.7, akis.md G-01/G-08; sözleşme bölüm 2 "Temizleme
// alanlarının ekranlarda kullanımı", 8.5 görünüm seçimi). Saf fonksiyonlar; testleri wardrobeState.
import type { ItemColor, MediaRef, WardrobeItem } from '@kombin/contract';
import { FIELD_LIMITS } from '@kombin/contract';

/**
 * Parçanın kullanılan görünümü (sözleşme 2 `activeView`): `CUTOUT` ve kesik görüntü varsa kesik,
 * yoksa temizlenmemiş fotoğraf. `PROCESSING`/`FAILED` parçada görsel yoktur (`null`).
 */
export function displayedMedia(item: WardrobeItem): { media: MediaRef; cutout: boolean } | null {
  if (item.status !== 'READY') return null;
  if (item.activeView === 'CUTOUT' && item.cutout) return { media: item.cutout, cutout: true };
  return item.photo ? { media: item.photo, cutout: false } : null;
}

/** Izgarada köşe göstergesi / ayrıntıda yazılı rozet: yalnız hazır parçada `PENDING`. */
export function isCleaning(item: WardrobeItem): boolean {
  return item.status === 'READY' && item.cleanupStatus === 'PENDING';
}

/** G-08 bilgi kutusu "Arka planı temizlenemedi…" (yalnız hazır parçada). */
export function cleanupFailed(item: WardrobeItem): boolean {
  return item.status === 'READY' && item.cleanupStatus === 'FAILED';
}

export type ViewChoice =
  { action: 'ORIGINAL' } | { action: 'CUTOUT'; enabled: boolean; showAvatarNote: true };

/**
 * G-08 "Orijinal fotoğrafı kullan" / "Temizlenmiş hâlini kullan" (KOMBIN-GARDIROP-05). M3a kapsamı
 * (yönetici, 2026-12-16): düğme YALNIZ parça hazır ve kesik görüntü varken görünür. Telefonda
 * temizleme M3b'de gelince `PENDING` dalı (Temizleniyor iken orijinal seçimi, pasif "Temizlenmiş
 * hâlini kullan" + "Arka plan temizleniyor") burada açılır; requirements rev. 16.10.1 kuralı.
 */
export function viewChoice(item: WardrobeItem): ViewChoice | null {
  if (item.status !== 'READY' || !item.cutout || item.cleanupStatus !== 'DONE') return null;
  return item.preferredView === 'ORIGINAL'
    ? { action: 'CUTOUT', enabled: true, showAvatarNote: true }
    : { action: 'ORIGINAL' };
}

/** Etiket eksikleri (KOMBIN-GARDIROP-02: kategori, en az 1 renk, en az 1 mevsim). */
export function missingTags(tags: {
  category: unknown;
  colors: readonly unknown[];
  seasons: readonly unknown[];
}) {
  return {
    category: tags.category === null || tags.category === undefined,
    color: tags.colors.length === 0,
    season: tags.seasons.length === 0,
  };
}

/**
 * Renk seçimi kuralı (requirements KOMBIN-GARDIROP-02 rev. 16.5, g3-gardirop-9):
 * - Önerilen renk seçili gelir. Kişi renk alanına henüz dokunmadıysa başka renge ilk dokunuş öneriyi
 *   DEĞİŞTİRİR; ikinci renk ancak sonraki dokunuşla eklenir.
 * - Seçili renge dokunmak onu kaldırır (önerilen dahil).
 * - Üçüncü renge dokununca seçim değişmez, `tooMany` döner ("En çok 2 renk seçebilirsin.").
 */
export function toggleColor(
  state: { colors: readonly ItemColor[]; touched: boolean; suggested: ItemColor | null },
  color: ItemColor,
): { colors: ItemColor[]; touched: true; tooMany: boolean } {
  const { colors, touched, suggested } = state;
  if (colors.includes(color)) {
    return { colors: colors.filter((c) => c !== color), touched: true, tooMany: false };
  }
  if (!touched && suggested !== null && colors.length === 1 && colors[0] === suggested) {
    return { colors: [color], touched: true, tooMany: false };
  }
  if (colors.length >= FIELD_LIMITS.itemColors.max) {
    return { colors: [...colors], touched: true, tooMany: true };
  }
  return { colors: [...colors, color], touched: true, tooMany: false };
}

/** Hızlı etiketlemenin başlangıç rengi: kayıtlı renk yoksa öneri (varsa) seçili gelir. */
export function initialColors(item: WardrobeItem): ItemColor[] {
  if (item.colors.length > 0) return [...item.colors];
  return item.suggestedColor ? [item.suggestedColor] : [];
}
