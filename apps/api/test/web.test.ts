// Web sayfaları (sözleşme 18; W-01, W-02, W-03 1. adım, W-05) veritabanısız: başlıklar, şablon
// iskeleti, sınıfların kombin.css'te tanımlı olması, satır içi stil yokluğu, 404/403/429 sayfaları.
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEGAL_DOCUMENT_PATHS } from '../src/legal/documents.ts';
import { renderLegalMarkdown } from '../src/web/legal-loader.ts';
import { WEB_CSP } from '../src/web/routes.ts';
import { buildTestApp } from './helpers.ts';

const CSS = readFileSync(new URL('../src/web/static/kombin.css', import.meta.url), 'utf8');
const DESIGN_CSS = new URL('../../../../docs/tasarim/kombin/web/kombin.css', import.meta.url);
const CSS_CLASSES = new Set([...CSS.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]!));

const PAGES = ['/', ...Object.values(LEGAL_DOCUMENT_PATHS), '/sifre-sifirla', '/hesap/sil'];

function classesOf(html: string): string[] {
  return [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/).filter(Boolean));
}

function count(html: string, pattern: RegExp): number {
  return [...html.matchAll(pattern)].length;
}

describe('web sayfaları (18)', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildTestApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it('kombin.css tasarımdaki dosyanın birebir kopyası (varsa)', () => {
    let design: string | null;
    try {
      design = readFileSync(DESIGN_CSS, 'utf8');
    } catch {
      design = null; // Kombin deposu Tomodachi dışında klonlanmışsa tasarım klasörü yoktur.
    }
    if (design !== null) expect(CSS).toBe(design);
  });

  it.each(PAGES)(
    '%s: başlıklar, iskelet, tek stil dosyası, satır içi stil yok, sınıflar CSS’te',
    async (url) => {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(res.headers['content-security-policy']).toBe(WEB_CSP);
      expect(res.headers['referrer-policy']).toBe('same-origin');
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.headers['set-cookie']).toBeUndefined();
      const legal = url.startsWith('/yasal/');
      expect(res.headers['cache-control']).toBe(legal ? 'public, max-age=3600' : 'no-store');

      const html = res.body;
      expect(html).toMatch(/^<!doctype html>\n<html lang="tr">/);
      expect(html).not.toMatch(/style=/);
      expect(html).not.toMatch(/<style/);
      expect(html).not.toMatch(/<script/);
      expect(count(html, /<link rel="stylesheet" href="\/static\/kombin\.css">/g)).toBe(1);
      expect(count(html, /<link /g)).toBe(1);
      expect(html).toMatch(/<title>[^<]+ – Giydirio<\/title>/);
      expect(html).toMatch(/<body class="web">/);
      expect(html).toMatch(
        /<header class="w-head"><a href="\/" aria-label="Giydirio ana sayfa"><svg class="w-logo" viewBox="-8 0 246 92" width="64" height="24"/,
      );
      expect(count(html, /<main class="w-main( metin)?">/g)).toBe(1);
      expect(count(html, /<footer class="w-foot( metin)?">/g)).toBe(1);
      expect(html.includes('<main class="w-main metin">')).toBe(legal);
      expect(html.includes('<footer class="w-foot metin">')).toBe(legal);
      expect(html).toContain('Destek: <a href="mailto:destek@kombin.test">destek@kombin.test</a>');
      for (const cls of classesOf(html)) expect(CSS_CLASSES.has(cls), cls).toBe(true);
    },
  );

  it('W-01 bağlantıları; W-02 sürüm/tarih, taslak kutusu ve topluluk kurallarının zorunlu cümleleri', async () => {
    const home = (await app.inject({ method: 'GET', url: '/' })).body;
    for (const href of ['/sifre-sifirla', '/hesap/sil', ...Object.values(LEGAL_DOCUMENT_PATHS)]) {
      expect(home).toContain(`href="${href}"`);
    }
    const rules = (await app.inject({ method: 'GET', url: '/yasal/topluluk-kurallari' })).body;
    expect(rules).toContain('<h1>Topluluk kuralları</h1>');
    expect(rules).toMatch(/<p class="w-meta">Sürüm 1 · Yayın tarihi: 14 Aralık 2026<\/p>/);
    expect(rules).toContain('<div class="w-box w-box-warn">');
    expect(rules).toContain(
      'Uygunsuz içeriğe ve diğer kullanıcıları taciz edenlere hiçbir şekilde tolerans gösterilmez.',
    );
    expect(rules).toContain(
      '3 farklı kişinin şikayet ettiği paylaşım, moderatör inceleyene kadar arkadaşlarından gizlenir.',
    );
    expect(rules).toContain('destek@kombin.test');
    expect(rules).not.toContain('{{SUPPORT_EMAIL}}');
  });

  it('GET /static/kombin.css: text/css, bir gün önbellek', async () => {
    const res = await app.inject({ method: 'GET', url: '/static/kombin.css' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/css; charset=utf-8');
    expect(res.headers['cache-control']).toBe('public, max-age=86400');
    expect(res.body).toBe(CSS);
  });

  it('bilinmeyen yol 404 W-05 sayfası; /api altında JSON 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/yok-boyle-sayfa' });
    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.body).toContain('<h1>Sayfa bulunamadı</h1>');
    expect(res.body).not.toMatch(/style=/);
    const api = await app.inject({ method: 'GET', url: '/api/v1/yok' });
    expect(api.statusCode).toBe(404);
    expect(api.json().error.code).toBe('NOT_FOUND');
  });

  it('W-04: 8 madde, istisna paragrafı (parantezli ad yok), doğrulanmamış ve askı metinleri', async () => {
    const html = (await app.inject({ method: 'GET', url: '/hesap/sil' })).body;
    expect(count(html, /<li>/g)).toBe(8);
    expect(html).toContain('Kullanıcı adın başkası alamasın diye saklanır.');
    expect(html).toContain('Hakkındaki şikayet kayıtları kilitli kullanıcı adıyla kalır.');
    expect(html).not.toContain('(@');
    // Karar 54 (S-259): "en geç" kalktı, arıza cümlesi eklendi.
    expect(html).toContain(
      'Silinen veriler yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir.',
    );
    expect(html).not.toContain('en geç');
    expect(html).toContain(
      'E-postanı doğrulamadığın hesap yaklaşık 24 saat içinde kendiliğinden silinir.',
    );
    expect(html).toContain(
      'Hesabın askıdayken silinirse aynı e-postayla 1 yıl yeni hesap açılamaz.',
    );
    expect(html).toContain('<form class="w-form" method="post" action="/hesap/sil">');
    expect(html).toContain('href="/sifre-sifirla"');
  });

  it('W-04 biçim hatası: onay kutusu işaretsiz → 400, hata kutunun altında, 401 kutusu yok', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/hesap/sil',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'identifier=ayse%40ornek.com&password=yanlis-sifre',
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain(
      '<input type="checkbox" name="confirm" aria-invalid="true" aria-describedby="confirm-e">',
    );
    expect(res.body).toContain(
      '<span class="w-err" id="confirm-e">Silmek için bu kutuyu işaretle.</span>',
    );
    expect(res.body).not.toContain('E-posta/kullanıcı adı veya şifre hatalı.');
    expect(res.body).toContain('value="ayse@ornek.com"');
    expect(res.body).not.toContain('yanlis-sifre');
    for (const cls of classesOf(res.body)) expect(CSS_CLASSES.has(cls), cls).toBe(true);
  });

  it('başka siteden gönderilen form 403 sayfası (servis çağrılmaz)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sifre-sifirla',
      headers: {
        origin: 'https://kotu.example',
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: 'email=ayse%40ornek.com',
    });
    expect(res.statusCode).toBe(403);
    expect(res.body).toContain('<h1>İşlem yapılmadı</h1>');
    expect(res.headers['content-security-policy']).toBe(WEB_CSP);
  });

  // K-4: `Referrer-Policy: same-origin` ile kendi formumuz gerçek `Origin` gönderir. `Origin: null`
  // yalnız tarayıcının koyduğu `Sec-Fetch-Site: same-origin` ile kabul edilir. Biçim hatalı e-posta
  // servise gitmeden 400 döner: 400 = Origin denetimi geçti, 403 = reddedildi.
  it.each([
    ['kendi adresimiz', { origin: 'https://kombin.test' }, 400],
    ['Origin yok', {}, 400],
    [
      'Origin: null + Sec-Fetch-Site: same-origin',
      { origin: 'null', 'sec-fetch-site': 'same-origin' },
      400,
    ],
    ['Origin: null (başlık yok)', { origin: 'null' }, 403],
    [
      'Origin: null + Sec-Fetch-Site: cross-site',
      { origin: 'null', 'sec-fetch-site': 'cross-site' },
      403,
    ],
    [
      'yabancı site + Sec-Fetch-Site: same-origin',
      { origin: 'https://kotu.example', 'sec-fetch-site': 'same-origin' },
      403,
    ],
    ['aynı ad, farklı şema', { origin: 'http://kombin.test' }, 403],
  ] as const)('Origin denetimi: %s → %i', async (_name, headers, status) => {
    for (const url of ['/sifre-sifirla', '/sifre-sifirla/kod']) {
      const res = await app.inject({
        method: 'POST',
        url,
        headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'email=bozuk&challengeId=bozuk&code=1&password=x&passwordRepeat=x',
      });
      expect(res.statusCode, url).toBe(status);
      if (status === 403) expect(res.body).toContain('<h1>İşlem yapılmadı</h1>');
    }
  });

  it('1. adım biçim hatası alanın altında (400); JSON gövde 415 sayfası; 8 KB üstü 413', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sifre-sifirla',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'email=bozuk',
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatch(
      /aria-invalid="true" aria-describedby="email-e"><span class="w-err" id="email-e">/,
    );
    expect(res.body).toContain('value="bozuk"');
    const json = await app.inject({
      method: 'POST',
      url: '/sifre-sifirla',
      headers: { 'content-type': 'application/json' },
      payload: { email: 'a@b.c' },
    });
    expect(json.statusCode).toBe(415);
    expect(json.headers['content-type']).toBe('text/html; charset=utf-8');
    const big = await app.inject({
      method: 'POST',
      url: '/sifre-sifirla',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: `email=${'a'.repeat(9000)}`,
    });
    expect(big.statusCode).toBe(413);
  });

  it('IP sınırı (60/dk) ayrı 429 sayfası, Retry-After başlıkta, RATE_LIMITED metni', async () => {
    let res = await app.inject({
      method: 'GET',
      url: '/',
      headers: { 'x-forwarded-for': '192.0.2.200' },
    });
    for (let i = 0; i < 60; i++) {
      res = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-forwarded-for': '192.0.2.200' },
      });
    }
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(res.body).toContain('<h1>Biraz bekle</h1>');
    expect(res.body).toContain('Çok fazla istek gönderdin, biraz sonra tekrar dene.');
    expect(res.body).not.toMatch(/\d+ saniye/);
  });
});

describe('yasal metin biçimi (README)', () => {
  const subs = { supportEmail: 'destek@x.test', domain: 'x.test' };
  it('başlık, ara başlık, liste, paragraf, kalın; HTML kaçışı; yer tutucular', () => {
    const page = renderLegalMarkdown(
      'TERMS_OF_USE',
      '# Başlık\n\n<!-- TASLAK -->\n\n## Bölüm\n\nBir **kalın** <b>x</b>\nsatır {{SUPPORT_EMAIL}}.\n\n- bir\n- {{DOMAIN}}\n\n{{DATA_CENTER_COUNTRY}}\n',
      subs,
    );
    expect(page.title).toBe('Başlık');
    expect(page.draft).toBe(true);
    expect(page.unresolved).toEqual(['DATA_CENTER_COUNTRY']);
    expect(page.html).toContain('<h2>Bölüm</h2>');
    expect(page.html).toContain(
      '<p>Bir <b>kalın</b> &lt;b&gt;x&lt;/b&gt; satır destek@x.test.</p>',
    );
    expect(page.html).toContain('<ul><li>bir</li><li>x.test</li></ul>');
    expect(page.html).toContain('<p>{{DATA_CENTER_COUNTRY}}</p>');
    expect(page.html).toContain('w-box-warn');
  });
  it('başlıksız dosya hata verir; taslak işareti yoksa uyarı kutusu yok', () => {
    expect(() => renderLegalMarkdown('KVKK_NOTICE', 'metin', subs)).toThrow(/başlıksız/);
    expect(renderLegalMarkdown('KVKK_NOTICE', '# A\n\nb', subs).html).not.toContain('w-box-warn');
  });
});
