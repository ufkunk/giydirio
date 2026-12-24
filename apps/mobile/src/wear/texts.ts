// "Bunu giydim" (K-04, P-10), Giydiklerim (P-30/P-31) ve "Beğendiğim kombinler" (G-09) metinleri.
// Kaynak: requirements KOMBIN-PAYLASIM-01, GERIBILDIRIM-01 ve onaylı maketler (g4-oneri-7,
// g5-paylasim-11/12, g3-gardirop-2/12; karar 36, 37, 38). Maketlerde olmayan metinler
// Y1j ile onaylıdır (karar 38 "biz" ağzı).
import {
  ACTIVITY_LABELS_TR,
  ERROR_CODES,
  SEASON_LABELS_TR,
  type Activity,
  type Conditions,
} from '@kombin/contract';

/**
 * Hava + aktivite rozeti (g5-paylasim-12; paylaşım kartıyla aynı biçim): "11 °C, İş/Okul"; elle
 * mevsim seçildiyse "Kış, İş/Okul". Sıcaklık günün en yükseğidir (kayıtta tek sıcaklık `tempMaxC`).
 */
export function conditionsLabel(conditions: Conditions, activity: Activity): string {
  // Bilinmeyen değer (yeni sunucu sürümü) yazılmaz (sözleşme 1.1 ileriye uyum).
  const activityText = (ACTIVITY_LABELS_TR[activity] as string | undefined) ?? '';
  let first = '';
  if (conditions.type === 'MANUAL') {
    first = (SEASON_LABELS_TR[conditions.season] as string | undefined) ?? '';
  } else if (typeof conditions.tempMaxC === 'number') {
    const rounded = Math.round(conditions.tempMaxC);
    first = `${rounded === 0 ? 0 : rounded} °C`;
  }
  return [first, activityText].filter(Boolean).join(', ');
}

export const WEAR_TEXTS = {
  wear: 'Bunu giydim',
  saving: 'Kaydediliyor',
  wornToday: 'Bugün giydin',
  alreadyWorn: 'Bu kombini bugün zaten giydin.',
  offline: 'Bağlantı yok.',
  retry: 'Tekrar dene',
  // P-10
  saved: 'Giydiklerime kaydedildi.',
  share: 'Paylaş',
  makeDirty: 'Parçaları kirli yap',
  makingDirty: 'Kaydediliyor',
  notNow: 'Şimdi değil',
  shareOnlyNow: 'Paylaşım yalnız şimdi yapılabilir.',
  dirtied: (count: number) => `${count} parça kirli yapıldı.`,
  // Paylaşım hâlleri (12.1 `share`, P-31 ve K-04 ikinci dokunuş)
  shareFailed: 'Paylaşılamadı, tekrar dene',
  shareClosed: ERROR_CODES.SHARE_WINDOW_CLOSED.message,
  sharing: 'Paylaşılıyor…',
  sending: 'Gönderiliyor',
  /** README 6.13 genel hata metni (sonraki sayfa alınamadı). */
  pageError: 'Bir şeyler ters gitti, tekrar dene.',
} as const;

export const WORN_TEXTS = {
  profileTitle: 'Profil',
  friends: (count: number) => `${count} arkadaş`,
  sharesTab: 'Paylaşımlarım',
  wornTab: 'Giydiklerim',
  today: 'BUGÜN',
  yesterday: 'DÜN',
  emptyTitle: 'Henüz kayıt yok',
  emptyBody: 'Bir öneriyi giydiğinde "Bunu giydim" de, burada görünür.',
  error: 'Bir şeyler ters gitti, tekrar dene.',
  retry: 'Tekrar dene',
  offline: 'Bağlantı yok.',
  loading: 'Yükleniyor',
  partsLabel: 'Kombindeki parçalar',
} as const;

export const LIKED_TEXTS = {
  title: 'Beğendiğim kombinler',
  likedOn: (date: string) => `Beğendin · ${date}`,
  remove: 'Listeden sil',
  /** Ekran okuyucu adı: hangi kart olduğu duyulsun ("Listeden sil, Beğendin 9 Aralık"). */
  removeLabel: (date: string) => `Listeden sil, Beğendin ${date}`,
  removeTitle: 'Listeden silinsin mi?',
  removeBody: 'Kombin bu listeden çıkar. Parçaların gardırobunda kalır.',
  removeConfirm: 'Sil',
  cancel: 'Vazgeç',
  emptyTitle: 'Henüz beğendiğin kombin yok',
  emptyBody: 'Kombin önerilerinde "Beğendim"e dokunduğun kombinler burada görünür.',
  error: 'Bir şeyler ters gitti, tekrar dene.',
  retry: 'Tekrar dene',
  offline: 'Bağlantı yok.',
  loading: 'Yükleniyor',
  openPhoto: 'Büyük fotoğrafı aç',
} as const;

const DAYS = ['PAZAR', 'PAZARTESİ', 'SALI', 'ÇARŞAMBA', 'PERŞEMBE', 'CUMA', 'CUMARTESİ'];
const MONTHS = [
  'Ocak',
  'Şubat',
  'Mart',
  'Nisan',
  'Mayıs',
  'Haziran',
  'Temmuz',
  'Ağustos',
  'Eylül',
  'Ekim',
  'Kasım',
  'Aralık',
];

/** Türkçe büyük harf (i → İ, ı → I); `toLocaleUpperCase('tr')` her Hermes sürümünde yok. */
export function upperTr(text: string): string {
  return text.replace(/i/g, 'İ').replace(/ı/g, 'I').toUpperCase();
}

function parseLocalDate(localDate: string): { y: number; m: number; d: number } | null {
  const [y, m, d] = localDate.split('-').map(Number);
  if (!y || !m || !d) return null;
  return { y, m, d };
}

/** Önceki gün `YYYY-MM-DD`. */
export function previousDay(localDate: string): string {
  const parts = parseLocalDate(localDate);
  if (!parts) return localDate;
  const date = new Date(Date.UTC(parts.y, parts.m - 1, parts.d - 1));
  return date.toISOString().slice(0, 10);
}

/**
 * P-31 gün başlığı (g5-paylasim-12): "BUGÜN · 12 ARALIK CUMARTESİ", "DÜN · 11 ARALIK CUMA", sonra
 * "10 ARALIK PERŞEMBE". `today` telefonun yerel günüdür.
 */
export function dayHeader(localDate: string, today: string): string {
  const parts = parseLocalDate(localDate);
  if (!parts) return localDate;
  const weekday = DAYS[new Date(Date.UTC(parts.y, parts.m - 1, parts.d)).getUTCDay()] ?? '';
  const month = upperTr(MONTHS[parts.m - 1] ?? '');
  const base = `${parts.d} ${month} ${weekday}`;
  if (localDate === today) return `${WORN_TEXTS.today} · ${base}`;
  if (localDate === previousDay(today)) return `${WORN_TEXTS.yesterday} · ${base}`;
  return base;
}

/**
 * G-09 tarih: "9 Aralık" (telefonun yerel saatine göre). Bu yıl değilse yıl eklenir (Y1j onaylı;
 * maketteki örneklerin hepsi bu yıldandır).
 */
export function shortDate(timestamp: string, now: Date = new Date()): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const text = `${date.getDate()} ${MONTHS[date.getMonth()] ?? ''}`;
  return date.getFullYear() === now.getFullYear() ? text : `${text} ${date.getFullYear()}`;
}
