// M2a hesap akışları uçtan uca (H-01..H-06, S-04): gerçek kök yerleşim + expo-router + sahte fetch.
// Özellikle H-03 şifre alanının üç hâli (a)/(b)/(c), Ö-2 ve şifrenin kalıcı depoya yazılmaması.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, screen, waitFor } from 'expo-router/testing-library';
import { apiRequest } from '../src/api/client';
import { appQueryClient, queryPersister } from '../src/query/queryClient';
import { SECURE_KEYS } from '../src/session/secureStorage';
import {
  CHALLENGE_1,
  CHALLENGE_2,
  META,
  TOKEN,
  challengeBody,
  renderApp,
  resetApp,
  seedSession,
  sessionBody,
} from './appHarness';
import { jsonResponse, mockFetch, secureStoreMap, type RecordedRequest } from './helpers';

const REGISTER_PASSWORD = 'kayit-sifresi-123';
const LOGIN_PASSWORD = 'giris-sifresi-456';

type Route = (request: RecordedRequest) => Response | Promise<Response>;

/** Yol sonuna göre yanıt; tanımsız yol 404. `/meta` her zaman META. */
function api(routes: Record<string, Route>) {
  return mockFetch((request) => {
    const path = request.url.replace(/^.*\/api\/v1/, '');
    if (path === '/meta') return jsonResponse(200, META);
    const handler = routes[path];
    if (handler) return handler(request);
    return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Bulunamadı.' } });
  });
}

function error(
  status: number,
  code: string,
  message: string,
  headers: Record<string, string> = {},
) {
  return jsonResponse(status, { error: { code, message } }, headers);
}

function bodyOf(request: RecordedRequest): Record<string, unknown> {
  return JSON.parse(request.body ?? '{}') as Record<string, unknown>;
}

function calls(requests: RecordedRequest[], path: string): RecordedRequest[] {
  return requests.filter((r) => r.url.endsWith(`/api/v1${path}`));
}

async function type(label: string, text: string) {
  await fireEvent.changeText(screen.getByLabelText(label), text);
}

async function press(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
}

async function waitForHeader(name: string) {
  await waitFor(() => expect(screen.getByRole('header', { name })).toBeTruthy());
}

/** Kalıcı depoların (güvenli depo + AsyncStorage) bütün içeriği tek metin. */
async function persistentDump(): Promise<string> {
  // Gecikmeli önbellek yazması da denetime girsin (M2a K5).
  await act(async () => {
    await queryPersister.flush();
  });
  const secure = [...secureStoreMap().entries()].map(([k, v]) => `${k}=${v}`).join('\n');
  const keys = await AsyncStorage.getAllKeys();
  const pairs = await AsyncStorage.multiGet(keys);
  return `${secure}\n${pairs.map(([k, v]) => `${k}=${v ?? ''}`).join('\n')}`;
}

beforeEach(async () => {
  await resetApp();
});

afterEach(() => {
  appQueryClient.clear();
});

async function fillRegisterForm() {
  await type('E-posta', 'Elif.Yilmaz@ornek.com');
  await type('Kullanıcı adı', 'elifyilmaz');
  await type('Görünen ad', 'Elif Yılmaz');
  await type('Şifre', REGISTER_PASSWORD);
  await fireEvent.press(screen.getByTestId('birth-date'));
  await press('Tamam');
  await fireEvent.press(screen.getByRole('checkbox'));
}

describe('H-01 Giriş', () => {
  it('başarı: jeton güvenli depoda, X-Install-Id gider, Authorization gitmez; ana sekmeler', async () => {
    const { requests } = api({ '/auth/login': () => jsonResponse(200, sessionBody()) });
    await renderApp();
    await waitForHeader('Giriş yap');
    // Alanlar boşken düğme pasif.
    expect(screen.getByRole('button', { name: 'Giriş yap' })).toBeDisabled();
    await type('E-posta veya kullanıcı adı', ' Ayse_K ');
    await type('Şifre', LOGIN_PASSWORD);
    await press('Giriş yap');

    await waitForHeader('Akış');
    const [login] = calls(requests, '/auth/login');
    expect(bodyOf(login!)).toEqual({ identifier: 'Ayse_K', password: LOGIN_PASSWORD });
    expect(login!.headers['X-Install-Id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(login!.headers.Authorization).toBeUndefined();
    expect(secureStoreMap().get(SECURE_KEYS.sessionToken)).toBe(TOKEN);
    expect(await persistentDump()).not.toContain(LOGIN_PASSWORD);
  });

  it('hatalı bilgi: tek kutu, şifre boşaltılır, tanımlayıcı kalır', async () => {
    api({
      '/auth/login': () =>
        error(401, 'INVALID_CREDENTIALS', 'E-posta/kullanıcı adı veya şifre hatalı.'),
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await type('E-posta veya kullanıcı adı', 'elif_y');
    await type('Şifre', 'yanlis-sifre');
    await press('Giriş yap');
    await waitFor(() =>
      expect(screen.getByText('E-posta/kullanıcı adı veya şifre hatalı.')).toBeTruthy(),
    );
    expect(screen.getByLabelText('Şifre')).toHaveDisplayValue('');
    expect(screen.getByLabelText('E-posta veya kullanıcı adı')).toHaveDisplayValue('elif_y');
  });

  it('biçimi bozuk bilgi sunucuya gitmez, aynı metin', async () => {
    const { requests } = api({});
    await renderApp();
    await waitForHeader('Giriş yap');
    await type('E-posta veya kullanıcı adı', 'elif_y');
    await type('Şifre', 'kisa');
    await press('Giriş yap');
    expect(screen.getByText('E-posta/kullanıcı adı veya şifre hatalı.')).toBeTruthy();
    expect(calls(requests, '/auth/login')).toHaveLength(0);
  });

  it('15 dk kilit: Retry-After boyunca pasif; başka tanımlayıcıda açık, aynısına dönünce kapalı', async () => {
    const { requests } = api({
      '/auth/login': () =>
        error(429, 'LOGIN_LOCKED', 'Çok fazla hatalı deneme. 15 dakika sonra tekrar dene.', {
          'Retry-After': '900',
        }),
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await type('E-posta veya kullanıcı adı', 'elif_y');
    await type('Şifre', LOGIN_PASSWORD);
    await press('Giriş yap');
    await waitFor(() =>
      expect(
        screen.getByText('Çok fazla hatalı deneme. 15 dakika sonra tekrar dene.'),
      ).toBeTruthy(),
    );
    expect(screen.getByRole('button', { name: 'Giriş yap' })).toBeDisabled();

    await type('E-posta veya kullanıcı adı', 'baska_ad');
    expect(screen.getByRole('button', { name: 'Giriş yap' })).toBeEnabled();
    expect(screen.queryByText('Çok fazla hatalı deneme. 15 dakika sonra tekrar dene.')).toBeNull();

    // Büyük/küçük harf ve boşluk farkı aynı tanımlayıcı sayılır.
    await type('E-posta veya kullanıcı adı', ' Elif_Y ');
    expect(screen.getByRole('button', { name: 'Giriş yap' })).toBeDisabled();
    expect(calls(requests, '/auth/login')).toHaveLength(1);
  });

  it('bağlantı yok: "Bağlantı yok." + "Tekrar dene"; bilgiler kaybolmaz', async () => {
    let online = false;
    const { requests } = api({
      '/auth/login': () => {
        if (!online) throw new TypeError('Network request failed');
        return jsonResponse(200, sessionBody());
      },
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await type('E-posta veya kullanıcı adı', 'elif_y');
    await type('Şifre', LOGIN_PASSWORD);
    await press('Giriş yap');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Tekrar dene' })).toBeTruthy());
    expect(screen.getByText('Bağlantı yok.')).toBeTruthy();
    expect(screen.getByLabelText('Şifre')).toHaveDisplayValue(LOGIN_PASSWORD);
    online = true;
    await press('Tekrar dene');
    await waitForHeader('Akış');
    expect(calls(requests, '/auth/login')).toHaveLength(2);
  });
});

describe('S-04 oturum sona erdi', () => {
  it('oturumlu istekte 401 → giriş ekranı + "Oturumun sona erdi" kutusu; girişte kalkar', async () => {
    seedSession();
    let expired = false;
    api({
      // Açılıştaki `GET /me` geçer; oturum sonra düşer.
      '/me': () =>
        expired
          ? error(401, 'UNAUTHORIZED', 'Oturumun sona erdi, yeniden giriş yap.')
          : jsonResponse(200, { me: sessionBody().me }),
      '/auth/login': () => jsonResponse(200, sessionBody()),
    });
    await renderApp();
    await waitForHeader('Akış');
    expired = true;
    await act(async () => {
      await apiRequest('/me').catch(() => undefined);
    });
    await waitForHeader('Giriş yap');
    expect(screen.getByText('Oturumun sona erdi, yeniden giriş yap.')).toBeTruthy();
    // Alanlar boş: önceki kullanıcının adı gösterilmez.
    expect(screen.getByLabelText('E-posta veya kullanıcı adı')).toHaveDisplayValue('');
    expect(secureStoreMap().has(SECURE_KEYS.sessionToken)).toBe(false);
    // Kutu ilk yazışta kalkmaz.
    await type('E-posta veya kullanıcı adı', 'Ayse_K');
    expect(screen.getByText('Oturumun sona erdi, yeniden giriş yap.')).toBeTruthy();
    await type('Şifre', LOGIN_PASSWORD);
    await press('Giriş yap');
    await waitForHeader('Akış');
  });
});

describe('H-02 Kayıt → H-03', () => {
  it('(a) şifre alanı gizli, 6. rakamda gönderilir; ilk INVALID_CODE sonrası dolu açılır; başarı → Gardırop', async () => {
    let verifyCount = 0;
    const { requests } = api({
      '/auth/register': () => jsonResponse(202, challengeBody()),
      '/auth/verify-email': () => {
        verifyCount += 1;
        return verifyCount === 1
          ? error(400, 'INVALID_CODE', 'Kod hatalı.')
          : jsonResponse(200, sessionBody());
      },
    });
    await renderApp('/kayit');
    await waitForHeader('Kayıt ol');
    // Sözleşme kutusu işaretsizken düğme pasif ve nedeni yazar.
    expect(screen.getByRole('button', { name: 'Kayıt ol' })).toBeDisabled();
    expect(screen.getByText('Devam etmek için kutuyu işaretle.')).toBeTruthy();
    await fillRegisterForm();
    await press('Kayıt ol');

    await waitForHeader('Doğrulama kodunu e-postana gönderdik.');
    const [registerRequest] = calls(requests, '/auth/register');
    expect(bodyOf(registerRequest!)).toMatchObject({
      email: 'Elif.Yilmaz@ornek.com',
      username: 'elifyilmaz',
      displayName: 'Elif Yılmaz',
      password: REGISTER_PASSWORD,
      birthDate: '2000-01-01',
      acceptedLegal: { TERMS_OF_USE: 1, COMMUNITY_GUIDELINES: 1 },
    });
    expect(registerRequest!.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(registerRequest!.headers['X-Install-Id']).toBeTruthy();

    // (a): şifre alanı yok, "Şifremi unuttum" yok.
    expect(screen.queryByLabelText('Şifre')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Şifremi unuttum' })).toBeNull();
    expect(screen.getByText(/elif\.yilmaz@ornek\.com/)).toBeTruthy();
    expect(screen.getByText('Kodu yeniden gönder: 1:00')).toBeTruthy();

    await type('6 haneli kod', '481920');
    await waitFor(() => expect(screen.getByText('Kod veya şifre hatalı.')).toBeTruthy());
    expect(screen.queryByText('Kod hatalı.')).toBeNull();
    const [firstVerify] = calls(requests, '/auth/verify-email');
    expect(bodyOf(firstVerify!)).toEqual({
      challengeId: CHALLENGE_1,
      code: '481920',
      password: REGISTER_PASSWORD,
    });
    // Ö-2: alan bellekteki şifreyle dolu açılır, açıklama (b) gibi, "Şifremi unuttum" görünür.
    expect(screen.getByLabelText('Şifre')).toHaveDisplayValue(REGISTER_PASSWORD);
    expect(screen.getByRole('button', { name: 'Şifremi unuttum' })).toBeTruthy();
    expect(screen.getByText(/ve kayıt olurken belirlediğin şifreni/)).toBeTruthy();
    // Rakamlar silinmez.
    expect(screen.getByLabelText('6 haneli kod')).toHaveDisplayValue('481920');

    // Alan değişince kutu kalkar; düzeltilmiş şifreyle başarı.
    await type('Şifre', 'duzeltilmis-sifre');
    expect(screen.queryByText('Kod veya şifre hatalı.')).toBeNull();
    await press('Doğrula');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Gardırop' })).toBeSelected());
    expect(bodyOf(calls(requests, '/auth/verify-email')[1]!).password).toBe('duzeltilmis-sifre');
    // Başarıda bekleyen doğrulama silinir; şifre hiçbir kalıcı depoda yok.
    expect(secureStoreMap().has(SECURE_KEYS.pendingVerification)).toBe(false);
    const dump = await persistentDump();
    expect(dump).not.toContain(REGISTER_PASSWORD);
    expect(dump).not.toContain('duzeltilmis-sifre');
  });

  it('bekleyen doğrulama güvenli depoda şifresiz; uygulama kapanıp açılınca (b) boş şifre alanı', async () => {
    api({ '/auth/register': () => jsonResponse(202, challengeBody()) });
    const first = await renderApp('/kayit');
    await waitForHeader('Kayıt ol');
    await fillRegisterForm();
    await press('Kayıt ol');
    await waitForHeader('Doğrulama kodunu e-postana gönderdik.');

    const stored = JSON.parse(
      secureStoreMap().get(SECURE_KEYS.pendingVerification) ?? '{}',
    ) as Record<string, unknown>;
    expect(Object.keys(stored).sort()).toEqual([
      'challengeId',
      'email',
      'resendAvailableAt',
      'savedAt',
    ]);
    expect(stored.email).toBe('elif.yilmaz@ornek.com');
    expect(await persistentDump()).not.toContain(REGISTER_PASSWORD);

    // Uygulama kapanır: bellek (şifre dahil) gider, güvenli depo kalır.
    await act(async () => {
      await first.unmount();
    });
    const pending = secureStoreMap().get(SECURE_KEYS.pendingVerification)!;
    const installId = secureStoreMap().get(SECURE_KEYS.installId);
    await resetApp();
    secureStoreMap().set(SECURE_KEYS.pendingVerification, pending);
    if (installId) secureStoreMap().set(SECURE_KEYS.installId, installId);
    const { requests } = api({ '/auth/verify-email': () => jsonResponse(200, sessionBody()) });
    await renderApp();

    // S-01 → H-03 (b): şifre alanı görünür ve boş; ipucu ve "Şifremi unuttum" var.
    await waitForHeader('Doğrulama kodunu e-postana gönderdik.');
    expect(screen.getByLabelText('Şifre')).toHaveDisplayValue('');
    expect(screen.getByText('Hesabı senin açtığını bilmemiz için soruyoruz.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Şifremi unuttum' })).toBeTruthy();
    // Alan varken 6. rakamda kendiliğinden gönderim yok; boş şifreyle "Doğrula" pasif.
    await type('6 haneli kod', '481920');
    expect(calls(requests, '/auth/verify-email')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Doğrula' })).toBeDisabled();

    // 8 karakterden kısa şifre istemcide yakalanır, deneme harcanmaz.
    await type('Şifre', 'kisa');
    await press('Doğrula');
    expect(screen.getByText('En az 8 karakter.')).toBeTruthy();
    expect(calls(requests, '/auth/verify-email')).toHaveLength(0);

    await type('Şifre', REGISTER_PASSWORD);
    await press('Doğrula');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Gardırop' })).toBeSelected());
    expect(bodyOf(calls(requests, '/auth/verify-email')[0]!)).toEqual({
      challengeId: CHALLENGE_1,
      code: '481920',
      password: REGISTER_PASSWORD,
    });
    expect(await persistentDump()).not.toContain(REGISTER_PASSWORD);
  });

  it('kayıt hataları: kullanıcı adı alınmış alanın altında; kayıt kapalıyken düğme pasif', async () => {
    let call = 0;
    api({
      '/auth/register': () => {
        call += 1;
        return call === 1
          ? error(409, 'USERNAME_TAKEN', 'Bu kullanıcı adı alınmış.')
          : error(
              503,
              'REGISTRATION_UNAVAILABLE',
              'Şu an yeni kayıt alamıyoruz, daha sonra tekrar dene.',
              {
                'Retry-After': '3600',
              },
            );
      },
    });
    await renderApp('/kayit');
    await waitForHeader('Kayıt ol');
    await fillRegisterForm();
    await press('Kayıt ol');
    await waitFor(() => expect(screen.getByText('Bu kullanıcı adı alınmış.')).toBeTruthy());
    await type('Kullanıcı adı', 'elif_2');
    expect(screen.queryByText('Bu kullanıcı adı alınmış.')).toBeNull();
    await press('Kayıt ol');
    await waitFor(() =>
      expect(screen.getByText('Şu an yeni kayıt alamıyoruz, daha sonra tekrar dene.')).toBeTruthy(),
    );
    expect(screen.getByRole('button', { name: 'Kayıt ol' })).toBeDisabled();
  });

  it('aynı form yeniden gönderilince aynı Idempotency-Key, değişince yeni', async () => {
    let fail = true;
    const { requests } = api({
      '/auth/register': () => {
        if (fail) throw new TypeError('Network request failed');
        return jsonResponse(202, challengeBody());
      },
    });
    await renderApp('/kayit');
    await waitForHeader('Kayıt ol');
    await fillRegisterForm();
    await press('Kayıt ol');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Tekrar dene' })).toBeTruthy());
    await press('Tekrar dene');
    await waitFor(() => expect(calls(requests, '/auth/register')).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Tekrar dene' })).toBeTruthy());
    // Sözleşme 5.1 (rev. 1.12.7, K2): anahtar ve form yalnız bellekte; yanıtsız denemeden sonra
    // hiçbir kalıcı depoda (güvenli depo, AsyncStorage, sorgu/mutation önbelleği) yoktur.
    const pendingKey = calls(requests, '/auth/register')[0]!.headers['Idempotency-Key']!;
    const dumpAfterFailure = await persistentDump();
    expect(dumpAfterFailure).not.toContain(pendingKey);
    expect(dumpAfterFailure).not.toContain(REGISTER_PASSWORD);
    expect(dumpAfterFailure).not.toContain('elifyilmaz');
    await type('Görünen ad', 'Elif Y.');
    fail = false;
    await press('Kayıt ol');
    await waitForHeader('Doğrulama kodunu e-postana gönderdik.');
    const keys = calls(requests, '/auth/register').map((r) => r.headers['Idempotency-Key']);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
    expect(await persistentDump()).not.toContain(keys[2]!);
  });

  it('5.1 K2: uygulama yeniden açılınca (bellek sıfır) aynı form yeni anahtarla gider', async () => {
    let fail = true;
    const { requests } = api({
      '/auth/register': () => {
        if (fail) throw new TypeError('Network request failed');
        return jsonResponse(202, challengeBody());
      },
    });
    await renderApp('/kayit');
    await waitForHeader('Kayıt ol');
    await fillRegisterForm();
    await press('Kayıt ol');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Tekrar dene' })).toBeTruthy());
    const firstKey = calls(requests, '/auth/register')[0]!.headers['Idempotency-Key']!;
    expect(await persistentDump()).not.toContain(firstKey);
    // Uygulama kapanır: bellek gider, güvenli depo kalır (AsyncStorage'da anahtar yok, yukarıda).
    await act(async () => {
      await screen.unmount();
    });
    const secure = new Map(secureStoreMap());
    await resetApp();
    for (const [k, v] of secure) secureStoreMap().set(k, v);
    await renderApp('/kayit');
    await waitForHeader('Kayıt ol');
    await fillRegisterForm();
    fail = false;
    await press('Kayıt ol');
    await waitForHeader('Doğrulama kodunu e-postana gönderdik.');
    const keys = calls(requests, '/auth/register').map((r) => r.headers['Idempotency-Key']);
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(firstKey);
  });

  it('istemci denetimi: geçersiz kullanıcı adı yardım metni hata hâline döner, istek gitmez', async () => {
    const { requests } = api({});
    await renderApp('/kayit');
    await waitForHeader('Kayıt ol');
    await fillRegisterForm();
    await type('Kullanıcı adı', 'çağrı');
    await press('Kayıt ol');
    expect(calls(requests, '/auth/register')).toHaveLength(0);
    // Yardım metni aynı yazıyla uyarı (alert) olarak görünür.
    expect(
      screen.getByRole('alert', {
        name: '3-20 karakter. Yalnız İngilizce harf, rakam ve alt çizgi (_).',
      }),
    ).toBeTruthy();
  });

  it('Y1j: geçersiz e-posta H-04/H-05 metnini ("Geçerli bir e-posta adresi yaz.") göstermez; yardım metni hata hâline döner', async () => {
    const { requests } = api({});
    await renderApp('/kayit');
    await waitForHeader('Kayıt ol');
    await fillRegisterForm();
    await type('E-posta', 'elif-ornek');
    await press('Kayıt ol');
    expect(calls(requests, '/auth/register')).toHaveLength(0);
    // Kayıt ekranı istemci denetiminde yeni metin üretmez: alanın kendi yardım metni uyarı olur.
    expect(screen.getByRole('alert', { name: 'Doğrulama kodu bu adrese gelir.' })).toBeTruthy();
    expect(screen.queryByText('Geçerli bir e-posta adresi yaz.')).toBeNull();
    await type('E-posta', 'elif@ornek.com');
    expect(screen.queryByRole('alert', { name: 'Doğrulama kodu bu adrese gelir.' })).toBeNull();
    expect(screen.getByText('Doğrulama kodu bu adrese gelir.')).toBeTruthy();
  });
});

describe('H-04 → H-03 (c) ve hata durumları', () => {
  it('girişte yazılan şifre H-03 alanında dolu gelir; başlık nötr cümle', async () => {
    const { requests } = api({
      '/auth/verify-email/resend': () => jsonResponse(202, challengeBody(CHALLENGE_2)),
      '/auth/verify-email': () => jsonResponse(200, sessionBody()),
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await type('E-posta veya kullanıcı adı', 'elif@ornek.com');
    await type('Şifre', LOGIN_PASSWORD);
    await press('Kodu yeniden gönder');
    await waitForHeader('Kodu yeniden gönder');
    // Bekleyen doğrulama yok: e-posta boş gelir (g2-hesap-6).
    expect(screen.getByLabelText('E-posta')).toHaveDisplayValue('');
    await type('E-posta', 'Elif@Ornek.com');
    await press('Kodu gönder');

    await waitForHeader('Bu adresle doğrulanmamış bir hesap varsa kodu gönderdik.');
    expect(screen.queryByText('Doğrulama kodunu e-postana gönderdik.')).toBeNull();
    expect(bodyOf(calls(requests, '/auth/verify-email/resend')[0]!)).toEqual({
      email: 'elif@ornek.com',
    });
    expect(screen.getByLabelText('Şifre')).toHaveDisplayValue(LOGIN_PASSWORD);
    await type('6 haneli kod', '730114');
    expect(calls(requests, '/auth/verify-email')).toHaveLength(0);
    await press('Doğrula');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Gardırop' })).toBeSelected());
    expect(bodyOf(calls(requests, '/auth/verify-email')[0]!)).toEqual({
      challengeId: CHALLENGE_2,
      code: '730114',
      password: LOGIN_PASSWORD,
    });
    expect(await persistentDump()).not.toContain(LOGIN_PASSWORD);
  });

  it('süresi dolan kod: kutular kırmızı, "Doğrula" pasif; yeni kod sonrası açılır', async () => {
    // Bekleme süresi 0: yeniden gönderme hemen açık (sayaç ayrı testte, 1:00).
    const { requests } = api({
      '/auth/verify-email/resend': () => jsonResponse(202, challengeBody(CHALLENGE_2, 0)),
      '/auth/verify-email': () => error(400, 'CODE_EXPIRED', 'Kodun süresi doldu. Yeni kod iste.'),
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await press('Kodu yeniden gönder');
    await waitForHeader('Kodu yeniden gönder');
    await type('E-posta', 'elif@ornek.com');
    await press('Kodu gönder');
    await waitForHeader('Bu adresle doğrulanmamış bir hesap varsa kodu gönderdik.');
    await type('Şifre', LOGIN_PASSWORD);
    await type('6 haneli kod', '111111');
    await press('Doğrula');
    await waitFor(() =>
      expect(screen.getByText('Kodun süresi doldu. Yeni kod iste.')).toBeTruthy(),
    );
    expect(screen.getByRole('button', { name: 'Doğrula' })).toBeDisabled();
    await press('Kodu yeniden gönder');
    await waitFor(() =>
      expect(screen.queryByText('Kodun süresi doldu. Yeni kod iste.')).toBeNull(),
    );
    expect(screen.getByLabelText('6 haneli kod')).toHaveDisplayValue('');
    expect(calls(requests, '/auth/verify-email/resend')).toHaveLength(2);
  });

  it('IP sınırı (429): saat simgeli kutu, "Doğrula" Retry-After boyunca pasif', async () => {
    api({
      '/auth/verify-email/resend': () => jsonResponse(202, challengeBody(CHALLENGE_2)),
      '/auth/verify-email': () =>
        error(429, 'RATE_LIMITED', 'Çok fazla istek gönderdin, biraz sonra tekrar dene.', {
          'Retry-After': '120',
        }),
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await type('Şifre', LOGIN_PASSWORD);
    await press('Kodu yeniden gönder');
    await type('E-posta', 'elif@ornek.com');
    await press('Kodu gönder');
    await waitForHeader('Bu adresle doğrulanmamış bir hesap varsa kodu gönderdik.');
    await type('6 haneli kod', '903317');
    await press('Doğrula');
    await waitFor(() =>
      expect(screen.getByText('Çok fazla istek gönderdin, biraz sonra tekrar dene.')).toBeTruthy(),
    );
    expect(screen.getByRole('button', { name: 'Doğrula' })).toBeDisabled();
    // Rakamlar silinmez.
    expect(screen.getByLabelText('6 haneli kod')).toHaveDisplayValue('903317');
  });
});

describe('H-05 → H-06 → H-01', () => {
  it('sıfırlama başarısı: "Şifren değişti…" kutusu, tanımlayıcıda e-posta, şifre boş', async () => {
    const { requests } = api({
      '/auth/password-reset/request': () => jsonResponse(202, challengeBody(CHALLENGE_1, 60, 3600)),
      '/auth/password-reset/confirm': (request) => {
        const body = bodyOf(request);
        return body.code === '730114'
          ? new Response(null, { status: 204 })
          : error(400, 'INVALID_CODE', 'Kod hatalı.');
      },
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await type('E-posta veya kullanıcı adı', 'Elif@Ornek.com');
    await press('Şifremi unuttum');
    await waitForHeader('Şifremi unuttum');
    // Girişte yazılan e-posta taşınır.
    expect(screen.getByLabelText('E-posta')).toHaveDisplayValue('Elif@Ornek.com');
    await press('Kod gönder');

    await waitForHeader('Yeni şifre');
    expect(screen.getByText('Bu adres kayıtlıysa sıfırlama kodu gönderdik.')).toBeTruthy();
    expect(screen.getByText('elif@ornek.com · Kod 1 saat geçerli.')).toBeTruthy();
    expect(bodyOf(calls(requests, '/auth/password-reset/request')[0]!)).toEqual({
      email: 'elif@ornek.com',
    });

    // Kısa şifre istemcide yakalanır (deneme harcanmaz).
    await type('6 haneli kod', '730114');
    await type('Yeni şifre', 'kisa');
    await press('Şifreyi değiştir');
    expect(calls(requests, '/auth/password-reset/confirm')).toHaveLength(0);
    expect(screen.getByRole('alert', { name: 'En az 8 karakter.' })).toBeTruthy();

    // Yanlış kod: sözleşme metni kodun altında.
    await type('6 haneli kod', '000000');
    await type('Yeni şifre', 'yeni-uzun-sifre');
    await press('Şifreyi değiştir');
    await waitFor(() => expect(screen.getByText('Kod hatalı.')).toBeTruthy());

    await type('6 haneli kod', '730114');
    await press('Şifreyi değiştir');
    await waitForHeader('Giriş yap');
    expect(screen.getByText('Şifren değişti. Yeni şifrenle giriş yap.')).toBeTruthy();
    expect(screen.getByLabelText('E-posta veya kullanıcı adı')).toHaveDisplayValue(
      'elif@ornek.com',
    );
    expect(screen.getByLabelText('Şifre')).toHaveDisplayValue('');
    expect(bodyOf(calls(requests, '/auth/password-reset/confirm')[1]!)).toEqual({
      challengeId: CHALLENGE_1,
      code: '730114',
      newPassword: 'yeni-uzun-sifre',
    });
    expect(await persistentDump()).not.toContain('yeni-uzun-sifre');
  });
});

describe('H-04 / H-05 e-posta alan hatası (Y1j emailInvalid)', () => {
  it.each([
    ['Kodu yeniden gönder', 'Kodu gönder', '/auth/verify-email/resend'],
    ['Şifremi unuttum', 'Kod gönder', '/auth/password-reset/request'],
  ])(
    '%s: geçersiz adres alanın altında "Geçerli bir e-posta adresi yaz.", istek gitmez; yazınca kalkar',
    async (link, submit, path) => {
      const { requests } = api({
        [path]: () => jsonResponse(202, challengeBody(CHALLENGE_2)),
      });
      await renderApp();
      await waitForHeader('Giriş yap');
      await press(link);
      await waitForHeader(link);
      await type('E-posta', 'elif-ornek');
      await press(submit);
      expect(screen.getByRole('alert', { name: 'Geçerli bir e-posta adresi yaz.' })).toBeTruthy();
      expect(screen.queryByText('Gönderilen bilgiler geçersiz.')).toBeNull();
      expect(calls(requests, path)).toHaveLength(0);
      await type('E-posta', 'elif@ornek.com');
      expect(screen.queryByText('Geçerli bir e-posta adresi yaz.')).toBeNull();
    },
  );
});
