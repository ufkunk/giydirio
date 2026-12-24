// Jetonsuz hata gönderici (mimari 8.4, sözleşme 17.1).
import { clientErrorRequestSchema } from '@kombin/contract';
import {
  MAX_REPORTS_PER_RUN,
  buildClientErrorBody,
  installGlobalErrorHandler,
  installUnhandledRejectionHandler,
  reportClientError,
  resetClientErrorsForTests,
  setCurrentRouteSegments,
} from '../src/errors/clientErrors';
import { maskMessage, maskStack, toScreenName } from '../src/errors/mask';
import { getInstallId, resetInstallIdCacheForTests } from '../src/session/installId';
import { resetSessionForTests, storeSessionToken } from '../src/session/session';
import { headerNames, jsonResponse, mockFetch } from './helpers';

const TOKEN = 'b'.repeat(43);

beforeEach(() => {
  resetClientErrorsForTests();
  resetSessionForTests({ status: 'signedOut', token: null });
  resetInstallIdCacheForTests();
});

describe('installUnhandledRejectionHandler', () => {
  it('Hermes varsa ve etkinse yakalanmamış redleri raporlar', async () => {
    const { requests } = mockFetch(() => new Response(null, { status: 204 }));
    let onUnhandled: ((id: number, rejection: unknown) => void) | undefined;
    const hermes = {
      enablePromiseRejectionTracker: jest.fn((options: { onUnhandled: typeof onUnhandled }) => {
        onUnhandled = options.onUnhandled;
      }),
    };
    expect(installUnhandledRejectionHandler(hermes, true)).toBe(true);
    expect(hermes.enablePromiseRejectionTracker).toHaveBeenCalledWith(
      expect.objectContaining({ allRejections: true }),
    );
    onUnhandled?.(1, new Error('beklenmeyen red'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toMatch(/\/api\/v1\/client-errors$/);
  });

  it('kapalıysa veya Hermes yoksa kurulmaz', () => {
    const hermes = { enablePromiseRejectionTracker: jest.fn() };
    expect(installUnhandledRejectionHandler(hermes, false)).toBe(false);
    expect(hermes.enablePromiseRejectionTracker).not.toHaveBeenCalled();
    expect(installUnhandledRejectionHandler(undefined, true)).toBe(false);
    expect(installUnhandledRejectionHandler({}, true)).toBe(false);
  });
});

describe('reportClientError', () => {
  it('oturum açıkken bile Authorization ve X-Install-Id göndermez', async () => {
    await storeSessionToken(TOKEN);
    await getInstallId();
    const { requests } = mockFetch(() => new Response(null, { status: 204 }));
    setCurrentRouteSegments(['(tabs)', 'gardirop']);
    await reportClientError(new TypeError('undefined is not an object'));

    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.url).toMatch(/\/api\/v1\/client-errors$/);
    expect(request?.method).toBe('POST');
    expect(headerNames(request!)).not.toContain('authorization');
    expect(headerNames(request!)).not.toContain('x-install-id');
    expect(request?.body).not.toContain(TOKEN);
    const body = JSON.parse(request!.body!) as Record<string, unknown>;
    expect(clientErrorRequestSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({
      message: 'TypeError: undefined is not an object',
      screen: 'gardirop',
    });
  });

  it('avatar ekranındaki hatanın gövdesinde avatar kimliği ve adı yok (17.1 istemci kuralı)', () => {
    const error = new Error('Kadın avatar 4 çizilemedi: avatarId 14, {"avatarId":14}, avatar_id=3');
    error.stack =
      'Error: Erkek avatar 10 yok\n    at render (src/avatar/[avatarId].tsx:12:3) avatar 7';
    const body = buildClientErrorBody(error, ['(tabs)', 'kombin', 'avatar', '[avatarId]']);
    const serialized = JSON.stringify([body.message, body.stack, body.screen]);

    expect(body.screen).toBe('kombin/avatar/avatarid');
    expect(serialized).not.toMatch(/(Kadın|Erkek|kadın|erkek)\s+avatar\s*\d/);
    expect(serialized).not.toMatch(/avatar[\s_-]*(id)?["']?\s*[:=/#\s]\s*["']?\d/i);
    expect(serialized).not.toMatch(/\b14\b/);
    expect(serialized).not.toMatch(/\b4\b/);
    // Yığındaki satır:sütun konumu korunur.
    expect(body.stack).toContain(':12:3');
  });

  it.each([
    'avatar-7',
    'avatar_7',
    'avatar7',
    'avatars/7',
    'avatars[3]',
    'avatar-07.svg',
    'Avatar 12',
    'avatarId: 14',
    '{"avatarId":14}',
    'avatar_id=3',
    'kadin-avatar-4',
    'Kadın avatar 4',
    'ERKEK AVATAR 10',
  ])('avatar biçimi maskelenir: %s', (sample) => {
    const message = maskMessage(`yüklenemedi ${sample} bitti`);
    const stack = maskStack(`at load (assets/${sample}:12:3)`);
    expect(message).toContain('[avatar]');
    expect(message).not.toMatch(/\d/);
    expect(stack).toContain('[avatar]');
    expect(stack.replace(':12:3', '')).not.toMatch(/\d/);
  });

  it('avatar kelimesi geçen ama sayı taşımayan yollar korunur', () => {
    expect(maskStack('at render (src/avatar/[avatarId].tsx:12:3)')).toBe(
      'at render (src/avatar/[avatarId].tsx:12:3)',
    );
  });

  it('kişisel ve gizli verileri maskeler', () => {
    expect(maskMessage('ayse@ornek.com kodu 123456')).toBe('[e-posta] kodu [sayı]');
    expect(maskMessage('Bearer abcDEF123ghi456jkl789mno012pqr')).toBe('Bearer [gizli]');
    expect(maskMessage('id 0b9c1c3e-4f6a-4c55-9a33-1d2e3f4a5b6c')).toBe('id [kimlik]');
    expect(maskMessage('jeton Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA')).toBe('jeton [gizli]');
    expect(maskStack('at f (node_modules/react-native/x.js:120:14) 9876543')).toBe(
      'at f (node_modules/react-native/x.js:120:14) [sayı]',
    );
  });

  it('ekran adı kurala uyar', () => {
    expect(toScreenName([])).toBe('akis');
    expect(toScreenName(['(tabs)', 'gardırop', '[itemId]'])).toBe('gardirop/itemid');
    expect(toScreenName(['(tabs)', 'profil'])).toMatch(/^[a-z0-9/_-]+$/);
  });

  it('gövde 8 KB sınırını aşmaz', () => {
    const error = new Error('x'.repeat(400));
    error.stack = 'ş'.repeat(6000);
    const body = buildClientErrorBody(error, ['kombin']);
    const bytes = new TextEncoder().encode(JSON.stringify(body)).length;
    expect(bytes).toBeLessThanOrEqual(8192);
    expect(clientErrorRequestSchema.safeParse(body).success).toBe(true);
  });

  it('429 sonrası bu çalıştırmada gönderim durur', async () => {
    const { mock } = mockFetch(() =>
      jsonResponse(429, { error: { code: 'RATE_LIMITED', message: '…' } }),
    );
    await reportClientError(new Error('bir'));
    await reportClientError(new Error('iki'));
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('aynı hata bir kez gönderilir; çalıştırma başına üst sınır var', async () => {
    const { mock } = mockFetch(() => new Response(null, { status: 204 }));
    await reportClientError(new Error('aynı'));
    await reportClientError(new Error('aynı'));
    expect(mock).toHaveBeenCalledTimes(1);
    for (let i = 0; i < MAX_REPORTS_PER_RUN + 5; i += 1) {
      await reportClientError(new Error(`hata ${String.fromCharCode(97 + i)}`));
    }
    expect(mock).toHaveBeenCalledTimes(MAX_REPORTS_PER_RUN);
  });

  it('gönderim hatası yutulur', async () => {
    global.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed'))) as never;
    await expect(reportClientError(new Error('çevrimdışı'))).resolves.toBeUndefined();
  });

  it('genel hata yakalayıcısı gönderir ve önceki yakalayıcıyı çağırır', async () => {
    const { mock } = mockFetch(() => new Response(null, { status: 204 }));
    let handler: ((error: unknown, isFatal?: boolean) => void) | undefined;
    const previous = jest.fn();
    installGlobalErrorHandler({
      getGlobalHandler: () => previous,
      setGlobalHandler: (next) => {
        handler = next;
      },
    });
    const error = new Error('yakalanmadı');
    handler?.(error, true);
    expect(previous).toHaveBeenCalledWith(error, true);
    await Promise.resolve();
    expect(mock).toHaveBeenCalledTimes(1);
  });
});
