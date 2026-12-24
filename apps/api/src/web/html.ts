// Web sayfalarının HTML yardımcıları (sözleşme 18 "Şablon iskeleti"; onaylı G6 maketleri). Satır içi
// stil yoktur (`style=` / `<style>`; CSP `style-src 'self'`); görünüm yalnız `kombin.css` sınıflarıyla.

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** HTML metin ve öznitelik kaçışı. Kullanıcıdan gelen her değer bundan geçer. */
export function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);
}

/** Satır içi logo (W-01..W-05 üst çubuğu); renkler CSS sınıflarından gelir. */
const LOGO_PATHS =
  '<circle cx="15" cy="45" r="15"/><path d="M30 30 V67 A14 14 0 0 1 16 81 H11"/><path d="M44 31 V60"/>' +
  '<path d="M58 30 L72 60"/><path d="M86 30 L65 81"/><circle cx="113" cy="45" r="15"/>' +
  '<path d="M128 8 V60"/><path d="M142 31 V60"/><path d="M156 31 V60"/>' +
  '<path d="M156 45 A15 15 0 0 1 171 30 H172"/><path d="M186 31 V60"/><circle cx="215" cy="45" r="15"/>';
const LOGO_DOTS =
  '<circle cx="44" cy="17" r="5.2"/><circle cx="142" cy="17" r="5.2"/><circle cx="186" cy="17" r="5.2"/>';

const HEADER =
  '<header class="w-head"><a href="/" aria-label="Giydirio ana sayfa">' +
  '<svg class="w-logo" viewBox="-8 0 246 92" width="64" height="24" role="img" aria-label="Giydirio">' +
  `<g class="w-logo-s" fill="none" stroke-width="7.4" stroke-linecap="round" stroke-linejoin="round">${LOGO_PATHS}</g>` +
  `<g class="w-logo-n">${LOGO_DOTS}</g></svg></a></header>`;

/** Dört yasal metin bağlantısı (altbilgi ve W-01). */
export const LEGAL_LINKS: readonly { href: string; label: string }[] = [
  { href: '/yasal/kullanici-sozlesmesi', label: 'Kullanıcı sözleşmesi' },
  { href: '/yasal/topluluk-kurallari', label: 'Topluluk kuralları' },
  { href: '/yasal/gizlilik', label: 'Gizlilik politikası' },
  { href: '/yasal/kvkk', label: 'KVKK aydınlatma metni' },
];

function footer(supportEmail: string, wide: boolean): string {
  const links = LEGAL_LINKS.map((l) => `<a href="${l.href}">${esc(l.label)}</a>`).join('');
  const mail = esc(supportEmail);
  return (
    `<footer class="w-foot${wide ? ' metin' : ''}"><div><nav aria-label="Yasal metinler">${links}</nav>` +
    `<p>Destek: <a href="mailto:${mail}">${mail}</a></p></div></footer>`
  );
}

export interface PageOptions {
  /** `<title>` başı; sonuna " – Giydirio" eklenir (karar 30). */
  title: string;
  body: string;
  supportEmail: string;
  /** W-02 yasal metin sayfaları: `main` ve `footer` `metin` sınıfını da taşır. */
  wide?: boolean;
}

export function renderPage(options: PageOptions): string {
  const wide = options.wide === true;
  return (
    '<!doctype html>\n<html lang="tr"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${esc(options.title)} – Giydirio</title>` +
    '<link rel="stylesheet" href="/static/kombin.css"></head>' +
    `<body class="web">${HEADER}<main class="w-main${wide ? ' metin' : ''}">${options.body}</main>` +
    `${footer(options.supportEmail, wide)}</body></html>\n`
  );
}

export interface FieldOptions {
  id: string;
  name: string;
  label: string;
  type: 'email' | 'text' | 'password';
  value?: string;
  autocomplete?: string;
  /** Ek öznitelikler (ör. `inputmode="numeric" minlength="6"`); sabit metin, kullanıcı değeri değil. */
  extra?: string;
  help?: string;
  error?: string;
}

/** Form alanı: alan hatası `span.w-err` olarak alanın altında, yardımın yerine (18 "Alan hatası"). */
export function field(o: FieldOptions): string {
  const attrs = [
    `class="w-in"`,
    `id="${o.id}"`,
    `name="${o.name}"`,
    `type="${o.type}"`,
    `value="${esc(o.value ?? '')}"`,
    'required',
    o.autocomplete ? `autocomplete="${o.autocomplete}"` : '',
    o.extra ?? '',
    o.error ? `aria-invalid="true" aria-describedby="${o.id}-e"` : '',
  ]
    .filter((a) => a !== '')
    .join(' ');
  const below = o.error
    ? `<span class="w-err" id="${o.id}-e">${esc(o.error)}</span>`
    : o.help
      ? `<span class="w-help">${esc(o.help)}</span>`
      : '';
  return `<div class="w-f"><label for="${o.id}">${esc(o.label)}</label><input ${attrs}>${below}</div>`;
}
