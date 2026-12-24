// G5 paylaşım ve akış metinleri (P-01..P-05, P-11, P-30). Kaynak: onaylı maketler g5-paylasim-1..7,
// 11, 12, 360 ve requirements KOMBIN-PAYLASIM-01/02, BEGENI-01. Maketlerde olmayan metinler
// Y1j ile onaylıdır.
import { ERROR_CODES } from '@kombin/contract';
import type { ShareJob } from './types.ts';

/** Binlik ayraçlı sayı ("2.200"); Intl her Hermes derlemesinde yok. */
export function formatCount(value: number): string {
  return String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export const COMPOSE_TEXTS = {
  title: 'Paylaş',
  close: 'Kapat',
  addPhoto: 'Kombininin fotoğrafını ekle',
  onlyNow: 'Paylaşım yalnız şimdi yapılabilir.',
  takePhoto: 'Fotoğraf çek',
  fromGallery: 'Galeriden seç',
  change: 'Değiştir',
  /** "Değiştir" alt sayfasının başlığı (maket yalnız iki seçeneği gösterir). */
  changeTitle: 'Fotoğrafı değiştir',
  cancel: 'Vazgeç',
  preparing: 'Hazırlanıyor',
  captionLabel: 'Açıklama',
  captionPlaceholder: 'İsteğe bağlı',
  counter: (count: number, max: number) => `${formatCount(count)} / ${formatCount(max)}`,
  /** Sınır aşılınca sayaç altındaki hata (sunucu 400 VALIDATION_ERROR'a gitmeden). */
  captionTooLong: 'Açıklama en çok 2.200 karakter olabilir.',
  summary: 'BUGÜNKÜ KOMBİN',
  partsLabel: 'PAYLAŞIMDA GÖSTERİLECEK PARÇALAR',
  hideAll: 'Tümünü gizle',
  showAll: 'Tümünü göster',
  hidden: 'gizli',
  photoOnly: 'Yalnız fotoğraf paylaşılacak.',
  reminder:
    'Paylaşımını yalnız arkadaşların görür. Topluluk kurallarına aykırı paylaşımlar kaldırılır. Birden çok kişinin şikayet ettiği paylaşımlar inceleme bitene kadar gizlenebilir.',
  guidelines: 'Topluluk kuralları',
  share: 'Paylaş',
  sending: 'Gönderiliyor',
  needPhoto: 'Paylaşmak için fotoğraf ekle.',
  tooBig: 'Fotoğraf çok büyük, başka bir fotoğraf seç.',
  unsupported: 'Bu dosya türü desteklenmiyor. JPEG, PNG veya WebP seç.',
  tooLarge: 'Fotoğrafın çözünürlüğü çok yüksek, başka bir fotoğraf seç.',
  offlineQueued: 'Bağlantı yok. Paylaşımın bağlantı gelince gönderilecek.',
  exitTitle: 'Paylaşmadan çıkılsın mı?',
  exitBody: "Bu kombini sonradan paylaşamazsın. Kaydı Giydiklerim'de duruyor.",
  exitConfirm: 'Paylaşmadan çık',
  cameraDeniedTitle: 'Kameraya erişim izni yok',
  cameraDeniedBody:
    "Fotoğraf çekebilmen için Giydirio'nun kameraya erişmesine izin ver. İzni telefonunun ayarlarından açabilirsin.",
  openSettings: 'Ayarları aç',
  /** Galeri izni reddi (yalnız eski Android): başlık G-05 ile aynı. */
  galleryDeniedTitle: 'Galerine erişim izni yok',
  /** Galeri izni reddi açıklaması (G-05 metninin paylaşım karşılığı). */
  galleryDenied:
    "Fotoğraf seçebilmen için Giydirio'nun fotoğraflarına erişmesine izin ver. İzni telefonunun ayarlarından açabilirsin.",
  /** P-11 kaydı bellekte yok (uygulama yeniden açıldı; karar 28, karar 37 onaylı metin). */
  missing: 'Bu kombin artık paylaşılamaz.',
} as const;

export const FEED_TEXTS = {
  title: 'Akış',
  more: 'Daha fazla',
  like: 'Beğen',
  unlike: 'Beğeniyi geri al',
  likes: (count: number) => `${formatCount(count)} beğeni`,
  readMore: 'devamı',
  readMoreLabel: 'Açıklamanın tamamını gör',
  partsLabel: 'Kombindeki parçalar',
  photoOffline: 'Fotoğraf bağlantı gelince görünür',
  now: 'şimdi',
  sharing: 'Paylaşılıyor…',
  waiting: 'Bağlantı bekleniyor',
  waitingHelp: 'Bağlantı gelince kendiliğinden sürecek.',
  failedPill: 'Paylaşılamadı',
  failed: 'Paylaşılamadı, tekrar dene',
  closed: ERROR_CODES.SHARE_WINDOW_CLOSED.message,
  /**
   * Kuyruktaki paylaşım arka planda kalıcı hatayla reddedildi (Kugisaki K-2; Y1j onaylı metin):
   * metin sunucu hata koduna göre seçilir (`BANNED_CONTENT` ayrı), düğme yok. Kod yoksa (eski
   * kayıt) genel metin.
   */
  rejected: (code: string | null) =>
    code === 'BANNED_CONTENT'
      ? `Açıklaman topluluk kurallarına aykırı bir ifade içerdiği için paylaşım yapılamadı. ${ERROR_CODES.SHARE_WINDOW_CLOSED.message}`
      : `Paylaşım yapılamadı. ${ERROR_CODES.SHARE_WINDOW_CLOSED.message}`,
  retry: 'Tekrar dene',
  offline: 'Bağlantı yok.',
  notFound: 'Bulunamadı.',
  error: 'Bir şeyler ters gitti, tekrar dene.',
  loading: 'Yükleniyor',
  noFriendsTitle: 'Arkadaşlarını ekle, kombinlerini burada gör',
  findFriends: 'Arkadaş bul',
  noSharesTitle: 'Henüz paylaşım yok',
  noSharesBody: 'Arkadaşların kombinlerini paylaştığında burada görürsün.',
  removedNotice: 'Kombinin parçaları silindiği için paylaşım yapılamadı.',
  ok: 'Tamam',
  hiddenAutoTitle: 'İncelemede, arkadaşlarına gizlendi',
  hiddenAutoBody: 'Birden çok kişi şikayet etti. Moderatör inceleyene kadar yalnız sen görüyorsun.',
  hiddenSuspension: 'Bu paylaşım kurallara aykırı bulundu, yalnız sen görüyorsun',
} as const;

/**
 * Kapanmış kuyruk satırının metni: `closedCode` varsa (kalıcı ret) koda göre ret metni; yalnız eski
 * biçimdeki `closedMessage` varsa genel ret metni (ileti karşılaştırılmaz); hiçbiri yoksa pencere
 * kapandı / yerel fotoğraf yok ("Bu kombin artık paylaşılamaz.").
 */
export function closedJobText(job: Pick<ShareJob, 'closedCode' | 'closedMessage'>): string {
  if (typeof job.closedCode === 'string') return FEED_TEXTS.rejected(job.closedCode);
  if (job.closedMessage) return FEED_TEXTS.rejected(null);
  return FEED_TEXTS.closed;
}

export const DETAIL_TEXTS = {
  title: 'Paylaşım',
  notFoundTitle: 'Bulunamadı.',
  notFoundBody: 'Bu paylaşım silinmiş ya da artık görünmüyor olabilir.',
  backToFeed: 'Akışa dön',
} as const;

export const LIKES_TEXTS = {
  title: (count: number) => `${formatCount(count)} beğeni`,
  close: 'Kapat',
  empty: 'Henüz beğenen yok',
  offline: 'Bağlantı yok.',
  retry: 'Tekrar dene',
  loading: 'Yükleniyor',
} as const;

export const MENU_TEXTS = {
  editCaption: 'Açıklamayı düzenle',
  delete: 'Sil',
  cancel: 'Vazgeç',
  deleteTitle: 'Paylaşım silinsin mi?',
  deleteBody: 'Fotoğraf ve parça görselleri silinir. Bu işlem geri alınamaz.',
  deleted: 'Paylaşım silindi.',
  offline: 'Bağlantı yok.',
  retry: 'Tekrar dene',
} as const;

export const EDIT_TEXTS = {
  title: 'Açıklamayı düzenle',
  cancel: 'Vazgeç',
  save: 'Kaydet',
  saving: 'Kaydediliyor',
  label: 'Açıklama',
  hidden: ERROR_CODES.SHARE_HIDDEN.message,
  offline: 'Bağlantı yok.',
  /** Kaydedilince kısa bildirim (maket yalnız ekranın kapanmasını gösterir). */
  saved: 'Açıklama kaydedildi.',
} as const;

export const GRID_TEXTS = {
  open: 'Paylaşımı aç',
  reviewing: 'İncelemede',
  violation: 'Kurallara aykırı bulundu',
  emptyTitle: 'Henüz paylaşımın yok',
  emptyBody:
    'Bir kombini giydiğinde "Bunu giydim" deyip fotoğrafını arkadaşlarınla paylaşabilirsin.',
  error: 'Bir şeyler ters gitti, tekrar dene.',
  retry: 'Tekrar dene',
  offline: 'Bağlantı yok.',
  loading: 'Yükleniyor',
} as const;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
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

/**
 * Kart zamanı (README 6.10, maketler; Y1j onaylı): "şimdi", "N dk önce", "N sa önce", "Dün",
 * "N gün önce"; 7 günden eskiyse "9 Aralık".
 */
export function relativeTime(timestamp: string, now: number = Date.now()): string {
  const time = Date.parse(timestamp);
  if (!Number.isFinite(time)) return '';
  const diff = Math.max(0, now - time);
  if (diff < MINUTE) return FEED_TEXTS.now;
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} dk önce`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} sa önce`;
  const days = Math.floor(diff / DAY);
  if (days === 1) return 'Dün';
  if (days < 7) return `${days} gün önce`;
  const date = new Date(time);
  const text = `${date.getDate()} ${MONTHS[date.getMonth()] ?? ''}`;
  return date.getFullYear() === new Date(now).getFullYear()
    ? text
    : `${text} ${date.getFullYear()}`;
}
