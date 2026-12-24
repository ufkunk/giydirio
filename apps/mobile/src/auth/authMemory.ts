// Hesap akışlarının YALNIZ BELLEKTE tutulan durumu (KOMBIN-HESAP-01 "Kod ekranında şifre",
// sözleşme 5.2 "İstemci", akis.md H-03 (a)-(c), yönetici kararı Ö-2).
//
// Şifre bu modülün dışına çıkmaz: diske, güvenli depoya, AsyncStorage'a, sorgu önbelleğine,
// gezinme parametrelerine ve loglara yazılmaz. Uygulama kapanınca kaybolur; bu bilerek böyledir
// (yeniden açılışta H-03 şifreyi boş alanla sorar, hâl (b)).
//
// Buradaki diğer bilgiler (sıfırlama challenge'ı, giriş ekranına dönüş bilgisi, kayıt isteği
// kimliği) de yalnız bellektedir.

/** H-03 şifre alanının kaynağı: (a) kayıt formu, (c) giriş formu. Yoksa hâl (b). */
export type PasswordSource = 'register' | 'login';

interface MemoryState {
  password: { value: string; source: PasswordSource } | null;
  reset: { email: string; challengeId: string; resendAvailableAt: string } | null;
  /** H-06 başarısından sonra H-01'de gösterilecek kutu ve tanımlayıcı. */
  loginNotice: { kind: 'passwordChanged'; identifier: string } | null;
  /** H-05 e-posta alanına taşınacak değer. */
  resetEmailDraft: string;
  /** Kayıt isteğinin `Idempotency-Key`'i ve gönderilen form (sözleşme 5.1 "Yeniden deneme"). */
  registerAttempt: { body: string; key: string } | null;
  /** Giriş sonrası açılacak sekme (doğrulamadan sonra Gardırop, KOMBIN-HESAP-01). */
  landingTab: string | null;
}

const initial = (): MemoryState => ({
  password: null,
  reset: null,
  loginNotice: null,
  resetEmailDraft: '',
  registerAttempt: null,
  landingTab: null,
});

let memory: MemoryState = initial();

export function rememberPassword(value: string, source: PasswordSource): void {
  memory.password = value === '' ? null : { value, source };
}

export function getRememberedPassword(): { value: string; source: PasswordSource } | null {
  return memory.password;
}

export function forgetPassword(): void {
  memory.password = null;
}

export function setResetChallenge(value: MemoryState['reset']): void {
  memory.reset = value;
}

export function getResetChallenge(): MemoryState['reset'] {
  return memory.reset;
}

export function setLoginNotice(value: MemoryState['loginNotice']): void {
  memory.loginNotice = value;
}

/** Bir kez okunur. */
export function takeLoginNotice(): MemoryState['loginNotice'] {
  const value = memory.loginNotice;
  memory.loginNotice = null;
  return value;
}

export function setResetEmailDraft(value: string): void {
  memory.resetEmailDraft = value;
}

export function getResetEmailDraft(): string {
  return memory.resetEmailDraft;
}

export function getRegisterAttempt(): MemoryState['registerAttempt'] {
  return memory.registerAttempt;
}

export function setRegisterAttempt(value: MemoryState['registerAttempt']): void {
  memory.registerAttempt = value;
}

export function setLandingTab(tab: string | null): void {
  memory.landingTab = tab;
}

/** Bir kez okunur (sekmeler açılırken). */
export function takeLandingTab(): string | null {
  const value = memory.landingTab;
  memory.landingTab = null;
  return value;
}

/** Çıkış, başarılı giriş/doğrulama: hesap akışının bütün bellek durumu silinir. */
export function clearAuthMemory(): void {
  memory = initial();
}

/** Yalnız testler için. */
export function resetAuthMemoryForTests(): void {
  memory = initial();
}
