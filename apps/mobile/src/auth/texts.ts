// Hesap ekranlarının metinleri (G2 maketleri `_kaynak/g2.mjs`, akis.md G2, gereksinim KOMBIN-HESAP-01..03,
// sözleşme bölüm 3). Hata metinleri contract'taki `ERROR_CODES` iletileriyle birebirdir; istemciye
// özgü olanlar (H-03 "Kod veya şifre hatalı.") tasarım/gereksinim kaynağıyla yazılıdır.
// Maketlerde taslak olan metinler requirements "Ek: Onaylı arayüz metinleri (Y1j)" ile onaylıdır.
import { ERROR_CODES } from '@kombin/contract';

export const T = {
  // H-01
  loginTitle: 'Giriş yap',
  /** g2-hesap-1. */
  tagline: 'Gardırobunu yükle, havaya göre kombin önerisi al, arkadaşlarınla paylaş.',
  identifierLabel: 'E-posta veya kullanıcı adı',
  identifierPlaceholder: 'ornek@eposta.com',
  passwordLabel: 'Şifre',
  forgotPassword: 'Şifremi unuttum',
  loginButton: 'Giriş yap',
  /** g2-hesap-1. */
  loginBusy: 'Giriş yapılıyor',
  resendPrompt: 'Kodu girmedin mi?',
  resendLink: 'Kodu yeniden gönder',
  noAccount: 'Hesabın yok mu?',
  registerLink: 'Kayıt ol',
  sessionExpired: ERROR_CODES.UNAUTHORIZED.message,
  /** Silinme uyarısı (h1-uyari; KOMBIN-HESAP-02, karar 76 ve 77, S-304): (a), (b), (c), (d). */
  unsentPhotos: (days: number) =>
    `Gönderilmemiş fotoğrafların var. ${days} gün içinde aynı hesapla giriş yapmazsan silinir.`,
  unsentPhotosLastDay:
    'Gönderilmemiş fotoğrafların 24 saat içinde silinecek. Şimdi aynı hesapla giriş yap.',
  unsentShare: 'Gönderilmemiş paylaşımın 24 saat içinde silinecek. Şimdi aynı hesapla giriş yap.',
  unsentBoth: (days: number) =>
    `Gönderilmemiş paylaşımın 24 saat, fotoğrafların ${days} gün içinde silinecek. Aynı hesapla giriş yap.`,
  passwordChanged: 'Şifren değişti. Yeni şifrenle giriş yap.',
  invalidCredentials: ERROR_CODES.INVALID_CREDENTIALS.message,
  loginLocked: ERROR_CODES.LOGIN_LOCKED.message,
  rateLimited: ERROR_CODES.RATE_LIMITED.message,
  offline: 'Bağlantı yok.',
  retry: 'Tekrar dene',
  genericError: ERROR_CODES.INTERNAL_ERROR.message,
  validationError: ERROR_CODES.VALIDATION_ERROR.message,
  /** H-04/H-05 e-posta alanının altındaki hata (Y1j; web W-03 `WEB_TEXTS.emailInvalid` ile aynı). */
  emailInvalid: 'Geçerli bir e-posta adresi yaz.',
  showPassword: 'Şifreyi göster',
  hidePassword: 'Şifreyi gizle',
  back: 'Geri',

  // H-02
  registerTitle: 'Kayıt ol',
  emailLabel: 'E-posta',
  /** g2-hesap-2. */
  emailHelp: 'Doğrulama kodu bu adrese gelir.',
  usernameLabel: 'Kullanıcı adı',
  usernameHelp: '3-20 karakter. Yalnız İngilizce harf, rakam ve alt çizgi (_).',
  displayNameLabel: 'Görünen ad',
  displayNameHelp: '1-40 karakter. Arkadaşların bu adı görür.',
  passwordHelp: 'En az 8 karakter.',
  birthDateLabel: 'Doğum tarihi',
  birthDatePlaceholder: 'GG.AA.YYYY',
  pickDate: 'Tarih seç',
  legalConsent: 'Kullanıcı sözleşmesini ve Topluluk kurallarını okudum, kabul ediyorum.',
  termsLink: 'Kullanıcı sözleşmesini',
  guidelinesLink: 'Topluluk kurallarını',
  /** g2-hesap-2. */
  privacyBefore: 'Kişisel verilerinin nasıl işlendiğini ',
  kvkkLink: 'KVKK aydınlatma metninde',
  privacyMiddle: ' ve ',
  privacyLink: 'Gizlilik politikasında',
  privacyAfter: ' okuyabilirsin.',
  /** g2-hesap-2. */
  consentRequired: 'Devam etmek için kutuyu işaretle.',
  registerBusy: 'Gönderiliyor',
  haveAccount: 'Hesabın var mı?',
  loginLink: 'Giriş yap',
  registrationClosed: ERROR_CODES.REGISTRATION_UNAVAILABLE.message,
  usernameTaken: ERROR_CODES.USERNAME_TAKEN.message,
  bannedContent: ERROR_CODES.BANNED_CONTENT.message,
  ageRestricted: ERROR_CODES.AGE_RESTRICTED.message,
  legalVersionMismatch: ERROR_CODES.LEGAL_VERSION_MISMATCH.message,
  networkBlocked: ERROR_CODES.REGISTRATION_NETWORK_BLOCKED.message,
  datePickerTitle: 'Doğum tarihi',
  cancel: 'Vazgeç',
  done: 'Tamam',
  day: 'Gün',
  month: 'Ay',
  year: 'Yıl',

  // H-03
  verifyTitle: 'E-posta doğrulama',
  sentAfterRegister: 'Doğrulama kodunu e-postana gönderdik.',
  sentNeutral: 'Bu adresle doğrulanmamış bir hesap varsa kodu gönderdik.',
  /** g2-hesap-4, g2-hesap-12. */
  codeInstructionBefore: ' adresine gelen 6 haneli kodu ',
  codeInstructionPassword: 've kayıt olurken belirlediğin şifreni ',
  codeInstructionAfter: 'yaz. Kod 15 dakika geçerli.',
  codeLabel: 'Doğrulama kodu',
  codeGroupLabel: '6 haneli kod',
  /** g2-hesap-12. */
  passwordReason: 'Hesabı senin açtığını bilmemiz için soruyoruz.',
  verifyButton: 'Doğrula',
  /** g2-hesap-5. */
  verifyBusy: 'Doğrulanıyor',
  resendCountdown: (label: string) => `Kodu yeniden gönder: ${label}`,
  codeOrPasswordWrong: 'Kod veya şifre hatalı.',
  codeExpired: ERROR_CODES.CODE_EXPIRED.message,
  codeLocked: ERROR_CODES.CODE_LOCKED.message,

  // H-04
  resendTitle: 'Kodu yeniden gönder',
  /** g2-hesap-6. */
  resendIntro: 'Kayıt olurken e-postana gelen kodu girmediysen adresini yaz, yeni kod gönderelim.',
  sendCode: 'Kodu gönder',

  // H-05
  forgotTitle: 'Şifremi unuttum',
  /** g2-hesap-6. */
  forgotIntro: 'Hesabının e-posta adresini yaz. Yeni şifre belirlemen için bir kod gönderelim.',
  sendResetCode: 'Kod gönder',

  // H-06
  newPasswordTitle: 'Yeni şifre',
  resetSent: 'Bu adres kayıtlıysa sıfırlama kodu gönderdik.',
  /** g2-hesap-7. */
  resetValidity: 'Kod 1 saat geçerli.',
  resetCodeLabel: 'Sıfırlama kodu',
  newPasswordLabel: 'Yeni şifre',
  changePassword: 'Şifreyi değiştir',
  invalidCode: ERROR_CODES.INVALID_CODE.message,
  sending: 'Gönderiliyor',
} as const;

export const MONTH_NAMES = [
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
] as const;

/** Sayaç biçimi: "0:42". */
export function formatCountdown(seconds: number): string {
  const total = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}
