// API istemcisi: X-App-Version, Authorization, 401 davranışı (sözleşme 1.2), 426 (8.7), hata
// gövdesi (1.7), bağlantı hatası.
import { ApiError, NetworkError } from '../src/api/errors';
import {
  DEFAULT_TIMEOUT_MS,
  apiRequest,
  apiRequestWithStatus,
  parseHttpDate,
} from '../src/api/client';
import { K1_DATE_SLACK_MS, createdBySameTap, type WearResult } from '../src/wear/api';
import { META_TIMEOUT_MS } from '../src/api/meta';
import { getUpdateGate, resetUpdateGateForTests } from '../src/api/updateGate';
import { APP_VERSION, resolveApiUrl } from '../src/config';
import { SECURE_KEYS } from '../src/session/secureStorage';
import {
  getSessionState,
  onUnauthorized,
  resetSessionForTests,
  storeSessionToken,
} from '../src/session/session';
import { headerNames, jsonResponse, mockFetch, secureStoreMap } from './helpers';

const TOKEN = 'a'.repeat(43);

beforeEach(() => {
  resetSessionForTests({ status: 'signedOut', token: null });
  resetUpdateGateForTests();
  secureStoreMap().clear();
});

describe('resolveApiUrl', () => {
  it('üretimde adres zorunlu ve https olmalı', () => {
    expect(() => resolveApiUrl(undefined, false)).toThrow(/EXPO_PUBLIC_API_URL boş/);
    expect(() => resolveApiUrl('  ', false)).toThrow(/EXPO_PUBLIC_API_URL boş/);
    expect(() => resolveApiUrl('http://ornek.test', false)).toThrow(/https/);
    expect(() => resolveApiUrl('ornek.test', false)).toThrow(/https/);
    expect(resolveApiUrl('https://ornek.test/', false)).toBe('https://ornek.test');
  });

  it('geliştirmede boşsa yerel adres, http serbest', () => {
    expect(resolveApiUrl(undefined, true)).toBe('http://localhost:3100');
    expect(resolveApiUrl('http://10.0.2.2:3100/', true)).toBe('http://10.0.2.2:3100');
  });
});

describe('apiRequest', () => {
  it('her istekte X-App-Version gönderir, /api/v1 önekini ekler', async () => {
    const { requests } = mockFetch(() => jsonResponse(200, { ok: true }));
    await apiRequest('/meta', { auth: false });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toMatch(/\/api\/v1\/meta$/);
    expect(requests[0]?.headers['X-App-Version']).toBe(APP_VERSION);
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(headerNames(requests[0]!)).not.toContain('authorization');
  });

  it('oturumlu istekte Bearer jeton gönderir', async () => {
    await storeSessionToken(TOKEN);
    const { requests } = mockFetch(() => jsonResponse(200, { me: {} }));
    await apiRequest('/me');
    expect(requests[0]?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(secureStoreMap().get(SECURE_KEYS.sessionToken)).toBe(TOKEN);
  });

  it('jeton yokken oturumlu istek ağa çıkmaz (401 sayılır)', async () => {
    const { mock } = mockFetch(() => jsonResponse(200, {}));
    await expect(apiRequest('/me')).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    expect(mock).not.toHaveBeenCalled();
  });

  it('ilk 401: jeton silinir, süren oturumlu istekler iptal edilir, durum "expired"', async () => {
    await storeSessionToken(TOKEN);
    const listener = jest.fn();
    onUnauthorized(listener);
    let pendingSignal: AbortSignal | undefined;
    mockFetch((request) => {
      if (request.url.endsWith('/wardrobe/items')) {
        pendingSignal = request.signal;
        return new Promise<Response>((_resolve, reject) => {
          request.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        });
      }
      return jsonResponse(401, {
        error: { code: 'UNAUTHORIZED', message: 'Oturumun sona erdi, yeniden giriş yap.' },
      });
    });

    const slow = apiRequest('/wardrobe/items');
    const failing = apiRequest('/me');
    await expect(failing).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    await expect(slow).rejects.toThrow();
    expect(pendingSignal?.aborted).toBe(true);
    expect(getSessionState()).toEqual({ status: 'expired', token: null });
    expect(secureStoreMap().has(SECURE_KEYS.sessionToken)).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);

    // Sonraki istekler ağa çıkmaz.
    const { mock } = mockFetch(() => jsonResponse(200, {}));
    await expect(apiRequest('/me')).rejects.toMatchObject({ status: 401 });
    expect(mock).not.toHaveBeenCalled();
  });

  it('oturumsuz uçtaki 401 oturumu düşürmez', async () => {
    await storeSessionToken(TOKEN);
    mockFetch(() =>
      jsonResponse(401, {
        error: { code: 'INVALID_CREDENTIALS', message: 'E-posta/kullanıcı adı veya şifre hatalı.' },
      }),
    );
    await expect(
      apiRequest('/auth/login', { method: 'POST', auth: false, body: {} }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(getSessionState().status).toBe('signedIn');
  });

  it('426 "Güncelle" kapısını açar', async () => {
    mockFetch(() =>
      jsonResponse(426, {
        error: { code: 'APP_UPDATE_REQUIRED', message: 'Uygulamanın yeni sürümünü yükle.' },
      }),
    );
    await expect(
      apiRequest('/auth/login', { auth: false, method: 'POST', body: {} }),
    ).rejects.toMatchObject({ status: 426, code: 'APP_UPDATE_REQUIRED' });
    expect(getUpdateGate().required).toBe(true);
  });

  it('hata gövdesini okur: kod, metin, ayrıntı, Retry-After', async () => {
    await storeSessionToken(TOKEN);
    mockFetch(() =>
      jsonResponse(
        429,
        {
          error: {
            code: 'RATE_LIMITED',
            message: 'Çok fazla istek gönderdin, biraz sonra tekrar dene.',
            details: { a: 1 },
          },
        },
        { 'Retry-After': '30' },
      ),
    );
    const error = await apiRequest('/me').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Çok fazla istek gönderdin, biraz sonra tekrar dene.',
      details: { a: 1 },
      retryAfterSeconds: 30,
    });
  });

  it('gövdesiz 500 sözleşmedeki genel metni verir', async () => {
    mockFetch(() => new Response('oops', { status: 500 }));
    await expect(apiRequest('/meta', { auth: false })).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Bir şeyler ters gitti, tekrar dene.',
    });
  });

  it('bilinmeyen yanıt alanları yok sayılır (sözleşme 1.1)', async () => {
    mockFetch(() => jsonResponse(200, { minAppVersion: '0.0.0', newField: 1 }));
    await expect(apiRequest('/meta', { auth: false })).resolves.toMatchObject({ newField: 1 });
  });

  it('204 gövdesiz döner; JSON gövdede Content-Type gönderilir', async () => {
    await storeSessionToken(TOKEN);
    const { requests } = mockFetch(() => new Response(null, { status: 204 }));
    await expect(apiRequest('/auth/logout', { method: 'POST' })).resolves.toBeUndefined();
    await apiRequest('/me', { method: 'PATCH', body: { displayName: 'Ayşe' } });
    expect(headerNames(requests[0]!)).not.toContain('content-type');
    expect(requests[1]?.headers['Content-Type']).toBe('application/json');
    expect(requests[1]?.body).toBe('{"displayName":"Ayşe"}');
  });

  it('yanıt gelmezse süre sınırında NetworkError olur ve istek iptal edilir', async () => {
    jest.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      mockFetch(
        (request) =>
          new Promise<Response>((_resolve, reject) => {
            signal = request.signal;
            request.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          }),
      );
      const pending = apiRequest('/meta', { auth: false, timeoutMs: 1000 }).catch(
        (e: unknown) => e,
      );
      await jest.advanceTimersByTimeAsync(999);
      expect(signal?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      const error = await pending;
      expect(error).toBeInstanceOf(NetworkError);
      expect(signal?.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('varsayılan süre sınırı vardır; meta için daha kısadır', () => {
    expect(DEFAULT_TIMEOUT_MS).toBeGreaterThan(0);
    expect(META_TIMEOUT_MS).toBeLessThanOrEqual(DEFAULT_TIMEOUT_MS);
  });

  it('dışarıdan iptal (sorgu iptali) NetworkError sayılmaz', async () => {
    mockFetch(
      (request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        }),
    );
    const outer = new AbortController();
    const pending = apiRequest('/meta', { auth: false, signal: outer.signal }).catch(
      (e: unknown) => e,
    );
    outer.abort();
    const error = await pending;
    expect(error).not.toBeInstanceOf(NetworkError);
  });

  it('ağ hatası NetworkError ("Bağlantı yok.") olur', async () => {
    global.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed'))) as never;
    const error = await apiRequest('/meta', { auth: false }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as Error).message).toBe('Bağlantı yok.');
  });

  it('apiRequestWithStatus Date başlığını (ms) ve alındığı yerel anı verir (12.1 K1)', async () => {
    mockFetch(() => jsonResponse(200, { ok: true }, { Date: 'Fri, 18 Dec 2026 08:00:05 GMT' }));
    const before = performance.now();
    const response = await apiRequestWithStatus('/meta', { auth: false });
    expect(response.serverDate).toBe(Date.UTC(2026, 11, 18, 8, 0, 5));
    expect(response.receivedAt).toBeGreaterThanOrEqual(before);
    expect(response.receivedAt).toBeLessThanOrEqual(performance.now());
    mockFetch(() => jsonResponse(200, { ok: true }));
    expect((await apiRequestWithStatus('/meta', { auth: false })).serverDate).toBeNull();
  });
});

describe('parseHttpDate (12.1 K1 Date başlığı)', () => {
  it('IMF-fixdate okunur', () => {
    expect(parseHttpDate('Fri, 18 Dec 2026 08:00:05 GMT')).toBe(Date.UTC(2026, 11, 18, 8, 0, 5));
    const now = Math.floor(Date.now() / 1000) * 1000;
    expect(parseHttpDate(new Date(now).toUTCString())).toBe(now);
  });

  it.each([
    [null],
    [''],
    ['dün öğlen'],
    ['2026-12-18T08:00:00Z'],
    ['Fri, 18 Dec 2026 08:00:05 UTC'],
    ['Fri, 31 Feb 2026 08:00:05 GMT'],
    ['Fri, 18 Dec 2026 25:00:05 GMT'],
    ['Fri, 18 Xyz 2026 08:00:05 GMT'],
  ])('okunamayan değer null: %p', (value) => {
    expect(parseHttpDate(value)).toBeNull();
  });
});

describe('createdBySameTap (12.1 K1, rev. 1.12.7)', () => {
  const SERVER_NOW = Date.UTC(2026, 11, 18, 8, 0, 10);
  function result(createdAt: string, serverDate: number | null, receivedAt: number): WearResult {
    return {
      created: false,
      serverDate,
      receivedAt,
      wearLog: { createdAt } as WearResult['wearLog'],
    };
  }
  const iso = (ms: number) => new Date(ms).toISOString();

  it('ilkGönderimSunucu = Date − (alındı − ilk gönderim) − 1 sn; eşit veya sonrası sayılır', () => {
    // Telefon saati sunucudan 5 dk ileride; ilk gönderim yanıttan 8 sn önce.
    const receivedAt = SERVER_NOW + 5 * 60_000;
    const firstSentAt = receivedAt - 8_000;
    const boundary = SERVER_NOW - 8_000 - K1_DATE_SLACK_MS;
    expect(createdBySameTap(result(iso(boundary), SERVER_NOW, receivedAt), firstSentAt)).toBe(true);
    expect(createdBySameTap(result(iso(boundary + 1), SERVER_NOW, receivedAt), firstSentAt)).toBe(
      true,
    );
    expect(createdBySameTap(result(iso(boundary - 1), SERVER_NOW, receivedAt), firstSentAt)).toBe(
      false,
    );
  });

  it('Date yoksa veya createdAt okunamıyorsa false', () => {
    expect(createdBySameTap(result(iso(SERVER_NOW), null, SERVER_NOW), SERVER_NOW - 1000)).toBe(
      false,
    );
    expect(createdBySameTap(result('bozuk', SERVER_NOW, SERVER_NOW), SERVER_NOW - 1000)).toBe(
      false,
    );
  });
});
