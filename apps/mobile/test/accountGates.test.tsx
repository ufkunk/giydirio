// M2b: S-05 yasal kabul, S-06 askı, S-07 paylaşımın kaldırıldı, "Hesabımı sil" (M6a: Y-08 formu;
// S-02/S-05/S-06'dan pencere olarak) ve M2a açık
// küçükleri (K1 yeniden gönderme 429 kutusu, K4 güvenli depo yazım hatası, K6 hata kodu testleri).
// Gerçek kök yerleşim + expo-router + sahte fetch.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router } from 'expo-router';
import { act, fireEvent, screen, waitFor, within } from 'expo-router/testing-library';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { Linking } from 'react-native';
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

jest.mock('expo-web-browser', () => ({
  openBrowserAsync: jest.fn(() => Promise.resolve({ type: 'dismiss' })),
}));

const PASSWORD = 'uzun-bir-sifre-1';
const ALERT_ID_1 = '7d1e2f3a-4b5c-4d6e-8f70-112233445566';
const ALERT_ID_2 = '8e2f3a4b-5c6d-4e7f-9a81-223344556677';
const ALERT_ID_3 = '9f3a4b5c-6d7e-4f80-8b92-334455667788';

type Route = (request: RecordedRequest) => Response | Promise<Response>;

function api(routes: Record<string, Route>, meta: Route = () => jsonResponse(200, META)) {
  return mockFetch((request) => {
    const path = request.url.replace(/^.*\/api\/v1/, '');
    if (path === '/meta') return meta(request);
    const handler = routes[path];
    if (handler) return handler(request);
    return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Bulunamadı.' } });
  });
}

function error(
  status: number,
  code: string,
  message: string,
  extra: { headers?: Record<string, string>; details?: Record<string, unknown> } = {},
) {
  return jsonResponse(status, { error: { code, message, details: extra.details } }, extra.headers);
}

function bodyOf(request: RecordedRequest): Record<string, unknown> {
  return JSON.parse(request.body ?? '{}') as Record<string, unknown>;
}

function calls(requests: RecordedRequest[], path: string): RecordedRequest[] {
  return requests.filter((r) => r.url.endsWith(`/api/v1${path}`));
}

type MeOverrides = {
  pendingDocuments?: string[];
  firstAcceptance?: boolean;
  pendingAlerts?: { notificationId: string; type: string; createdAt: string }[];
};

function meBody(overrides: MeOverrides = {}) {
  const base = sessionBody().me;
  return {
    ...base,
    legal: {
      pendingDocuments: overrides.pendingDocuments ?? [],
      firstAcceptance: overrides.firstAcceptance ?? false,
    },
    pendingAlerts: overrides.pendingAlerts ?? [],
  };
}

function alert(id: string) {
  return { notificationId: id, type: 'SHARE_REMOVED', createdAt: '2026-12-14T10:00:00.000Z' };
}

const metaWithVersions = (terms: number, guidelines: number) => ({
  ...META,
  legal: {
    ...META.legal,
    TERMS_OF_USE: { ...META.legal.TERMS_OF_USE, version: terms },
    COMMUNITY_GUIDELINES: { ...META.legal.COMMUNITY_GUIDELINES, version: guidelines },
  },
});

async function type(label: string, text: string) {
  await fireEvent.changeText(screen.getByLabelText(label), text);
}

async function press(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
}

async function waitForHeader(name: string) {
  await waitFor(() => expect(screen.getByRole('header', { name })).toBeTruthy());
}

const openBrowser = jest.mocked(WebBrowser.openBrowserAsync);

/** Kalıcı depoların (güvenli depo + AsyncStorage) anahtar ve değerleri tek metin (auth.test ile aynı). */
async function persistentDump(): Promise<string> {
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
  openBrowser.mockClear();
});

afterEach(() => {
  appQueryClient.clear();
  jest.restoreAllMocks();
});

describe('S-05 Yasal kabul', () => {
  it('güncelleme hâli: iki belge, ana sekmelerden önce; belge açılır, kutu işaretlenince kabul → sekmeler', async () => {
    seedSession();
    const { requests } = api(
      {
        '/me': () =>
          jsonResponse(200, {
            me: meBody({ pendingDocuments: ['TERMS_OF_USE', 'COMMUNITY_GUIDELINES'] }),
          }),
        '/me/legal-acceptances': () => jsonResponse(200, { me: meBody() }),
      },
      () => jsonResponse(200, metaWithVersions(2, 2)),
    );
    await renderApp();
    await waitForHeader('Sözleşmeleri onayla');
    expect(
      screen.getByText('Devam etmek için güncellenen sözleşmeyi kabul etmelisin.'),
    ).toBeTruthy();
    // Alt sekme yok; geri yok.
    expect(screen.queryByRole('tab', { name: 'Akış' })).toBeNull();
    expect(screen.getAllByText('Sürüm 2 · okumak için dokun')).toHaveLength(2);
    // İlk kabul cümlesi bu hâlde yok.
    expect(screen.queryByText(/KVKK aydınlatma metninde/)).toBeNull();

    // Belge satırı uygulama içi tarayıcıda açılır.
    await fireEvent.press(screen.getByRole('link', { name: 'Kullanıcı sözleşmesi' }));
    await waitFor(() => expect(openBrowser).toHaveBeenCalledWith(META.legal.TERMS_OF_USE.url));

    const accept = () => screen.getByRole('button', { name: 'Kabul et ve devam et' });
    expect(accept()).toBeDisabled();
    // Bağlantı olmayan metne dokunmak kutuyu işaretler.
    await fireEvent.press(screen.getByText(/okudum, kabul ediyorum\.$/));
    expect(
      screen.getByRole('checkbox', {
        name: 'Kullanıcı sözleşmesini ve Topluluk kurallarını okudum, kabul ediyorum.',
      }),
    ).toBeChecked();
    expect(accept()).toBeEnabled();
    await fireEvent.press(accept());

    await waitForHeader('Akış');
    const [acceptance] = calls(requests, '/me/legal-acceptances');
    expect(bodyOf(acceptance!)).toEqual({
      accepted: { TERMS_OF_USE: 2, COMMUNITY_GUIDELINES: 2 },
    });
    expect(acceptance!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('ilk kabul hâli (firstAcceptance): hoş geldin başlığı + KVKK/Gizlilik bilgilendirmesi', async () => {
    seedSession();
    api({
      '/me': () =>
        jsonResponse(200, {
          me: meBody({
            pendingDocuments: ['TERMS_OF_USE', 'COMMUNITY_GUIDELINES'],
            firstAcceptance: true,
          }),
        }),
    });
    await renderApp();
    await waitForHeader("Giydirio'ya hoş geldin");
    expect(
      screen.getByText(
        'Devam etmek için Kullanıcı sözleşmesini ve Topluluk kurallarını kabul etmelisin.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/güncellenen/)).toBeNull();
    await fireEvent.press(screen.getByRole('link', { name: 'KVKK aydınlatma metninde' }));
    await waitFor(() => expect(openBrowser).toHaveBeenCalledWith(META.legal.KVKK_NOTICE.url));
    // Doğum tarihi sorulmaz.
    expect(screen.queryByText('Doğum tarihi')).toBeNull();
  });

  it('409 LEGAL_VERSION_MISMATCH: meta yenilenir, kutu boşalır, metin; sessiz yineleme yok', async () => {
    seedSession();
    let metaVersion = 2;
    let acceptCount = 0;
    const { requests } = api(
      {
        '/me': () =>
          jsonResponse(200, { me: meBody({ pendingDocuments: ['COMMUNITY_GUIDELINES'] }) }),
        '/me/legal-acceptances': () => {
          acceptCount += 1;
          if (acceptCount === 1) {
            metaVersion = 3;
            return error(409, 'LEGAL_VERSION_MISMATCH', 'Sözleşme güncellendi, yeniden oku.');
          }
          return jsonResponse(200, { me: meBody() });
        },
      },
      () => jsonResponse(200, metaWithVersions(1, metaVersion)),
    );
    await renderApp();
    await waitForHeader('Sözleşmeleri onayla');
    // Tek belge: kutu metni yalnız o belgeyle kurulur.
    const consent = () =>
      screen.getByRole('checkbox', { name: 'Topluluk kurallarını okudum, kabul ediyorum.' });
    expect(screen.queryByText('Kullanıcı sözleşmesi')).toBeNull();
    await fireEvent.press(consent());
    await press('Kabul et ve devam et');

    await waitFor(() =>
      expect(screen.getByText('Sözleşme güncellendi, yeniden oku.')).toBeTruthy(),
    );
    expect(consent()).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Kabul et ve devam et' })).toBeDisabled();
    await waitFor(() => expect(screen.getByText('Sürüm 3 · okumak için dokun')).toBeTruthy());
    expect(calls(requests, '/me/legal-acceptances')).toHaveLength(1);

    await fireEvent.press(consent());
    expect(screen.queryByText('Sözleşme güncellendi, yeniden oku.')).toBeNull();
    await press('Kabul et ve devam et');
    await waitForHeader('Akış');
    expect(bodyOf(calls(requests, '/me/legal-acceptances')[1]!)).toEqual({
      accepted: { COMMUNITY_GUIDELINES: 3 },
    });
  });

  it('oturum açıkken 403 LEGAL_ACCEPTANCE_REQUIRED → me yenilenir → S-05', async () => {
    seedSession();
    let changed = false;
    api({
      '/me': () =>
        jsonResponse(200, {
          me: meBody({ pendingDocuments: changed ? ['TERMS_OF_USE'] : [] }),
        }),
      '/wardrobe/items': () => {
        changed = true;
        return error(
          403,
          'LEGAL_ACCEPTANCE_REQUIRED',
          'Devam etmek için güncellenen sözleşmeyi kabul etmelisin.',
          { details: { pendingDocuments: ['TERMS_OF_USE'] } },
        );
      },
    });
    await renderApp();
    await waitForHeader('Akış');
    await act(async () => {
      await apiRequest('/wardrobe/items').catch(() => undefined);
    });
    await waitForHeader('Sözleşmeleri onayla');
    expect(screen.queryByRole('tab', { name: 'Akış' })).toBeNull();
  });

  it('girişte bekleyen belge varsa sekmeler hiç açılmadan S-05', async () => {
    api({
      '/auth/login': () =>
        jsonResponse(200, {
          ...sessionBody(),
          me: meBody({ pendingDocuments: ['TERMS_OF_USE'] }),
        }),
      '/me': () => jsonResponse(200, { me: meBody({ pendingDocuments: ['TERMS_OF_USE'] }) }),
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await type('E-posta veya kullanıcı adı', 'Ayse_K');
    await type('Şifre', PASSWORD);
    await press('Giriş yap');
    await waitForHeader('Sözleşmeleri onayla');
    expect(screen.queryByRole('tab', { name: 'Akış' })).toBeNull();
  });

  it('"Çıkış yap" Y-07 onay penceresi; onayda giriş ekranı', async () => {
    seedSession();
    api({
      '/me': () => jsonResponse(200, { me: meBody({ pendingDocuments: ['TERMS_OF_USE'] }) }),
      '/auth/logout': () => new Response(null, { status: 204 }),
    });
    await renderApp();
    await waitForHeader('Sözleşmeleri onayla');
    await fireEvent.press(screen.getByTestId('legal-sign-out'));
    await waitForHeader('Çıkış yapılsın mı?');
    await fireEvent.press(screen.getByTestId('sign-out-dialog-confirm'));
    await waitForHeader('Giriş yap');
    expect(secureStoreMap().has(SECURE_KEYS.sessionToken)).toBe(false);
  });

  it('"Hesabımı sil" Y-08 (6.7, oturumlu): 204 → yerel veri silinir, H-01 başarı kutusu', async () => {
    seedSession();
    const { requests } = api({
      '/me': () => jsonResponse(200, { me: meBody({ pendingDocuments: ['TERMS_OF_USE'] }) }),
      '/me/account-deletion': () => new Response(null, { status: 204 }),
    });
    await renderApp();
    await waitForHeader('Sözleşmeleri onayla');
    await fireEvent.press(screen.getByTestId('legal-delete-account'));
    await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
    // Oturumlu kip: tanımlayıcı alanı ve askı uyarısı yok; kullanıcı adı istisna cümlesinde.
    expect(screen.queryByLabelText('E-posta veya kullanıcı adı')).toBeNull();
    expect(screen.queryByTestId('delete-suspended-warning')).toBeNull();
    expect(screen.getByText(/Kullanıcı adın \(@Ayse_K\) başkası alamasın/)).toBeTruthy();
    await type('Şifre', PASSWORD);
    await fireEvent.press(screen.getByTestId('delete-confirm'));
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitForHeader('Giriş yap');
    expect(
      screen.getByText(
        'Hesabın ve verilerin silindi. Yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir.',
      ),
    ).toBeTruthy();
    expect(bodyOf(calls(requests, '/me/account-deletion')[0]!)).toEqual({
      password: PASSWORD,
      confirm: true,
    });
    expect(secureStoreMap().has(SECURE_KEYS.sessionToken)).toBe(false);
    expect(secureStoreMap().has(SECURE_KEYS.cacheOwner)).toBe(false);
    expect(screen.queryByTestId('delete-account-modal')).toBeNull();
    expect(await persistentDump()).not.toContain(PASSWORD);
  });
});

describe('S-06 Askı', () => {
  async function loginSuspended(details: Record<string, unknown> | undefined) {
    const result = api({
      '/auth/login': () =>
        error(403, 'ACCOUNT_SUSPENDED', 'Hesabın kurallara aykırılık nedeniyle askıya alındı.', {
          details,
        }),
      '/auth/account-deletion': () => new Response(null, { status: 204 }),
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await type('E-posta veya kullanıcı adı', 'elif_y');
    await type('Şifre', PASSWORD);
    await press('Giriş yap');
    await waitForHeader('Hesabın kurallara aykırılık nedeniyle askıya alındı.');
    return result;
  }

  it('askı ekranı: metin, destek adresi (mailto), başka ekran yok, jeton yok', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await loginSuspended({ supportEmail: 'destek@giydirio.test' });
    expect(screen.getByText('Bir yanlışlık olduğunu düşünüyorsan bize yaz.')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Akış' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Giriş yap' })).toBeNull();
    expect(secureStoreMap().has(SECURE_KEYS.sessionToken)).toBe(false);
    await fireEvent.press(screen.getByRole('link', { name: 'Destek: destek@giydirio.test' }));
    expect(openURL).toHaveBeenCalledWith('mailto:destek@giydirio.test');
    // Şifre hiçbir kalıcı depoda yok (anahtarlar ve değerler).
    expect(await persistentDump()).not.toContain(PASSWORD);
  });

  it('askıdayken başka ekrana geçilemez (router.push("/giris") etkisiz)', async () => {
    await loginSuspended({ supportEmail: 'destek@giydirio.test' });
    await act(async () => {
      router.push('/giris');
    });
    await act(async () => {
      router.push('/');
    });
    expect(
      screen.getByRole('header', { name: 'Hesabın kurallara aykırılık nedeniyle askıya alındı.' }),
    ).toBeTruthy();
    expect(screen.queryByRole('header', { name: 'Giriş yap' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Akış' })).toBeNull();
  });

  it("details yoksa destek adresi meta'dan gelir", async () => {
    await loginSuspended(undefined);
    expect(screen.getByText(META.supportEmail)).toBeTruthy();
  });

  it('"Çıkış" onaysız giriş ekranına döner', async () => {
    await loginSuspended({ supportEmail: 'destek@giydirio.test' });
    await press('Çıkış');
    await waitForHeader('Giriş yap');
    expect(screen.getByLabelText('E-posta veya kullanıcı adı')).toHaveDisplayValue('');
  });

  it('"Hesabımı sil" Y-08 oturumsuz (5.8): tanımlayıcı dolu, askı uyarısı; 204 → H-01 kutusu, eski veri silinir', async () => {
    const { requests } = await loginSuspended({ supportEmail: 'destek@giydirio.test' });
    secureStoreMap().set(SECURE_KEYS.cacheOwner, 'eski-kullanici');
    await AsyncStorage.setItem('kombin.query-cache', '{"owner":"eski-kullanici"}');
    await press('Hesabımı sil');
    await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
    expect(openBrowser).not.toHaveBeenCalled();
    expect(screen.getByLabelText('E-posta veya kullanıcı adı')).toHaveDisplayValue('elif_y');
    expect(screen.getByLabelText('Şifre')).toHaveDisplayValue('');
    expect(
      screen.getByText('Hesabın askıdayken silinirse aynı e-postayla 1 yıl yeni hesap açılamaz.'),
    ).toBeTruthy();
    // Oturumsuz formda kullanıcı adı parantezi yok.
    expect(screen.getByText(/^Kullanıcı adın başkası alamasın/)).toBeTruthy();
    const submit = () => screen.getByTestId('delete-submit');
    expect(submit()).toBeDisabled();
    expect(
      screen.getByText(
        'Silmek için e-posta adresini veya kullanıcı adını ve şifreni yaz, onay kutusunu işaretle.',
      ),
    ).toBeTruthy();
    await type('Şifre', PASSWORD);
    expect(submit()).toBeDisabled();
    await fireEvent.press(screen.getByTestId('delete-confirm'));
    expect(submit()).toBeEnabled();

    await fireEvent.press(submit());
    await waitForHeader('Giriş yap');
    expect(
      screen.getByText(
        'Hesabın ve verilerin silindi. Yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir.',
      ),
    ).toBeTruthy();
    const [deletion] = calls(requests, '/auth/account-deletion');
    expect(bodyOf(deletion!)).toEqual({ identifier: 'elif_y', password: PASSWORD, confirm: true });
    expect(deletion!.headers.Authorization).toBeUndefined();
    expect(secureStoreMap().has(SECURE_KEYS.cacheOwner)).toBe(false);
    expect(await AsyncStorage.getItem('kombin.query-cache')).toBeNull();
    expect(await persistentDump()).not.toContain(PASSWORD);

    // Kutu başka ekrana geçince kalkar.
    await press('Kayıt ol');
    await waitForHeader('Kayıt ol');
    await act(async () => {
      router.back();
    });
    await waitForHeader('Giriş yap');
    expect(screen.queryByTestId('notice-account-deleted')).toBeNull();
  });

  it('Y-08 oturumsuz: 401 kutuda (alan söylenmez), şifre boşalır; 429 LOGIN_LOCKED girişle ortak kilit', async () => {
    let attempts = 0;
    api({
      '/auth/login': () =>
        error(403, 'ACCOUNT_SUSPENDED', 'Hesabın kurallara aykırılık nedeniyle askıya alındı.', {
          details: { supportEmail: 'destek@giydirio.test' },
        }),
      '/auth/account-deletion': () => {
        attempts += 1;
        return attempts === 1
          ? error(401, 'INVALID_CREDENTIALS', 'E-posta/kullanıcı adı veya şifre hatalı.')
          : error(429, 'LOGIN_LOCKED', 'Çok fazla hatalı deneme. 15 dakika sonra tekrar dene.', {
              headers: { 'Retry-After': '900' },
            });
      },
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await type('E-posta veya kullanıcı adı', 'elif_y');
    await type('Şifre', PASSWORD);
    await press('Giriş yap');
    await waitForHeader('Hesabın kurallara aykırılık nedeniyle askıya alındı.');
    await press('Hesabımı sil');
    await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
    await type('Şifre', 'yanlis-sifre-1');
    await fireEvent.press(screen.getByTestId('delete-confirm'));
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitFor(() =>
      expect(screen.getByText('E-posta/kullanıcı adı veya şifre hatalı.')).toBeTruthy(),
    );
    expect(screen.getByLabelText('Şifre')).toHaveDisplayValue('');
    expect(screen.getByTestId('delete-confirm')).toBeChecked();

    await type('Şifre', 'yanlis-sifre-2');
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitFor(() =>
      expect(
        screen.getByText('Çok fazla hatalı deneme. 15 dakika sonra tekrar dene.'),
      ).toBeTruthy(),
    );
    expect(screen.getByTestId('delete-submit')).toBeDisabled();
    expect(attempts).toBe(2);

    // Geri: pencere kapanır, askı ekranı kalır.
    await fireEvent.press(screen.getByRole('button', { name: 'Geri' }));
    await waitFor(() => expect(screen.queryByTestId('delete-account-modal')).toBeNull());
    expect(
      screen.getByRole('header', { name: 'Hesabın kurallara aykırılık nedeniyle askıya alındı.' }),
    ).toBeTruthy();
  });
});

describe('"Hesabımı sil" S-02 Güncelle ekranından (Y-08)', () => {
  it('oturum var: 6.7 sürüm denetiminden muaf, 204 → oturum ve yerel veri silinir', async () => {
    seedSession();
    secureStoreMap().set(SECURE_KEYS.cacheOwner, 'eski-kullanici');
    const { requests } = api(
      {
        '/me': () => error(426, 'APP_UPDATE_REQUIRED', 'Uygulamanın yeni sürümünü yükle.'),
        '/me/account-deletion': () => new Response(null, { status: 204 }),
      },
      () => jsonResponse(200, { ...META, minAppVersion: '999.0.0' }),
    );
    await renderApp();
    await waitForHeader('Uygulamanın yeni sürümünü yükle.');
    await press('Hesabımı sil');
    await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
    expect(openBrowser).not.toHaveBeenCalled();
    // Oturumlu kip: yalnız şifre.
    expect(screen.queryByLabelText('E-posta veya kullanıcı adı')).toBeNull();
    expect(screen.queryByTestId('delete-suspended-warning')).toBeNull();
    await type('Şifre', PASSWORD);
    await fireEvent.press(screen.getByTestId('delete-confirm'));
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitFor(() => expect(secureStoreMap().has(SECURE_KEYS.sessionToken)).toBe(false));
    expect(bodyOf(calls(requests, '/me/account-deletion')[0]!)).toEqual({
      password: PASSWORD,
      confirm: true,
    });
    expect(calls(requests, '/me/account-deletion')[0]!.headers.Authorization).toBe(
      `Bearer ${TOKEN}`,
    );
    await waitFor(() => expect(screen.queryByTestId('delete-account-modal')).toBeNull());
    expect(secureStoreMap().has(SECURE_KEYS.cacheOwner)).toBe(false);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Çıkış yap' })).toBeNull());
    expect(await persistentDump()).not.toContain(PASSWORD);
  });

  it('oturum yok: 5.8 formu boş tanımlayıcıyla, askı uyarısı yok; 204 → yerel veri silinir', async () => {
    const pending = {
      email: 'elif@ornek.com',
      challengeId: CHALLENGE_1,
      resendAvailableAt: new Date(Date.now() + 60_000).toISOString(),
      savedAt: Date.now(),
    };
    secureStoreMap().set(SECURE_KEYS.pendingVerification, JSON.stringify(pending));
    const { requests } = api(
      { '/auth/account-deletion': () => new Response(null, { status: 204 }) },
      () => jsonResponse(200, { ...META, minAppVersion: '999.0.0' }),
    );
    await renderApp();
    await waitForHeader('Uygulamanın yeni sürümünü yükle.');
    await press('Hesabımı sil');
    await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
    // Altta (S-02'nin arkasında) H-01 de çizili: alanlar pencere içinde aranır.
    const modal = within(screen.getByTestId('delete-account-modal'));
    expect(modal.getByLabelText('E-posta veya kullanıcı adı')).toHaveDisplayValue('');
    expect(screen.queryByTestId('delete-suspended-warning')).toBeNull();
    await fireEvent.changeText(
      modal.getByLabelText('E-posta veya kullanıcı adı'),
      'elif@ornek.com',
    );
    await fireEvent.changeText(modal.getByLabelText('Şifre'), PASSWORD);
    await fireEvent.press(screen.getByTestId('delete-confirm'));
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitFor(() => expect(screen.queryByTestId('delete-account-modal')).toBeNull());
    expect(bodyOf(calls(requests, '/auth/account-deletion')[0]!)).toEqual({
      identifier: 'elif@ornek.com',
      password: PASSWORD,
      confirm: true,
    });
    // Silme kesinleşti: bekleyen doğrulama dahil bütün yerel veri silinir.
    expect(secureStoreMap().has(SECURE_KEYS.pendingVerification)).toBe(false);
  });
});

describe('S-07 Paylaşımın kaldırıldı', () => {
  it('N = 1: tekil başlık ve metin; Topluluk kuralları açılır; "Tamam" okundu yapar', async () => {
    seedSession();
    const { requests } = api({
      '/me': () => jsonResponse(200, { me: meBody({ pendingAlerts: [alert(ALERT_ID_1)] }) }),
      '/notifications/read': () => new Response(null, { status: 204 }),
    });
    await renderApp();
    await waitForHeader('Paylaşımın kaldırıldı');
    expect(
      screen.getByText('Paylaşımın topluluk kurallarına aykırı bulunduğu için kaldırıldı.'),
    ).toBeTruthy();
    await press('Topluluk kuralları');
    await waitFor(() =>
      expect(openBrowser).toHaveBeenCalledWith(META.legal.COMMUNITY_GUIDELINES.url),
    );
    // Belge açılınca pencere kalır.
    expect(screen.getByRole('header', { name: 'Paylaşımın kaldırıldı' })).toBeTruthy();
    await press('Tamam');
    await waitFor(() => expect(screen.queryByTestId('removed-shares-dialog')).toBeNull());
    const [read] = calls(requests, '/notifications/read');
    expect(bodyOf(read!)).toEqual({ ids: [ALERT_ID_1] });
  });

  it('100\'den fazla bekleyen: tek "Tamam", istek 100\'erli parçalara bölünür (14.2)', async () => {
    seedSession();
    const ids = Array.from(
      { length: 101 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );
    const { requests } = api({
      '/me': () => jsonResponse(200, { me: meBody({ pendingAlerts: ids.map(alert) }) }),
      '/notifications/read': () => new Response(null, { status: 204 }),
    });
    await renderApp();
    await waitForHeader('Paylaşımların kaldırıldı');
    expect(
      screen.getByText('101 paylaşımın topluluk kurallarına aykırı bulunduğu için kaldırıldı.'),
    ).toBeTruthy();
    await press('Tamam');
    await waitFor(() => expect(calls(requests, '/notifications/read')).toHaveLength(2));
    const [first, second] = calls(requests, '/notifications/read');
    expect(bodyOf(first!)).toEqual({ ids: ids.slice(0, 100) });
    expect(bodyOf(second!)).toEqual({ ids: ids.slice(100) });
  });

  it('"Güncelle" ekranı açıkken pencere çıkmaz (K-1)', async () => {
    seedSession();
    const { requests } = api(
      { '/me': () => jsonResponse(200, { me: meBody({ pendingAlerts: [alert(ALERT_ID_1)] }) }) },
      () => jsonResponse(200, { ...META, minAppVersion: '999.0.0' }),
    );
    await renderApp();
    await waitForHeader('Uygulamanın yeni sürümünü yükle.');
    await waitFor(() => expect(calls(requests, '/me').length).toBeGreaterThan(0));
    await act(async () => {
      await appQueryClient.refetchQueries({ queryKey: ['me'] });
    });
    expect(screen.queryByTestId('removed-shares-dialog')).toBeNull();
  });

  it('N = 3: çoğul başlık, "3 paylaşımın…"; dışına dokunmak da hepsini birlikte okundu yapar', async () => {
    seedSession();
    let read = false;
    const { requests } = api({
      '/me': () =>
        jsonResponse(200, {
          me: meBody({
            pendingAlerts: read ? [] : [alert(ALERT_ID_1), alert(ALERT_ID_2), alert(ALERT_ID_3)],
          }),
        }),
      '/notifications/read': () => {
        read = true;
        return new Response(null, { status: 204 });
      },
    });
    await renderApp();
    await waitForHeader('Paylaşımların kaldırıldı');
    expect(
      screen.getByText('3 paylaşımın topluluk kurallarına aykırı bulunduğu için kaldırıldı.'),
    ).toBeTruthy();
    // Karartma ekran okuyucudan gizlidir (pencere `accessibilityViewIsModal`); dokunuşla kapanır.
    await fireEvent.press(
      screen.getByTestId('removed-shares-scrim', { includeHiddenElements: true }),
    );
    await waitFor(() => expect(screen.queryByTestId('removed-shares-dialog')).toBeNull());
    const reads = calls(requests, '/notifications/read');
    expect(reads).toHaveLength(1);
    expect(bodyOf(reads[0]!)).toEqual({ ids: [ALERT_ID_1, ALERT_ID_2, ALERT_ID_3] });
    // `me` yeniden çekilince pencere bir daha çıkmaz.
    await act(async () => {
      await appQueryClient.refetchQueries({ queryKey: ['me'] });
    });
    expect(screen.queryByTestId('removed-shares-dialog')).toBeNull();
  });

  it('okundu isteği başarısızsa uyarı okunmamış kalır, sonraki yenilemede yeniden çıkar', async () => {
    seedSession();
    api({
      '/me': () => jsonResponse(200, { me: meBody({ pendingAlerts: [alert(ALERT_ID_1)] }) }),
      '/notifications/read': () => {
        throw new TypeError('Network request failed');
      },
    });
    await renderApp();
    await waitForHeader('Paylaşımın kaldırıldı');
    await press('Tamam');
    await waitFor(() => expect(screen.queryByTestId('removed-shares-dialog')).toBeNull());
    await act(async () => {
      await appQueryClient.refetchQueries({ queryKey: ['me'] });
    });
    await waitForHeader('Paylaşımın kaldırıldı');
  });
});

describe('M2a K6: hata kodları', () => {
  async function fillRegisterForm() {
    await type('E-posta', 'elif@ornek.com');
    await type('Kullanıcı adı', 'elifyilmaz');
    await type('Görünen ad', 'Elif');
    await type('Şifre', PASSWORD);
    await fireEvent.press(screen.getByTestId('birth-date'));
    await press('Tamam');
    await fireEvent.press(screen.getByRole('checkbox'));
  }

  it('AGE_RESTRICTED: doğum tarihinin altında', async () => {
    api({
      '/auth/register': () =>
        error(422, 'AGE_RESTRICTED', 'Bu uygulamayı kullanmak için en az 16 yaşında olmalısın.'),
    });
    await renderApp('/kayit');
    await waitForHeader('Kayıt ol');
    await fillRegisterForm();
    await press('Kayıt ol');
    await waitFor(() =>
      expect(
        screen.getByText('Bu uygulamayı kullanmak için en az 16 yaşında olmalısın.'),
      ).toBeTruthy(),
    );
  });

  it('BANNED_CONTENT: details.field alanının altında; alan değişince kalkar', async () => {
    const message =
      'Bu metin topluluk kurallarına aykırı bir ifade içeriyor. Düzenleyip tekrar dene.';
    api({
      '/auth/register': () =>
        error(422, 'BANNED_CONTENT', message, { details: { field: 'displayName' } }),
    });
    await renderApp('/kayit');
    await waitForHeader('Kayıt ol');
    await fillRegisterForm();
    await press('Kayıt ol');
    await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
    await type('Görünen ad', 'Elif Y');
    expect(screen.queryByText(message)).toBeNull();
  });

  it('LEGAL_VERSION_MISMATCH (kayıt): kutu boşalır, düğme pasif, meta yeniden istenir', async () => {
    const { requests } = api({
      '/auth/register': () =>
        error(409, 'LEGAL_VERSION_MISMATCH', 'Sözleşme güncellendi, yeniden oku.'),
    });
    await renderApp('/kayit');
    await waitForHeader('Kayıt ol');
    await fillRegisterForm();
    const metaBefore = calls(requests, '/meta').length;
    await press('Kayıt ol');
    await waitFor(() =>
      expect(screen.getByText('Sözleşme güncellendi, yeniden oku.')).toBeTruthy(),
    );
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Kayıt ol' })).toBeDisabled();
    await waitFor(() => expect(calls(requests, '/meta').length).toBeGreaterThan(metaBefore));
    expect(calls(requests, '/auth/register')).toHaveLength(1);
  });

  it('REGISTRATION_NETWORK_BLOCKED: kutu + Retry-After boyunca düğme pasif', async () => {
    const message =
      'Bu ağdan şu an kayıt alınamıyor, başka bir bağlantıyla (Wi-Fi / mobil veri) dene veya biraz sonra tekrar dene.';
    api({
      '/auth/register': () =>
        error(429, 'REGISTRATION_NETWORK_BLOCKED', message, { headers: { 'Retry-After': '600' } }),
    });
    await renderApp('/kayit');
    await waitForHeader('Kayıt ol');
    await fillRegisterForm();
    await press('Kayıt ol');
    await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Kayıt ol' })).toBeDisabled();
  });

  it('CODE_LOCKED (H-03): kod altında metin, "Doğrula" pasif; yeni kod istenince açılır', async () => {
    api({
      '/auth/verify-email/resend': () => jsonResponse(202, challengeBody(CHALLENGE_2, 0)),
      '/auth/verify-email': () =>
        error(400, 'CODE_LOCKED', 'Çok fazla yanlış deneme. Yeni kod iste.'),
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await type('Şifre', PASSWORD);
    await press('Kodu yeniden gönder');
    await type('E-posta', 'elif@ornek.com');
    await press('Kodu gönder');
    await waitForHeader('Bu adresle doğrulanmamış bir hesap varsa kodu gönderdik.');
    await type('6 haneli kod', '111111');
    await press('Doğrula');
    await waitFor(() =>
      expect(screen.getByText('Çok fazla yanlış deneme. Yeni kod iste.')).toBeTruthy(),
    );
    expect(screen.getByRole('button', { name: 'Doğrula' })).toBeDisabled();
    await press('Kodu yeniden gönder');
    await waitFor(() =>
      expect(screen.queryByText('Çok fazla yanlış deneme. Yeni kod iste.')).toBeNull(),
    );
  });
});

describe('M2a K1: yeniden gönderme 429 kutusu', () => {
  const RATE = 'Çok fazla istek gönderdin, biraz sonra tekrar dene.';

  it('H-03: yeniden gönderme 429 → saat simgeli kutu görünür, sayaç başlar', async () => {
    let resendCount = 0;
    api({
      '/auth/verify-email/resend': () => {
        resendCount += 1;
        return resendCount === 1
          ? jsonResponse(202, challengeBody(CHALLENGE_2, 0))
          : error(429, 'RATE_LIMITED', RATE, { headers: { 'Retry-After': '120' } });
      },
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await type('Şifre', PASSWORD);
    await press('Kodu yeniden gönder');
    await type('E-posta', 'elif@ornek.com');
    await press('Kodu gönder');
    await waitForHeader('Bu adresle doğrulanmamış bir hesap varsa kodu gönderdik.');
    await press('Kodu yeniden gönder');
    await waitFor(() => expect(screen.getByText(RATE)).toBeTruthy());
    expect(screen.getByText('Kodu yeniden gönder: 2:00')).toBeTruthy();
  });

  it('H-06: yeniden gönderme 429 → kutu görünür', async () => {
    let count = 0;
    api({
      '/auth/password-reset/request': () => {
        count += 1;
        return count === 1
          ? jsonResponse(202, challengeBody(CHALLENGE_1, 0, 3600))
          : error(429, 'RATE_LIMITED', RATE, { headers: { 'Retry-After': '90' } });
      },
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await press('Şifremi unuttum');
    await type('E-posta', 'elif@ornek.com');
    await press('Kod gönder');
    await waitForHeader('Yeni şifre');
    await press('Kodu yeniden gönder');
    await waitFor(() => expect(screen.getByText(RATE)).toBeTruthy());
  });
});

describe('M2a K4: güvenli depoya yazım başarısız', () => {
  it('doğrulama başarılı, jeton yazılamadı: oturum bellekte açılır, kod boşa gitmez', async () => {
    const { requests } = api({
      '/auth/verify-email/resend': () => jsonResponse(202, challengeBody(CHALLENGE_2)),
      '/auth/verify-email': () => jsonResponse(200, sessionBody()),
    });
    await renderApp();
    await waitForHeader('Giriş yap');
    await type('Şifre', PASSWORD);
    await press('Kodu yeniden gönder');
    await type('E-posta', 'elif@ornek.com');
    await press('Kodu gönder');
    await waitForHeader('Bu adresle doğrulanmamış bir hesap varsa kodu gönderdik.');

    const realSet = jest.mocked(SecureStore.setItemAsync).getMockImplementation()!;
    jest
      .mocked(SecureStore.setItemAsync)
      .mockImplementation((key, value, options) =>
        key === SECURE_KEYS.sessionToken || key === SECURE_KEYS.cacheOwner
          ? Promise.reject(new Error('keychain'))
          : realSet(key, value, options),
      );
    try {
      await type('6 haneli kod', '730114');
      await press('Doğrula');
      await waitFor(() => expect(screen.getByRole('tab', { name: 'Gardırop' })).toBeSelected());
    } finally {
      jest.mocked(SecureStore.setItemAsync).mockImplementation(realSet);
    }
    expect(calls(requests, '/auth/verify-email')).toHaveLength(1);
    // Jeton hiçbir kalıcı depoda yok; bekleyen doğrulama silindi.
    expect(secureStoreMap().has(SECURE_KEYS.sessionToken)).toBe(false);
    expect(secureStoreMap().has(SECURE_KEYS.pendingVerification)).toBe(false);
    await act(async () => {
      await queryPersister.flush();
    });
    const keys = await AsyncStorage.getAllKeys();
    const values = (await AsyncStorage.multiGet(keys)).map(([, v]) => v ?? '').join('\n');
    expect(values).not.toContain(TOKEN);
    // Oturum bellekte çalışır: sonraki istek jetonla gider.
    await act(async () => {
      await apiRequest('/me').catch(() => undefined);
    });
    expect(calls(requests, '/me').at(-1)?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });
});
