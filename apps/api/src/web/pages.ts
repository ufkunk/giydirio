// Web sayfalarının gövdeleri (onaylı G6 maketleri `g6-web-*.html`; metinler akis.md W-01..W-05).
// W-04 (hesap silme) K8'de eklendi (`g6-web-3.html`).
import { ERROR_CODES } from '@kombin/contract';
import { esc, field, LEGAL_LINKS } from './html.ts';

export const RESET_PATH = '/sifre-sifirla';
export const RESET_CODE_PATH = '/sifre-sifirla/kod';
export const DELETE_PATH = '/hesap/sil';

/**
 * W-04 silinecekler listesi (KOMBIN-HESAP-05, 8 madde; Y-08 ile aynı) ve istisna paragrafı. Web
 * sayfasında kullanıcı adı bilinmediği için ilk cümle "(@kullanıcı_adı)" olmadan yazılır (rev. 16.9.5).
 */
export const DELETE_TEXTS = {
  items: [
    'Gardırobun ve bütün parça fotoğrafların',
    'Giydiklerim, Beğendiğim kombinler, öneri geri bildirimlerin ve sana gösterilen kombinlerin kaydı',
    'Paylaşımların, parça kopyaları ve verdiğin beğeniler',
    'Arkadaşlıkların, gönderdiğin ve aldığın arkadaşlık istekleri',
    'Engellediklerin ve şikayet ettiğin için gizlenen paylaşımların kaydı',
    'Bildirimlerin, ayarların ve tercihlerin (kayıtlı şehir, son seçilen aktivite, avatar)',
    'Sözleşme kabul ve konum rızası kayıtların',
    'E-posta adresin, şifren ve yaş kontrolü kaydın',
  ],
  exceptions:
    'Kullanıcı adın başkası alamasın diye saklanır. Yaptığın şikayetler adsız kalır. Hakkındaki şikayet kayıtları kilitli kullanıcı adıyla kalır. Silinen veriler yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir.',
  unverified: 'E-postanı doğrulamadığın hesap yaklaşık 24 saat içinde kendiliğinden silinir.',
  suspendedWarning: 'Hesabın askıdayken silinirse aynı e-postayla 1 yıl yeni hesap açılamaz.',
  confirmLabel: 'Hesabımın ve bütün verilerimin kalıcı olarak silineceğini anladım.',
  confirmRequired: 'Silmek için bu kutuyu işaretle.',
  done: 'Hesabın ve verilerin silindi. Yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir.',
} as const;

export interface DeleteFormValues {
  identifier?: string;
  identifierError?: string;
  passwordError?: string;
  confirmError?: boolean;
  /** `401` kutusu (kutu işaretli, bilgiler hatalı; doğrulanmamış hesapta doğru şifrede de). */
  credentialsError?: boolean;
}

/** W-04 form sayfası. Şifre değeri HTML'e geri yazılmaz; tanımlayıcı korunur. */
export function deleteAccountBody(v: DeleteFormValues = {}): string {
  const items = DELETE_TEXTS.items.map((item) => `<li>${esc(item)}</li>`).join('');
  const confirmAttrs = v.confirmError ? ' aria-invalid="true" aria-describedby="confirm-e"' : '';
  return (
    '<h1>Hesabımı sil</h1>' +
    '<div class="w-box w-box-err"><b>Bu işlem geri alınamaz.</b>Hesabın ve aşağıdaki bütün verilerin sunucudan kalıcı olarak silinir.</div>' +
    `<ul>${items}</ul>` +
    `<p class="w-lead">${esc(DELETE_TEXTS.exceptions)}</p>` +
    `<div class="w-box w-box-info">${esc(DELETE_TEXTS.unverified)}</div>` +
    `<div class="w-box w-box-warn">${esc(DELETE_TEXTS.suspendedWarning)}</div>` +
    (v.credentialsError
      ? `<div class="w-box w-box-err">${esc(ERROR_CODES.INVALID_CREDENTIALS.message)}</div>`
      : '') +
    `<form class="w-form" method="post" action="${DELETE_PATH}">` +
    field({
      id: 'identifier',
      name: 'identifier',
      label: 'E-posta veya kullanıcı adı',
      type: 'text',
      value: v.identifier ?? '',
      autocomplete: 'username',
      ...(v.identifierError ? { error: v.identifierError } : {}),
    }) +
    field({
      id: 'password',
      name: 'password',
      label: 'Şifre',
      type: 'password',
      autocomplete: 'current-password',
      ...(v.passwordError ? { error: v.passwordError } : {}),
    }) +
    `<p class="w-f-link">Şifreni mi unuttun? <a href="${RESET_PATH}">Şifreni sıfırla</a></p>` +
    `<label class="w-chk"><input type="checkbox" name="confirm"${confirmAttrs}><span>${esc(DELETE_TEXTS.confirmLabel)}</span></label>` +
    (v.confirmError
      ? `<span class="w-err" id="confirm-e">${esc(DELETE_TEXTS.confirmRequired)}</span>`
      : '') +
    '<button class="w-btn d" type="submit">Hesabımı kalıcı olarak sil</button></form>'
  );
}

/** W-04 başarı sayfası. */
export function deleteDoneBody(): string {
  return (
    '<h1>Hesabın silindi</h1>' +
    `<div class="w-box w-box-ok">${esc(DELETE_TEXTS.done)}</div>` +
    '<p><a href="/">Ana sayfaya dön</a></p>'
  );
}

/** W-01 ana sayfa. */
export function homeBody(): string {
  const legal = LEGAL_LINKS.map((l) => `<li><a href="${l.href}">${esc(l.label)}</a></li>`).join('');
  return (
    '<p class="w-lead w-top">Gardırobunu yükle, havaya göre kombin önerisi al, arkadaşlarınla paylaş.</p>' +
    '<p class="w-lead">Giydirio bir telefon uygulamasıdır. Bu sayfalardan hesabınla ilgili işlemleri yapabilir ve yasal metinleri okuyabilirsin.</p>' +
    '<div class="w-sec">Hesap</div><ul class="w-list">' +
    `<li><a href="${RESET_PATH}">Şifremi unuttum</a></li>` +
    `<li><a href="${DELETE_PATH}" class="d">Hesabımı sil</a></li></ul>` +
    `<div class="w-sec">Yasal metinler</div><ul class="w-list">${legal}</ul>`
  );
}

/** W-03 1. adım: e-posta. */
export function resetStep1Body(values: { email?: string; emailError?: string } = {}): string {
  return (
    '<h1>Şifreni sıfırla</h1>' +
    '<p class="w-lead">Hesabının e-posta adresini yaz. Adres kayıtlıysa sıfırlama kodu göndereceğiz.</p>' +
    `<form class="w-form" method="post" action="${RESET_PATH}">` +
    field({
      id: 'email',
      name: 'email',
      label: 'E-posta',
      type: 'email',
      value: values.email ?? '',
      autocomplete: 'email',
      ...(values.emailError ? { error: values.emailError } : {}),
    }) +
    '<button class="w-btn" type="submit">Kod gönder</button></form>'
  );
}

export type ResetCodeError = 'INVALID_CODE' | 'CODE_EXPIRED' | 'CODE_LOCKED';

/** Kod hataları 3. bölümdeki metinlerle; "Yeni kod iste." 1. adıma bağlantıdır. */
function codeErrorBox(code: ResetCodeError): string {
  const message = esc(ERROR_CODES[code].message);
  const linked = message.replace('Yeni kod iste.', `<a href="${RESET_PATH}">Yeni kod iste.</a>`);
  return `<div class="w-box w-box-err">${linked}</div>`;
}

export interface ResetStep2Values {
  challengeId: string;
  email: string;
  code?: string;
  codeError?: ResetCodeError;
  passwordError?: string;
  repeatError?: string;
}

/** W-03 2. adım: kod + yeni şifre. Şifre değerleri HTML'e geri yazılmaz. */
export function resetStep2Body(v: ResetStep2Values): string {
  return (
    '<h1>Yeni şifreni belirle</h1>' +
    '<div class="w-box w-box-info">Bu adres kayıtlıysa sıfırlama kodu gönderdik.</div>' +
    `<p class="w-meta w-tight">E-posta: <b>${esc(v.email)}</b></p>` +
    (v.codeError ? codeErrorBox(v.codeError) : '') +
    `<form class="w-form" method="post" action="${RESET_CODE_PATH}">` +
    `<input type="hidden" name="challengeId" value="${esc(v.challengeId)}">` +
    `<input type="hidden" name="email" value="${esc(v.email)}">` +
    field({
      id: 'code',
      name: 'code',
      label: 'Kod',
      type: 'text',
      value: v.code ?? '',
      autocomplete: 'one-time-code',
      extra: 'inputmode="numeric" minlength="6" maxlength="6"',
      help: '6 haneli kod, 1 saat geçerli.',
    }) +
    field({
      id: 'password',
      name: 'password',
      label: 'Yeni şifre',
      type: 'password',
      autocomplete: 'new-password',
      extra: 'minlength="8"',
      help: 'En az 8 karakter.',
      ...(v.passwordError ? { error: v.passwordError } : {}),
    }) +
    field({
      id: 'passwordRepeat',
      name: 'passwordRepeat',
      label: 'Yeni şifre (tekrar)',
      type: 'password',
      autocomplete: 'new-password',
      extra: 'minlength="8"',
      ...(v.repeatError ? { error: v.repeatError } : {}),
    }) +
    '<button class="w-btn" type="submit">Şifreyi değiştir</button></form>' +
    `<p class="w-after">Kod gelmedi mi? <a href="${RESET_PATH}">Yeni kod iste</a></p>`
  );
}

export function resetDoneBody(): string {
  return (
    '<h1>Şifreni sıfırla</h1>' +
    '<div class="w-box w-box-ok">Şifren değişti. Uygulamada yeni şifrenle giriş yap.</div>' +
    '<p><a href="/">Ana sayfaya dön</a></p>'
  );
}

/** W-05 404. */
export function notFoundBody(): string {
  return (
    '<p class="w-big" aria-hidden="true">404</p><h1>Sayfa bulunamadı</h1>' +
    '<p class="w-lead">Aradığın sayfa taşınmış ya da hiç olmamış olabilir.</p>' +
    '<p><a href="/">Ana sayfaya dön</a></p>'
  );
}

/** W-05 403 (başka siteden gönderilen form). */
export function originRejectedBody(): string {
  return (
    '<p class="w-big" aria-hidden="true">403</p><h1>İşlem yapılmadı</h1>' +
    '<p class="w-lead">Bu form başka bir siteden gönderildi. Güvenliğin için işlem yapılmadı. Formu bu sitedeki sayfadan yeniden doldur.</p>' +
    '<p><a href="/">Ana sayfaya dön</a></p>'
  );
}

/** W-05 429: sebebe göre iki metin (3. bölümdeki hata metinleri); sayaç yazılmaz. */
export function rateLimitedBody(code: 'RATE_LIMITED' | 'LOGIN_LOCKED'): string {
  return (
    '<p class="w-big" aria-hidden="true">429</p><h1>Biraz bekle</h1>' +
    `<div class="w-box w-box-err">${esc(ERROR_CODES[code].message)}</div>` +
    '<p><a href="/">Ana sayfaya dön</a></p>'
  );
}

/** Beklenmeyen hata (maket dışı; W-05 iskeletiyle). */
export function errorBody(status: number): string {
  const server = status >= 500;
  return (
    `<p class="w-big" aria-hidden="true">${status}</p>` +
    `<h1>${server ? 'Bir şeyler ters gitti' : 'İstek işlenemedi'}</h1>` +
    `<p class="w-lead">${
      server
        ? esc(ERROR_CODES.INTERNAL_ERROR.message)
        : 'Formu bu sitedeki sayfadan yeniden doldur.'
    }</p>` +
    '<p><a href="/">Ana sayfaya dön</a></p>'
  );
}
