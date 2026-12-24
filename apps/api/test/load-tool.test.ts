// K10 (deploy.md 17, 18 A6): ölçüm yük aracının saf mantığı. Ağ yok: `runLoad` sahte `fetch` ile
// sınanır (telefon gibi davranış: 429 beklemesi, aynı anahtarla tekrar, kesik görüntü boyutu, özet).
import { describe, expect, it } from 'vitest';
import {
  classify,
  cutoutSize,
  formatReport,
  MAX_WAIT_TOTAL_MS,
  MAX_WAITS_PER_REQUEST,
  parseLoadConfig,
  percentile,
  photoSize,
  retryAfterMs,
  runLoad,
  UsageError,
  type HttpResponse,
  type LoadDeps,
} from '../tools/load/lib.ts';

const ENV = {
  KOMBIN_LOAD_URL: 'https://kombin.example.com',
  KOMBIN_LOAD_IDENTIFIER: 'olcum_hesabi',
  KOMBIN_LOAD_PASSWORD: 'gizli-sifre-123',
};

describe('yapılandırma: açık hedef zorunlu', () => {
  it('hedef yoksa veya --confirm eşleşmiyorsa kullanım hatası (istek atılmaz)', () => {
    expect(() => parseLoadConfig({}, [])).toThrow(/KOMBIN_LOAD_URL verilmedi/);
    expect(() => parseLoadConfig(ENV, [])).toThrow(/--confirm kombin\.example\.com/);
    expect(() => parseLoadConfig(ENV, ['--confirm', 'baska.example.com'])).toThrow(UsageError);
    expect(() =>
      parseLoadConfig({ ...ENV, KOMBIN_LOAD_PASSWORD: '' }, ['--confirm', 'kombin.example.com']),
    ).toThrow(/KOMBIN_LOAD_PASSWORD/);
  });

  it('adres: https, yalnız kök, kimlik bilgisi yok; http yalnız localhost', () => {
    const c = ['--confirm', 'x.test'];
    for (const url of [
      'http://x.test',
      'https://x.test/api',
      'https://x.test/?a=1',
      'https://u:p@x.test',
      'ftp://x.test',
      'x.test',
    ]) {
      expect(() => parseLoadConfig({ ...ENV, KOMBIN_LOAD_URL: url }, c), url).toThrow(UsageError);
    }
    const local = parseLoadConfig({ ...ENV, KOMBIN_LOAD_URL: 'http://localhost:3100' }, [
      '--confirm',
      'localhost:3100',
    ]);
    expect(local.baseUrl).toBe('http://localhost:3100');
  });

  it('varsayılanlar 2 × 50, telefon başına 2 eşzamanlı, kesik görüntü açık; sınırlar denetlenir', () => {
    const config = parseLoadConfig(ENV, ['--confirm', 'KOMBIN.example.com']);
    expect(config).toMatchObject({
      baseUrl: 'https://kombin.example.com',
      batches: 2,
      perBatch: 50,
      uploadConcurrency: 2,
      cutouts: true,
      dryRun: false,
    });
    expect(() => parseLoadConfig(ENV, ['--batches', '5'])).toThrow(/1-4/);
    expect(() => parseLoadConfig(ENV, ['--per-batch', 'x'])).toThrow(/tam sayı/);
    expect(() => parseLoadConfig(ENV, ['--batches', '4', '--per-batch', '100'])).toThrow(/250/);
    expect(() => parseLoadConfig(ENV, ['--password', 'x'])).toThrow(/Bilinmeyen argüman/);
  });

  it('--dry-run ortam değişkeni istemez ve hedef taşımaz', () => {
    const config = parseLoadConfig({}, ['--dry-run', '--no-cutouts']);
    expect(config).toMatchObject({ dryRun: true, baseUrl: null, password: null, cutouts: false });
  });
});

describe('yanıt sınıflama (8.1 / 8.10 istemci davranışı)', () => {
  it('kabul, bekleme, geçici hata, kalıcı hata, durdurucu', () => {
    expect(classify(202, null, null, 0)).toEqual({ kind: 'ok' });
    expect(classify(200, null, null, 0)).toEqual({ kind: 'ok' });
    expect(classify(429, 'UPLOAD_PROCESSING_LIMIT', '30', 0)).toEqual({ kind: 'wait', ms: 30_000 });
    expect(classify(429, 'RATE_LIMITED', '9999', 0)).toEqual({ kind: 'wait', ms: 120_000 });
    expect(classify(409, 'ITEM_STILL_PROCESSING', null, 0)).toEqual({ kind: 'wait', ms: 3000 });
    expect(classify(null, null, null, 0)).toEqual({ kind: 'retry', ms: 2000 });
    expect(classify(502, null, null, 2)).toEqual({ kind: 'retry', ms: 8000 });
    expect(classify(null, null, null, 5)).toEqual({ kind: 'fail', code: 'NETWORK' });
    expect(classify(422, 'CUTOUT_INVALID', null, 0)).toEqual({
      kind: 'fail',
      code: 'CUTOUT_INVALID',
    });
    expect(classify(409, 'CLEANUP_CLOSED', null, 0)).toEqual({
      kind: 'fail',
      code: 'CLEANUP_CLOSED',
    });
    expect(classify(401, null, null, 0)).toEqual({ kind: 'fatal', code: 'UNAUTHORIZED' });
    for (const code of ['UPLOAD_FAILURE_LIMIT', 'UPLOADS_PAUSED', 'WARDROBE_FULL']) {
      expect(classify(code === 'UPLOADS_PAUSED' ? 503 : 429, code, '30', 0)).toEqual({
        kind: 'fatal',
        code,
      });
    }
    // K-4: kesik görüntüde 404 = parça silinmiş, başarı (8.10); başka yerde 404 hata.
    expect(classify(404, 'NOT_FOUND', null, 0, { notFoundIsDone: true })).toEqual({ kind: 'gone' });
    expect(classify(404, 'NOT_FOUND', null, 0)).toEqual({ kind: 'fail', code: 'NOT_FOUND' });
    expect(retryAfterMs(null)).toBe(30_000);
    expect(retryAfterMs('0')).toBe(1000);
  });
});

describe('görsel boyutları', () => {
  it('fotoğraf en uzun kenar 2048; kesik görüntü large oranında, en uzun 1080', () => {
    expect(photoSize(0)).toEqual({ width: 1536, height: 2048 });
    expect(photoSize(1)).toEqual({ width: 2048, height: 1536 });
    expect(cutoutSize(810, 1080)).toEqual({ width: 810, height: 1080 });
    expect(cutoutSize(1080, 810)).toEqual({ width: 1080, height: 810 });
    expect(cutoutSize(60, 100)).toEqual({ width: 60, height: 100 });
    expect(cutoutSize(1080, 20)).toEqual({ width: 1080, height: 32 });
  });

  it('yüzdelik', () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
  });
});

/** Bellekte küçük sahte Kombin: giriş, yükleme (ilk istekte 429), yoklama, kesik görüntü. */
function fakeServer(
  options: {
    loginStatus?: number;
    fatalOnUpload?: number;
    always429?: boolean;
    pollFailures?: number;
    goneCutouts?: number;
  } = {},
) {
  const requests: { method: string; path: string; headers: Record<string, string> }[] = [];
  const items = new Map<
    string,
    { status: string; cleanupStatus: string | null; install: string }
  >();
  const keys = new Map<string, string>();
  let uploads = 0;
  let polls = 0;
  let cutouts = 0;
  let clock = 0;
  const res = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    ({
      status,
      headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
      json: () => Promise.resolve(body),
    }) satisfies HttpResponse;
  const item = (id: string) => {
    const it = items.get(id)!;
    return {
      id,
      status: it.status,
      cleanupStatus: it.cleanupStatus,
      photo: it.status === 'READY' ? { mediaId: id, width: 810, height: 1080 } : null,
    };
  };
  const deps: LoadDeps = {
    fetch: (url, init) => {
      const u = new URL(url);
      requests.push({ method: init.method, path: u.pathname, headers: init.headers });
      clock += 10;
      if (u.pathname === '/api/v1/auth/login') {
        const status = options.loginStatus ?? 200;
        return Promise.resolve(
          status === 200
            ? res(200, { token: 'jeton-123', expiresAt: 'x', me: {} })
            : res(status, { error: { code: 'INVALID_CREDENTIALS', message: 'm' } }),
        );
      }
      if (u.pathname === '/api/v1/auth/logout') return Promise.resolve(res(204, null));
      if (init.headers.authorization !== 'Bearer jeton-123') {
        return Promise.resolve(res(401, { error: { code: 'UNAUTHORIZED' } }));
      }
      if (init.method === 'POST' && u.pathname === '/api/v1/wardrobe/items') {
        uploads++;
        if (options.always429) {
          return Promise.resolve(
            res(429, { error: { code: 'UPLOAD_PROCESSING_LIMIT' } }, { 'retry-after': '30' }),
          );
        }
        if (uploads === options.fatalOnUpload) {
          return Promise.resolve(res(429, { error: { code: 'UPLOAD_FAILURE_LIMIT' } }));
        }
        if (uploads === 1) {
          return Promise.resolve(
            res(429, { error: { code: 'UPLOAD_PROCESSING_LIMIT' } }, { 'retry-after': '30' }),
          );
        }
        const key = init.headers['idempotency-key']!;
        let id = keys.get(key);
        if (!id) {
          id = `00000000-0000-4000-8000-${String(keys.size).padStart(12, '0')}`;
          keys.set(key, id);
          items.set(id, {
            status: 'PROCESSING',
            cleanupStatus: null,
            install: init.headers['x-install-id']!,
          });
        }
        return Promise.resolve(res(202, { item: item(id) }));
      }
      if (init.method === 'GET' && u.pathname === '/api/v1/wardrobe/items') {
        // Ö-5: ilk yoklamalarda ağ hatası, 500 ve bozuk gövde.
        polls++;
        if (polls <= (options.pollFailures ?? 0)) {
          if (polls % 3 === 1) return Promise.reject(new TypeError('fetch failed'));
          if (polls % 3 === 2)
            return Promise.resolve(res(500, { error: { code: 'INTERNAL_ERROR' } }));
          return Promise.resolve(res(200, { items: 'bozuk' }));
        }
        const ids = u.searchParams.get('ids')!.split(',');
        expect(ids.length).toBeLessThanOrEqual(50);
        // Her yoklamada işler biter (worker).
        for (const id of ids) {
          const it = items.get(id)!;
          if (it.status === 'PROCESSING') {
            it.status = 'READY';
            it.cleanupStatus = 'PENDING';
          } else if (it.cleanupStatus === 'ACCEPTED') {
            it.cleanupStatus = 'DONE';
          }
        }
        return Promise.resolve(res(200, { items: ids.map(item), nextCursor: null }));
      }
      const cut = /^\/api\/v1\/wardrobe\/items\/([^/]+)\/cutout$/.exec(u.pathname);
      if (init.method === 'PUT' && cut) {
        const it = items.get(cut[1]!)!;
        if (cutouts++ < (options.goneCutouts ?? 0)) {
          return Promise.resolve(res(404, { error: { code: 'NOT_FOUND' } }));
        }
        if (it.install !== init.headers['x-install-id']) {
          return Promise.resolve(res(409, { error: { code: 'CLEANUP_CLOSED' } }));
        }
        it.cleanupStatus = 'ACCEPTED';
        return Promise.resolve(res(202, { item: { ...item(cut[1]!), cleanupStatus: 'PENDING' } }));
      }
      return Promise.resolve(res(404, { error: { code: 'NOT_FOUND' } }));
    },
    makePhoto: (i) => Promise.resolve(Buffer.from(`foto-${i}`)),
    makeCutout: (w, h) => Promise.resolve(Buffer.from(`${w}x${h}`)),
    form: (field, filename, type, data) => ({ field, filename, type, size: data.length }),
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    now: () => clock,
    log: () => {},
  };
  return { deps, requests, items };
}

describe('runLoad (sahte sunucu, ağ yok)', () => {
  const config = () => ({
    ...parseLoadConfig(ENV, ['--confirm', 'kombin.example.com', '--per-batch', '30']),
    pollMs: 1000,
  });

  it('2 × 30 yükleme, 429 sonrası aynı anahtarla tekrar, kesik görüntüler yükleyen kurulumdan; özet gizli bilgi içermez', async () => {
    const server = fakeServer();
    const report = await runLoad(config(), server.deps);

    expect(report.fatal).toBeNull();
    expect(report.uploads.accepted).toBe(60);
    expect(report.uploads.waits).toBe(1);
    expect(report.items).toEqual({ READY: 60 });
    expect(report.cutouts?.accepted).toBe(60);
    expect(report.cleanups).toEqual({ DONE: 60 });
    expect(server.items.size).toBe(60);

    const posts = server.requests.filter(
      (r) => r.path === '/api/v1/wardrobe/items' && r.method === 'POST',
    );
    expect(posts).toHaveLength(61);
    // İki telefon: iki ayrı kurulum kimliği, her biri 30 parça.
    const installs = new Set(posts.map((p) => p.headers['x-install-id']));
    expect(installs.size).toBe(2);
    // K-5: 429 alan ilk istek aynı Idempotency-Key ile yeniden gönderildi (8.1); anahtarlar tekil.
    const keys = posts.map((p) => p.headers['idempotency-key']);
    expect(keys.filter((k) => k === keys[0])).toHaveLength(2);
    expect(new Set(keys).size).toBe(60);
    // Oturum en sonda kapatılır.
    expect(server.requests.at(-1)?.path).toBe('/api/v1/auth/logout');

    const text = formatReport(report).join('\n');
    expect(text).toMatch(/Yükleme \(8\.1\): kabul 60/);
    expect(text).toMatch(/Temizleme: DONE 60/);
    for (const secret of [
      ENV.KOMBIN_LOAD_PASSWORD,
      ENV.KOMBIN_LOAD_IDENTIFIER,
      'jeton-123',
      '0000-4000',
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('giriş başarısızsa hiçbir yükleme yapılmaz; durdurucu kodda öbür telefon da durur, oturum kapanır', async () => {
    const bad = fakeServer({ loginStatus: 401 });
    const failed = await runLoad(config(), bad.deps);
    expect(failed.fatal).toBe('giriş 401 INVALID_CREDENTIALS');
    expect(bad.requests.map((r) => r.path)).toEqual(['/api/v1/auth/login']);

    const stop = fakeServer({ fatalOnUpload: 5 });
    const report = await runLoad(config(), stop.deps);
    expect(report.fatal).toBe('UPLOAD_FAILURE_LIMIT');
    const posts = stop.requests.filter(
      (r) => r.method === 'POST' && r.path === '/api/v1/wardrobe/items',
    );
    // Durdurucudan sonra yeni yükleme başlamaz (o anda süren en çok 3 istek biter).
    expect(posts.length).toBeLessThanOrEqual(5 + 3);
    expect(stop.requests.some((r) => r.method === 'PUT')).toBe(false);
    expect(stop.requests.at(-1)?.path).toBe('/api/v1/auth/logout');
    expect(formatReport(report).at(-1)).toBe('DURDU: UPLOAD_FAILURE_LIMIT');
  });

  it('Ö-5: yoklamadaki ağ/500/bozuk gövde ölçümü düşürmez; K-4: kesik görüntüde 404 başarı sayılır', async () => {
    const server = fakeServer({ pollFailures: 3, goneCutouts: 2 });
    const report = await runLoad(config(), server.deps);
    expect(report.fatal).toBeNull();
    expect(report.pollErrors).toBe(3);
    expect(report.items).toEqual({ READY: 60 });
    expect(report.cutouts).toMatchObject({ accepted: 58, gone: 2 });
    expect(report.cutouts?.failed.size).toBe(0);
    expect(report.cleanups).toEqual({ DONE: 58 });
    const text = formatReport(report).join('\n');
    expect(text).toMatch(/silinmiş parça \(404, başarı\) 2/);
    expect(text).toMatch(/Yoklamada atlanan tur: 3/);
  });

  it('Ö-5: beklenmeyen hata o ana kadarki özeti düşürmez, oturum kapanır', async () => {
    const server = fakeServer();
    let made = 0;
    server.deps.makePhoto = (i) => {
      if (++made === 10) return Promise.reject(new RangeError('görsel üretilemedi'));
      return Promise.resolve(Buffer.from(`foto-${i}`));
    };
    const report = await runLoad(config(), server.deps);
    expect(report.fatal).toBe('beklenmeyen hata (RangeError)');
    expect(report.uploads.accepted).toBeGreaterThan(0);
    expect(formatReport(report).at(-1)).toBe('DURDU: beklenmeyen hata (RangeError)');
    expect(server.requests.at(-1)?.path).toBe('/api/v1/auth/logout');
  });

  it('K-2: sürekli 429 alan istek sınırsız beklemez (WAIT_LIMIT)', async () => {
    const server = fakeServer({ always429: true });
    const report = await runLoad(
      { ...config(), batches: 1, perBatch: 1, cutouts: false },
      server.deps,
    );
    expect(report.uploads.failed.get('WAIT_LIMIT')).toBe(1);
    // Retry-After 30 sn: toplam 20 dk sınırı (40 bekleme) adet sınırından (60) önce dolar.
    const expected = Math.min(MAX_WAITS_PER_REQUEST, MAX_WAIT_TOTAL_MS / 30_000);
    expect(expected).toBe(40);
    expect(report.uploads.waits).toBe(expected);
    const posts = server.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/items'));
    expect(posts).toHaveLength(expected + 1);
  });

  it('dry-run yapılandırmasıyla runLoad çağrılamaz (ağa çıkmaz)', async () => {
    const server = fakeServer();
    await expect(runLoad(parseLoadConfig({}, ['--dry-run']), server.deps)).rejects.toBeInstanceOf(
      UsageError,
    );
    expect(server.requests).toHaveLength(0);
  });
});
