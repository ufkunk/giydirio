// G6 şikayet ve engelleme metinleri (Y-05, M-01, M-02; `docs/tasarim/kombin/_kaynak/g6.mjs`,
// g5.mjs P-04 / P-22 menüleri, requirements KOMBIN-MODERASYON-01/-02). Maketle onaylanan metinler
// (karar 39) birebir; hata metinleri contract `ERROR_CODES` iletileridir. Maketlerde
// olmayan metinler Y1j ile onaylıdır.
import {
  ERROR_CODES,
  FIELD_LIMITS,
  type SHARE_REPORT_REASONS,
  type USER_REPORT_REASONS,
} from '@kombin/contract';

export type ShareReason = (typeof SHARE_REPORT_REASONS)[number];
export type UserReason = (typeof USER_REPORT_REASONS)[number];

export interface ReasonOption<R extends string> {
  readonly value: R;
  readonly label: string;
  /** Alt satır (gereksinimdeki örnek). */
  readonly hint?: string;
}

/** KOMBIN-MODERASYON-01 paylaşım şikayeti nedenleri (gereksinim sırasıyla). */
export const SHARE_REASONS: readonly ReasonOption<ShareReason>[] = [
  { value: 'NUDITY_SEXUAL', label: 'Çıplaklık veya cinsel içerik' },
  { value: 'HARASSMENT', label: 'Taciz veya zorbalık' },
  { value: 'HATE_SPEECH', label: 'Nefret söylemi' },
  { value: 'VIOLENCE', label: 'Şiddet' },
  { value: 'SPAM', label: 'Spam' },
  { value: 'OTHER', label: 'Diğer' },
];

/** KOMBIN-MODERASYON-01 kullanıcı şikayeti nedenleri. */
export const USER_REASONS: readonly ReasonOption<UserReason>[] = [
  { value: 'INAPPROPRIATE_NAME', label: 'Uygunsuz kullanıcı adı veya görünen ad' },
  { value: 'INAPPROPRIATE_SHARES', label: 'Uygunsuz paylaşımlar' },
  { value: 'HARASSMENT', label: 'Taciz', hint: 'ör. ısrarlı arkadaşlık isteği' },
  { value: 'SPAM_OR_FAKE_ACCOUNT', label: 'Spam veya sahte hesap' },
  { value: 'OTHER', label: 'Diğer' },
];

export const REPORT_DESCRIPTION_MAX = FIELD_LIMITS.reportDescription.max;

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

/** "3 Aralık"; başka yıldaysa "3 Aralık 2025" (yıl eki maketlerde yok; Y1j onaylı). */
export function blockedDate(timestamp: string, now: number = Date.now()): string {
  const time = Date.parse(timestamp);
  if (!Number.isFinite(time)) return '';
  const date = new Date(time);
  const text = `${date.getDate()} ${MONTHS[date.getMonth()] ?? ''}`;
  return date.getFullYear() === new Date(now).getFullYear()
    ? text
    : `${text} ${date.getFullYear()}`;
}

export const BLOCKED_TEXTS = {
  title: 'Engellediklerim',
  intro: 'Engellediğin kişilerle birbirinizi göremezsiniz ve istek gönderemezsiniz.',
  since: (username: string, date: string) =>
    date ? `@${username} · ${date} tarihinde engellendi` : `@${username}`,
  report: 'Şikayet et',
  unblock: 'Engeli kaldır',
  /** Satır düğmelerinin ekran okuyucu adı (aynı adlı düğmeler ayırt edilsin). */
  reportLabel: (name: string) => `${name} için şikayet et`,
  unblockLabel: (name: string) => `${name} için engeli kaldır`,
  emptyTitle: 'Engellediğin kimse yok',
  emptyBody: 'Bir kişiyi profilinden ya da paylaşımının ⋯ menüsünden engelleyebilirsin.',
  unblockTitle: 'Engel kaldırılsın mı?',
  unblockBody: (name: string) =>
    `${name} ile arkadaşlığınız geri gelmez. Yeniden arkadaş olmak için istek göndermen gerekir.`,
  unblocked: 'Engel kaldırıldı.',
  cancel: 'Vazgeç',
  loading: 'Yükleniyor',
  offline: 'Bağlantı yok.',
  error: ERROR_CODES.INTERNAL_ERROR.message,
  retry: 'Tekrar dene',
} as const;

export const BLOCK_TEXTS = {
  menu: 'Engelle',
  title: (name: string) => `${name} engellensin mi?`,
  /** Arkadaşken; arkadaş değilken "Arkadaşlığınız kalkar," parçası yazılmaz (g6-ayarlar-4 notu). */
  bodyFriend:
    'Arkadaşlığınız kalkar, bekleyen istekler silinir. Birbirinizi göremezsiniz, istek gönderemezsiniz. Bu kişiye bildirim gitmez.',
  /** Türetme: maket kuralıyla ilk parça düşünce cümle büyük harfle başlar. */
  bodyNotFriend:
    'Bekleyen istekler silinir. Birbirinizi göremezsiniz, istek gönderemezsiniz. Bu kişiye bildirim gitmez.',
  hint: "Engeli Ayarlar > Engellediklerim'den kaldırabilirsin.",
  confirm: 'Engelle',
  cancel: 'Vazgeç',
  done: (name: string) => `${name} engellendi.`,
  notFound: 'Bu hesap artık görüntülenemiyor.',
  offline: 'Bağlantı yok.',
  retry: 'Tekrar dene',
  error: ERROR_CODES.INTERNAL_ERROR.message,
} as const;

// ---------- M-03..M-05 moderatör ekranları (g6-ayarlar-9..12; KOMBIN-MODERASYON-03) ----------

/**
 * Şikayet nedeninin Türkçe adı (M-03 satırı, M-04 şikayet satırı). M-01 listeleriyle aynı adlar
 * (sözleşme 15.1 Türkçe tablosuyla aynı kalmalı). `HARASSMENT` iki listede ortaktır:
 * paylaşım kaydında "Taciz veya zorbalık", kullanıcı kaydında "Taciz" (g6-ayarlar-9 maketi).
 */
export function reasonLabel(reason: string, targetType: 'SHARE' | 'USER'): string {
  const primary = targetType === 'SHARE' ? SHARE_REASONS : USER_REASONS;
  const secondary = targetType === 'SHARE' ? USER_REASONS : SHARE_REASONS;
  return (
    primary.find((option) => option.value === reason)?.label ??
    secondary.find((option) => option.value === reason)?.label ??
    // Bilinmeyen (yeni sunucu sürümü) neden: "Diğer".
    'Diğer'
  );
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** "11 Aralık 07:15"; başka yıldaysa "11 Aralık 2025 07:15" (yıl eki M6b ile aynı). */
export function caseDateTime(timestamp: string, now: number = Date.now()): string {
  const time = Date.parse(timestamp);
  if (!Number.isFinite(time)) return '';
  const date = new Date(time);
  return `${blockedDate(timestamp, now)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** M-05 "9 Aralık 2026, 14:20" (yıl her zaman; maket). */
export function suspendedDateTime(timestamp: string): string {
  const time = Date.parse(timestamp);
  if (!Number.isFinite(time)) return '';
  const date = new Date(time);
  return `${date.getDate()} ${MONTHS[date.getMonth()] ?? ''} ${date.getFullYear()}, ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

export const CASES_TEXTS = {
  title: 'Şikayetler',
  intro: 'En eski kayıt en üstte. Her kayıt ilk şikayetten sonraki 24 saat içinde sonuçlanmalı.',
  kindShare: 'Paylaşım',
  kindUser: 'Kullanıcı',
  /** "Paylaşım · 4 şikayet". */
  summary: (kind: string, count: number) => `${kind} · ${count} şikayet`,
  reasonCount: (label: string, count: number) => `${label} (${count})`,
  /** "3 sa 14 dk kaldı"; 1 saatten az "12 dk kaldı" (g6-ayarlar-9). */
  remaining: (hours: number, minutes: number) =>
    hours > 0 ? `${hours} sa ${minutes} dk kaldı` : `${minutes} dk kaldı`,
  /** Ekran okuyucu: "Kalan süre 3 saat 59 dakika, uyarı" (g6-ayarlar-9 notu). */
  remainingLabel: (hours: number, minutes: number, warn: boolean) =>
    `Kalan süre ${hours > 0 ? `${hours} saat ` : ''}${minutes} dakika${warn ? ', uyarı' : ''}`,
  overdue: 'Süre geçti',
  flagAutoHidden: 'Otomatik gizlendi',
  flagAboutSelf: 'Kendi hakkında',
  flagOwnReport: 'Kendi açtığın',
  flagContentDeleted: 'İçerik silindi',
  emptyTitle: 'Bekleyen şikayet yok.',
  loading: 'Şikayetler yükleniyor',
  /** Satırın ekran okuyucu ipucu. */
  openHint: 'Kaydı açar',
  dismissed: 'Şikayet reddedildi.',
  shareRemoved: 'Paylaşım kaldırıldı.',
  suspended: 'Hesap askıya alındı.',
  offline: 'Bağlantı yok.',
  retry: 'Tekrar dene',
  error: ERROR_CODES.INTERNAL_ERROR.message,
} as const;

export const CASE_TEXTS = {
  title: 'Şikayet kaydı',
  opened: 'Bu kaydı açtığın kaydedildi.',
  kindShare: 'Paylaşım şikayeti',
  kindUser: 'Kullanıcı şikayeti',
  firstReport: (date: string) => `İlk şikayet: ${date}`,
  sharedLabel: 'ŞİKAYET EDİLEN PAYLAŞIM',
  sharedAt: (date: string) => `Paylaşıldı: ${date}`,
  /** Fotoğrafın ve parça kopyalarının ekran okuyucu adları. */
  photoLabel: 'Paylaşımın fotoğrafı',
  copiesLabel: 'Paylaşımdaki parça kopyaları',
  contentDeleted: 'İçerik paylaşan tarafından silindi',
  userSharesLabel: (count: number) => `ŞİKAYET EDENE GÖRÜNEN PAYLAŞIMLAR (${count})`,
  noUserShares: 'Şikayet edene görünen paylaşım yok.',
  openShare: 'Paylaşımı aç',
  /** Açılan paylaşımı kapatan düğme (büyük görünüm satır içinde). */
  closeShare: 'Kapat',
  reportsLabel: (count: number) => `ŞİKAYETLER (${count})`,
  noDescription: 'Açıklama yok',
  /** Maket: sayı kalın ("Son 30 günde şikayet edene **7** arkadaşlık isteği gönderdi."). */
  requestsBefore: 'Son 30 günde şikayet edene ',
  requestsAfter: ' arkadaşlık isteği gönderdi.',
  decisionLabel: 'KARAR',
  dismiss: 'Şikayeti reddet',
  removeShare: 'Paylaşımı kaldır',
  suspend: 'Hesabı askıya al',
  decisionHelp: 'Her eylem kayıttaki bütün şikayetleri birlikte kapatır.',
  dismissTitle: 'Şikayet reddedilsin mi?',
  dismissBody: (count: number, autoHidden: boolean, share: boolean) =>
    share
      ? `Kayıttaki ${count} şikayet kapanır, paylaşım kalır.${
          autoHidden ? ' Otomatik gizlenen paylaşım arkadaşlarına yeniden görünür.' : ''
        }`
      : // Kullanıcı kaydında "paylaşım kalır" yerine yalnız ilk parça.
        `Kayıttaki ${count} şikayet kapanır.`,
  dismissConfirm: 'Reddet',
  removeTitle: 'Paylaşım kaldırılsın mı?',
  removeBody:
    'Fotoğraf ve parça kopyaları silinir. Paylaşan kişiye "Paylaşımın topluluk kurallarına aykırı bulunduğu için kaldırıldı." bildirimi gider. Bu işlem geri alınamaz.',
  removeConfirm: 'Kaldır',
  suspendTitle: (username: string) => `@${username} askıya alınsın mı?`,
  /** "Moderatörlük yetkisi de kalkar." cümlesi hedef moderatörse yazılır (16.2 `targetIsModerator`). */
  suspendBody: (share: boolean, targetIsModerator: boolean) =>
    `Bütün oturumları kapanır; paylaşımları, profili ve arkadaş listelerindeki yeri kimseye görünmez.${
      share ? ' Bu paylaşım askı kaldırılsa da arkadaşlarına geri dönmez.' : ''
    }${targetIsModerator ? ' Moderatörlük yetkisi de kalkar.' : ''}`,
  suspendConfirm: 'Askıya al',
  cancel: 'Vazgeç',
  /** Onay düğmesinin yükleniyor yazısı ("Gönderiliyor" kalıbı). */
  working: 'Gönderiliyor',
  caseClosed: ERROR_CODES.CASE_CLOSED.message,
  /**
   * Bağlantı koptuktan sonra "Tekrar dene" `409 CASE_CLOSED` aldı. İlk deneme sunucuya
   * ulaşıp kaydı kapatmış olabilir (16.2 sonuçlanmış kayıtta `404`; hangisi olduğu bilinemez).
   */
  caseClosedAfterRetry:
    'Bu şikayet zaten sonuçlandı. Kararın bağlantı kopmadan önce kaydedilmiş olabilir.',
  notAvailable: ERROR_CODES.ACTION_NOT_AVAILABLE.message,
  forbidden: ERROR_CODES.FORBIDDEN.message,
  backToList: 'Listeye dön',
  notFoundTitle: 'Kayıt açılamadı',
  notFoundBody: 'Bu kayıt sonuçlanmış ya da artık sana görünmüyor olabilir.',
  loading: 'Kayıt yükleniyor',
  offline: 'Bağlantı yok.',
  retry: 'Tekrar dene',
  error: ERROR_CODES.INTERNAL_ERROR.message,
} as const;

export const SUSPENDED_TEXTS = {
  title: 'Askıdaki hesaplar',
  suspendedAt: (date: string) => `Askıya alındı: ${date}`,
  /** Ad varsa o; yoksa moderatör hesabını sildiyse "silinmiş moderatör" (rev. 1.12.10), değilse "bilinmiyor". */
  suspendedBy: (username: string | null, deleted = false) =>
    `Askıya alan: ${username ? `@${username}` : deleted ? 'silinmiş moderatör' : 'bilinmiyor'}`,
  ownerOnly: 'Bu askıyı yalnız uygulama sahibi kaldırabilir.',
  unsuspend: 'Askıyı kaldır',
  /** Aynı adlı düğmeler ekran okuyucuda ayırt edilsin. */
  unsuspendLabel: (name: string) => `${name} için askıyı kaldır`,
  confirmTitle: 'Askı kaldırılsın mı?',
  confirmBody: (username: string) =>
    `@${username} yeniden giriş yapabilir; arkadaşlıkları ve paylaşımları yeniden görünür. Kurallara aykırı bulunan paylaşımı geri gelmez.`,
  done: 'Askı kaldırıldı.',
  cancel: 'Vazgeç',
  emptyTitle: 'Askıda hesap yok',
  loading: 'Askıdaki hesaplar yükleniyor',
  forbidden: ERROR_CODES.FORBIDDEN.message,
  offline: 'Bağlantı yok.',
  retry: 'Tekrar dene',
  error: ERROR_CODES.INTERNAL_ERROR.message,
} as const;

export const REPORT_TEXTS = {
  menu: 'Şikayet et',
  title: 'Şikayet et',
  close: 'Kapat',
  kindShare: 'paylaşım',
  kindUser: 'kullanıcı',
  reasonLabel: 'NEDEN ŞİKAYET EDİYORSUN?',
  /** Ekran okuyucu: radiogroup adı (bölüm başlığının cümle hâli). */
  reasonGroup: 'Neden şikayet ediyorsun?',
  descriptionLabel: 'Açıklama',
  descriptionPlaceholder: 'İsteğe bağlı',
  counter: (count: number, max: number) => `${count} / ${max}`,
  /** 500 karakter aşılınca alan altındaki hata (sunucuya gitmeden). */
  descriptionTooLong: `Açıklama en çok ${REPORT_DESCRIPTION_MAX} karakter olabilir.`,
  infoShare: 'Kimin şikayet ettiği hiç kimseye gösterilmez. Paylaşım senin akışından hemen kalkar.',
  infoUser: 'Kimin şikayet ettiği hiç kimseye gösterilmez.',
  send: 'Gönder',
  sending: 'Gönderiliyor',
  pickReason: 'Göndermek için bir neden seç.',
  doneTitle: 'Şikayetin alındı. İnceleyeceğiz.',
  doneShareBody: 'Bu paylaşım artık akışında görünmüyor.',
  alsoBlock: 'Bu kişiyi de engelle',
  ok: 'Tamam',
  alreadyReported: ERROR_CODES.ALREADY_REPORTED.message,
  limit: ERROR_CODES.REPORT_LIMIT.message,
  shareNotFound: 'Bu paylaşım silinmiş ya da artık görünmüyor olabilir.',
  userNotFound: 'Bu hesap artık görüntülenemiyor.',
  offline: 'Bağlantı yok.',
  retry: 'Tekrar dene',
  error: ERROR_CODES.INTERNAL_ERROR.message,
} as const;
