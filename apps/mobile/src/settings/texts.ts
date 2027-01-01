// G6 Ayarlar metinleri (Y-01..Y-08; `docs/tasarim/kombin/_kaynak/g6.mjs`, akis.md G6 ve 6/17).
// Maketle onaylanan metinler (karar 39) birebir; hata metinleri contract `ERROR_CODES` iletileridir.
// Maketlerde olmayan türetmeler requirements "Ek: Onaylı arayüz metinleri (Y1j)" ile onaylıdır.
import { ERROR_CODES } from '@kombin/contract';

/** Kuyrukta bekleyen varsa (maket cümleleri; yalnız paylaşım hâli türetme). */
function countedPending(uploads: number, shares: number): string | null {
  if (uploads > 0 && shares > 0) {
    return `Yüklenmeyi bekleyen ${uploads} fotoğrafın ve gönderilmeyi bekleyen ${shares} paylaşımın var. Çıkış yaparsan yüklenmeden silinir; paylaşım sonradan yapılamaz.`;
  }
  if (uploads > 0) {
    return `Yüklenmeyi bekleyen ${uploads} fotoğrafın var. Çıkış yaparsan yüklenmeden silinir.`;
  }
  if (shares > 0) {
    return `Gönderilmeyi bekleyen ${shares} paylaşımın var. Çıkış yaparsan paylaşım sonradan yapılamaz.`;
  }
  return null;
}

// Okunamayan kuyruğun adetsiz cümleleri (KOMBIN-HESAP-02 "Kuyruk okunamadıysa").
// Onaylı: karar 79, S-306.
const UNREADABLE_PENDING = {
  uploads: 'Yüklenmeyi bekleyen fotoğrafların olabilir. Çıkış yaparsan yüklenmeden silinir.',
  shares: 'Gönderilmeyi bekleyen paylaşımın olabilir. Çıkış yaparsan paylaşım sonradan yapılamaz.',
  both: 'Yüklenmeyi bekleyen fotoğrafların ve gönderilmeyi bekleyen paylaşımın olabilir. Çıkış yaparsan yüklenmeden silinir; paylaşım sonradan yapılamaz.',
} as const;

function unreadablePending(uploads: boolean, shares: boolean): string | null {
  if (uploads && shares) return UNREADABLE_PENDING.both;
  if (uploads) return UNREADABLE_PENDING.uploads;
  return shares ? UNREADABLE_PENDING.shares : null;
}

export const SETTINGS_TEXTS = {
  // Y-01
  title: 'Ayarlar',
  openSettings: 'Ayarlar',
  sectionModeration: 'MODERASYON',
  reports: 'Şikayetler',
  suspendedAccounts: 'Askıdaki hesaplar',
  sectionAccount: 'HESAP',
  displayName: 'Görünen ad',
  changePassword: 'Şifre değiştir',
  emailLabel: 'E-posta',
  usernameLabel: 'Kullanıcı adı',
  readOnly: 'Değiştirilemez',
  sectionWeather: 'HAVA VE KONUM',
  locationAndCity: 'Konum ve şehir',
  /** "Konum açık · İstanbul"; kapalı hâli türetme. */
  locationValue: (on: boolean, city: string | null) =>
    `${on ? 'Konum açık' : 'Konum kapalı'}${city ? ` · ${city}` : ''}`,
  sectionAvatar: 'AVATAR',
  avatar: 'Avatar',
  avatarNone: 'Seçilmedi',
  sectionPrivacy: 'GİZLİLİK',
  blocked: 'Engellediklerim',
  sectionLegal: 'YASAL',
  licenses: 'Açık kaynak lisansları',
  sectionSupport: 'DESTEK',
  supportLabel: 'Destek e-posta adresi',
  signOut: 'Çıkış yap',
  deleteAccount: 'Hesabımı sil',
  version: (version: string) => `Giydirio sürüm ${version}`,
  loading: 'Ayarlar yükleniyor',
  error: ERROR_CODES.INTERNAL_ERROR.message,
  offline: 'Bağlantı yok.',
  retry: 'Tekrar dene',
  /** Pasif satırların ekran okuyucu ipucu (hedef ekran sonraki sürümde). */
  comingSoon: 'Bu bölüm henüz kullanılamıyor.',
  pendingReports: (count: number) => `${count} bekleyen şikayet`,

  // Y-02
  displayNameTitle: 'Görünen ad',
  displayNameHelp: 'Arkadaşların seni bu adla görür.',
  displayNameEmpty: 'Görünen ad boş olamaz.',
  /** İstemci biçim denetimi; H-02 yardım metniyle aynı kural (`@kombin/contract` ile aynı kalmalı). */
  displayNameInvalid: "1-40 karakter. Harf, rakam, boşluk ve . ' _ - kullanılabilir.",
  clear: 'Temizle',
  save: 'Kaydet',
  saving: 'Kaydediliyor',
  displayNameChanged: 'Görünen adın değişti.',
  counter: (length: number, max: number) => `${length} / ${max}`,

  // Y-03
  currentPassword: 'Mevcut şifre',
  newPassword: 'Yeni şifre',
  passwordHelp: 'En az 8 karakter.',
  change: 'Değiştir',
  /** M2a "Gönderiliyor" ile aynı kalıp. */
  changing: 'Değiştiriliyor',
  passwordNote:
    'Şifren değişince diğer cihazlardaki oturumların kapanır, bu telefonda açık kalırsın.',
  wrongPassword: ERROR_CODES.WRONG_PASSWORD.message,
  passwordChanged: 'Şifren değişti. Diğer cihazlardaki oturumların kapandı.',

  // Y-04
  weatherTitle: 'Hava ve konum',
  sectionLocation: 'KONUM',
  useLocation: 'Konumumu kullan',
  on: 'Açık',
  off: 'Kapalı',
  locationHelp:
    "Konumun yalnız günün havası için kullanılır, yaklaşık 2 km'ye yuvarlanır, kaydedilmez ve kimliğinle eşleştirilmez.",
  locationHelpOff: ' Konum kapalıyken kayıtlı şehrin havası kullanılır.',
  sectionCity: 'KAYITLI ŞEHİR',
  cityHelp: 'Konum kapalıyken ya da alınamadığında bu şehrin havasına göre öneri alırsın.',
  noCity: 'Kayıtlı şehir yok',
  pickCity: 'Şehir seç',
  changeCity: 'Değiştir',
  deleteCity: 'Sil',
  cityDeleted: 'Kayıtlı şehir silindi.',
  permissionOff:
    'Telefonunun konum izni kapalı. Konumunu kullanabilmemiz için telefonunun ayarlarından izin ver.',
  openPhoneSettings: 'Ayarları aç',
  /** Güncel konum rızası metni bu uygulama sürümünde yok (409 / meta sürümü daha yeni). */
  consentUnavailable: 'Konum izni metni güncellendi. Konumunu kullanmak için uygulamayı güncelle.',

  // Y-06
  legalOfflineTitle: 'Bağlantı yok',
  legalOfflineBody: 'Metni okumak için internet bağlantısı gerekiyor.',
  close: 'Kapat',

  // Y-07
  signOutTitle: 'Çıkış yapılsın mı?',
  signOutBody:
    'Bu telefondaki kayıtlı veriler ve görseller silinir. Yeniden giriş yaptığında verilerin sunucudan gelir.',
  signOutOffline:
    'Bağlantı yok. Bu telefondan çıkış yapılacak; sunucudaki oturum süresi dolunca kapanır.',
  signOutBusy: 'Çıkılıyor',
  cancel: 'Vazgeç',
  /** `null` sayı: o kuyruk okunamadı. İki cümle gerekirse önce adetli olan yazılır. */
  pendingWarning: (uploads: number | null, shares: number | null): string | null => {
    const sentences = [
      countedPending(uploads ?? 0, shares ?? 0),
      unreadablePending(uploads === null, shares === null),
    ].filter((sentence) => sentence !== null);
    return sentences.length > 0 ? sentences.join(' ') : null;
  },

  // Y-08
  deleteTitle: 'Hesabımı sil',
  deleteWarningStrong: 'Bu işlem geri alınamaz.',
  deleteWarningRest: ' Hesabın ve aşağıdaki bütün verilerin sunucudan kalıcı olarak silinir.',
  deleteListLabel: 'SİLİNECEKLER',
  deleteList: [
    'Gardırobun ve bütün parça fotoğrafların',
    'Giydiklerim, Beğendiğim kombinler, öneri geri bildirimlerin ve sana gösterilen kombinlerin kaydı',
    'Paylaşımların, parça kopyaları ve verdiğin beğeniler',
    'Arkadaşlıkların, gönderdiğin ve aldığın arkadaşlık istekleri',
    'Engellediklerin ve şikayet ettiğin için gizlenen paylaşımların kaydı',
    'Bildirimlerin, ayarların ve tercihlerin (kayıtlı şehir, son seçilen aktivite, avatar)',
    'Sözleşme kabul ve konum rızası kayıtların',
    'E-posta adresin, şifren ve yaş kontrolü kaydın',
  ] as readonly string[],
  /** KOMBIN-HESAP-05 dört cümle; oturumsuz formda (kullanıcı adı bilinmez) parantez yok (W-04 gibi). */
  deleteKept: (username: string | null) =>
    `Kullanıcı adın${username ? ` (@${username})` : ''} başkası alamasın diye saklanır. Yaptığın şikayetler adsız kalır. Hakkındaki şikayet kayıtları kilitli kullanıcı adıyla kalır. Silinen veriler yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir.`,
  identifierLabel: 'E-posta veya kullanıcı adı',
  passwordLabel: 'Şifre',
  /** Oturumsuz formda bekleyen iş uyarısı (karar 78): kuyruk başka hesabın olabilir, adet yazılmaz. */
  deletePendingSignedOut:
    'Bu telefonda gönderilmeyi bekleyen fotoğraf veya paylaşım var. Hesabını silersen, başka bir hesaba ait olsalar da hepsi gönderilmeden silinir.',
  suspendedWarning: 'Hesabın askıdayken silinirse aynı e-postayla 1 yıl yeni hesap açılamaz.',
  deleteConfirm: 'Hesabımın ve bütün verilerimin kalıcı olarak silineceğini anladım.',
  deleteButton: 'Hesabımı kalıcı olarak sil',
  deleteBusy: 'Siliniyor',
  deleteReason: 'Silmek için şifreni yaz ve onay kutusunu işaretle.',
  /** Oturumsuz formda tanımlayıcı da gerekir. */
  deleteReasonIdentifier:
    'Silmek için e-posta adresini veya kullanıcı adını ve şifreni yaz, onay kutusunu işaretle.',
  invalidCredentials: ERROR_CODES.INVALID_CREDENTIALS.message,
  loginLocked: ERROR_CODES.LOGIN_LOCKED.message,
  rateLimited: ERROR_CODES.RATE_LIMITED.message,
  accountDeleted:
    'Hesabın ve verilerin silindi. Yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir.',
} as const;
