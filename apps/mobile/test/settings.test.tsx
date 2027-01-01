// M6a G6 Ayarlar ekranları uçtan uca: Y-01 Ayarlar (bölümler, moderatör pasif satırları, yasal
// bağlantılar, destek), Y-02 Görünen ad, Y-03 Şifre değiştir, Y-04 Hava ve konum (+ K-01), Y-06
// bağlantısız yasal metin, Y-07 Çıkış onayı, Y-08 Hesabımı sil (Y-01'den, oturumlu).
import { ERROR_CODES } from '@kombin/contract';
import { onlineManager } from '@tanstack/react-query';
import * as Location from 'expo-location';
import * as WebBrowser from 'expo-web-browser';
import { act, fireEvent, screen, waitFor, within } from 'expo-router/testing-library';
import { Linking } from 'react-native';
import { pendingShareCount, pendingUploadCount } from '../src/account/pendingWork';
import { appQueryClient } from '../src/query/queryClient';
import { SECURE_KEYS } from '../src/session/secureStorage';
import { SETTINGS_TEXTS as T } from '../src/settings/texts';
import type { ShareQueueData } from '../src/share/types';
import type { QueueData } from '../src/upload/types';
import { META, TOKEN, renderApp, resetApp, seedSession } from './appHarness';
import { jsonResponse, secureStoreMap } from './helpers';
import { ISTANBUL, apiError, bodyOf, startOutfitServer, type OutfitServer } from './outfitFixtures';

jest.mock('expo-web-browser', () => ({
  openBrowserAsync: jest.fn(() => Promise.resolve({ type: 'dismiss' })),
}));

const openBrowser = jest.mocked(WebBrowser.openBrowserAsync);
const PASSWORD = 'uzun-bir-sifre-1';
const NEW_PASSWORD = 'yepyeni-sifre-2';
// KOMBIN-HESAP-05 yedek cümlesi; gereksinimden harfi harfine (texts.ts'e bağlanmaz).
const BACKUP_SENTENCE =
  'Silinen veriler yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir.';

type PermissionResponse = Awaited<ReturnType<typeof Location.getForegroundPermissionsAsync>>;

function permission(status: 'granted' | 'denied' | 'undetermined'): PermissionResponse {
  return { status, granted: status === 'granted', canAskAgain: true } as PermissionResponse;
}

const networkFailure = () =>
  Promise.reject(new TypeError('Network request failed')) as unknown as Response;

beforeEach(async () => {
  await resetApp();
  openBrowser.mockClear();
  jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue(permission('granted'));
  jest.mocked(Location.requestForegroundPermissionsAsync).mockResolvedValue(permission('granted'));
});

afterEach(() => {
  appQueryClient.clear();
  jest.restoreAllMocks();
});

function requestsTo(server: OutfitServer, path: string, method?: string) {
  return server.requests.filter(
    (request) =>
      request.url.endsWith(`/api/v1${path}`) && (method === undefined || request.method === method),
  );
}

async function setOnline(online: boolean) {
  await act(async () => {
    onlineManager.setOnline(online);
    await Promise.resolve();
  });
}

async function waitForHeader(name: string) {
  await waitFor(() => expect(screen.getByRole('header', { name })).toBeTruthy());
}

/** Y-01'i doğrudan açar (alt sekme yerleşimi takılı değil). */
async function openSettings(server?: OutfitServer): Promise<OutfitServer> {
  const fake = server ?? startOutfitServer();
  seedSession();
  await renderApp('/ayarlar');
  await waitFor(() => expect(screen.getByTestId('settings-display-name')).toBeTruthy());
  return fake;
}

describe('Y-01 Ayarlar', () => {
  it('Profil sağ üstündeki simgeyle açılır; bölümler maket sırasıyla, moderasyon yok', async () => {
    startOutfitServer({
      preferences: { cityId: ISTANBUL, lastActivity: null, avatarId: 14 },
      locationConsent: { status: 'WITHDRAWN', textVersion: 1, updatedAt: null },
    });
    seedSession();
    await renderApp('/profil');
    await waitFor(() => expect(screen.getByTestId('open-settings')).toBeTruthy());
    expect(screen.getByTestId('open-settings')).toHaveProp('accessibilityLabel', 'Ayarlar');
    await fireEvent.press(screen.getByTestId('open-settings'));
    await waitForHeader('Ayarlar');
    await waitFor(() => expect(screen.getByTestId('settings-display-name')).toBeTruthy());

    for (const title of ['HESAP', 'HAVA VE KONUM', 'AVATAR', 'GİZLİLİK', 'YASAL', 'DESTEK']) {
      expect(screen.getByText(title)).toBeTruthy();
    }
    expect(screen.queryByText('MODERASYON')).toBeNull();
    expect(screen.queryByTestId('settings-reports')).toBeNull();
    expect(within(screen.getByTestId('settings-display-name')).getByText('Ayşe K.')).toBeTruthy();
    expect(within(screen.getByTestId('settings-email')).getByText('ayse@ornek.com')).toBeTruthy();
    expect(within(screen.getByTestId('settings-username')).getByText('@Ayse_K')).toBeTruthy();
    expect(screen.getAllByText('Değiştirilemez')).toHaveLength(2);
    expect(
      within(screen.getByTestId('settings-weather')).getByText('Konum kapalı · İstanbul'),
    ).toBeTruthy();
    expect(screen.getByTestId('settings-version')).toHaveTextContent(/^Giydirio sürüm \d/);
    expect(screen.getByText('Çıkış yap')).toBeTruthy();
    expect(screen.getByText('Hesabımı sil')).toBeTruthy();

    // Lisanslar (M6c) ve Engellediklerim (M6b) etkin.
    expect(screen.getByTestId('settings-licenses')).not.toBeDisabled();
    expect(screen.getByTestId('settings-licenses').props.accessibilityHint).toBeUndefined();
    expect(screen.getByTestId('settings-blocked')).not.toBeDisabled();
  });

  it('moderatör: Moderasyon bölümü en üstte, satırlar etkin, şikayet rozeti 6.8 sayısı', async () => {
    const server = startOutfitServer({ role: 'MODERATOR' });
    server.handle = (_request, path) =>
      path === '/badges'
        ? jsonResponse(200, {
            pendingFriendRequests: 0,
            unreadNotifications: 0,
            openModerationCases: 3,
          })
        : null;
    seedSession();
    await renderApp('/profil');
    await waitFor(() => expect(requestsTo(server, '/badges').length).toBeGreaterThan(0));
    await fireEvent.press(screen.getByTestId('open-settings'));
    await waitFor(() => expect(screen.getByTestId('settings-reports')).toBeTruthy());
    expect(screen.getByText('MODERASYON')).toBeTruthy();
    expect(screen.getByTestId('settings-reports')).not.toBeDisabled();
    expect(screen.getByTestId('settings-suspended')).not.toBeDisabled();
    // Rozet ekran okuyucudan gizli; sayı satırın etiketinde okunur.
    await waitFor(() =>
      expect(
        screen.getByTestId('settings-reports-badge', { includeHiddenElements: true }),
      ).toHaveTextContent('3'),
    );
    expect(screen.getByTestId('settings-reports')).toHaveProp(
      'accessibilityLabel',
      'Şikayetler, 3 bekleyen şikayet',
    );
  });

  it('yasal metin: bağlantı varken uygulama içi tarayıcı; yokken Y-06 hata ekranı ve "Tekrar dene"', async () => {
    await openSettings();
    await fireEvent.press(screen.getByTestId('settings-legal-PRIVACY_POLICY'));
    await waitFor(() => expect(openBrowser).toHaveBeenCalledWith(META.legal.PRIVACY_POLICY.url));
    expect(screen.queryByTestId('screen-legal-offline')).toBeNull();

    await setOnline(false);
    await fireEvent.press(screen.getByTestId('settings-legal-KVKK_NOTICE'));
    await waitFor(() => expect(screen.getByTestId('screen-legal-offline')).toBeTruthy());
    expect(screen.getByText('Bağlantı yok')).toBeTruthy();
    expect(screen.getByText('Metni okumak için internet bağlantısı gerekiyor.')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'KVKK aydınlatma metni' })).toBeTruthy();
    expect(openBrowser).toHaveBeenCalledTimes(1);

    await setOnline(true);
    await fireEvent.press(screen.getByTestId('legal-retry'));
    await waitFor(() => expect(openBrowser).toHaveBeenCalledWith(META.legal.KVKK_NOTICE.url));
  });

  it('destek adresi e-posta uygulamasını açar', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await openSettings();
    await fireEvent.press(screen.getByTestId('settings-support'));
    expect(openURL).toHaveBeenCalledWith(`mailto:${META.supportEmail}`);
  });

  it('önbellek yokken GET /me hatası: hata kutusu + "Tekrar dene"; Çıkış / Hesabımı sil yine görünür', async () => {
    let fail = true;
    const server = startOutfitServer();
    server.handle = (request, path) =>
      path === '/me' && request.method === 'GET' && fail ? networkFailure() : null;
    seedSession();
    await renderApp('/ayarlar');
    // Yükleniyor: iskelet satırlar (bağlantı hatası 2 kez yeniden denenir).
    await waitFor(() => expect(screen.getByTestId('settings-loading')).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId('settings-error')).toBeTruthy(), {
      timeout: 8000,
    });
    expect(screen.getByText('Bağlantı yok.')).toBeTruthy();
    expect(screen.getByTestId('settings-sign-out')).toBeTruthy();
    expect(screen.getByTestId('settings-delete-account')).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByTestId('settings-retry'));
    await waitFor(() => expect(screen.getByTestId('settings-display-name')).toBeTruthy());
  });
});

describe('Y-02 Görünen ad', () => {
  it('boş, yasaklı kelime, bağlantı yok ve başarı (Y-01 kısa bildirimi, yeni ad)', async () => {
    const server = startOutfitServer();
    let mode: 'banned' | 'offline' | 'ok' = 'banned';
    server.handle = (request, path) => {
      if (path !== '/me' || request.method !== 'PATCH') return null;
      if (mode === 'banned') {
        return apiError(422, 'BANNED_CONTENT', ERROR_CODES.BANNED_CONTENT.message);
      }
      if (mode === 'offline') return networkFailure();
      const { displayName } = bodyOf(request) as { displayName: string };
      server.me = { ...server.me, displayName };
      return jsonResponse(200, { me: server.me });
    };
    await openSettings(server);
    await fireEvent.press(screen.getByTestId('settings-display-name'));
    await waitFor(() => expect(screen.getByTestId('display-name-input')).toBeTruthy());
    const input = () => screen.getByTestId('display-name-input');
    const save = () => screen.getByTestId('display-name-save');
    expect(input()).toHaveDisplayValue('Ayşe K.');
    expect(screen.getByTestId('display-name-counter')).toHaveTextContent('7 / 40');
    expect(screen.getByText('Arkadaşların seni bu adla görür.')).toBeTruthy();
    // Değişmemiş ad kaydedilmez.
    expect(save()).toBeDisabled();

    await fireEvent.press(screen.getByTestId('display-name-clear'));
    expect(input()).toHaveDisplayValue('');
    expect(screen.getByText('Görünen ad boş olamaz.')).toBeTruthy();
    expect(save()).toBeDisabled();

    await fireEvent.changeText(input(), 'Kötü Ad');
    await fireEvent.press(save());
    await waitFor(() => expect(screen.getByText(ERROR_CODES.BANNED_CONTENT.message)).toBeTruthy());
    // Yazmaya başlayınca kalkar.
    await fireEvent.changeText(input(), 'Ayşe Yeni');
    expect(screen.queryByText(ERROR_CODES.BANNED_CONTENT.message)).toBeNull();

    mode = 'offline';
    await fireEvent.press(save());
    await waitFor(() => expect(screen.getByTestId('display-name-box')).toBeTruthy());
    expect(input()).toHaveDisplayValue('Ayşe Yeni');

    mode = 'ok';
    await fireEvent.press(
      within(screen.getByTestId('display-name-box')).getByRole('button', { name: 'Tekrar dene' }),
    );
    await waitFor(() => expect(screen.getByText('Görünen adın değişti.')).toBeTruthy());
    expect(screen.queryByTestId('display-name-input')).toBeNull();
    expect(within(screen.getByTestId('settings-display-name')).getByText('Ayşe Yeni')).toBeTruthy();
    const patches = requestsTo(server, '/me', 'PATCH');
    expect(bodyOf(patches.at(-1))).toEqual({ displayName: 'Ayşe Yeni' });
  });

  it('biçim dışı ad (yasak karakter) sunucuya gitmez', async () => {
    const server = await openSettings();
    await fireEvent.press(screen.getByTestId('settings-display-name'));
    await waitFor(() => expect(screen.getByTestId('display-name-input')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('display-name-input'), 'Ayşe <K>');
    await fireEvent.press(screen.getByTestId('display-name-save'));
    expect(screen.getByText(T.displayNameInvalid)).toBeTruthy();
    expect(requestsTo(server, '/me', 'PATCH')).toHaveLength(0);
  });
});

describe('Y-03 Şifre değiştir', () => {
  async function openPasswordScreen(server: OutfitServer) {
    await openSettings(server);
    await fireEvent.press(screen.getByTestId('settings-password'));
    await waitFor(() => expect(screen.getByTestId('password-submit')).toBeTruthy());
  }

  it('kısa yeni şifre istek göndermez; WRONG_PASSWORD alanın altında, mevcut şifre boşalır', async () => {
    const server = startOutfitServer();
    server.handle = (request, path) =>
      path === '/me/password'
        ? apiError(400, 'WRONG_PASSWORD', ERROR_CODES.WRONG_PASSWORD.message)
        : null;
    await openPasswordScreen(server);
    expect(screen.getByText('En az 8 karakter.')).toBeTruthy();
    expect(screen.getByTestId('password-submit')).toBeDisabled();

    await fireEvent.changeText(screen.getByLabelText('Mevcut şifre'), PASSWORD);
    await fireEvent.changeText(screen.getByLabelText('Yeni şifre'), 'kisa');
    await fireEvent.press(screen.getByTestId('password-submit'));
    expect(requestsTo(server, '/me/password')).toHaveLength(0);

    await fireEvent.changeText(screen.getByLabelText('Yeni şifre'), NEW_PASSWORD);
    await fireEvent.press(screen.getByTestId('password-submit'));
    await waitFor(() => expect(screen.getByText(T.wrongPassword)).toBeTruthy());
    expect(screen.getByLabelText('Mevcut şifre')).toHaveDisplayValue('');
    expect(screen.getByLabelText('Yeni şifre')).toHaveDisplayValue(NEW_PASSWORD);
    expect(bodyOf(requestsTo(server, '/me/password')[0])).toEqual({
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    });
  });

  it('429: saat kutusu, "Değiştir" pasif', async () => {
    const server = startOutfitServer();
    server.handle = (request, path) =>
      path === '/me/password'
        ? jsonResponse(
            429,
            { error: { code: 'RATE_LIMITED', message: ERROR_CODES.RATE_LIMITED.message } },
            { 'Retry-After': '600' },
          )
        : null;
    await openPasswordScreen(server);
    await fireEvent.changeText(screen.getByLabelText('Mevcut şifre'), PASSWORD);
    await fireEvent.changeText(screen.getByLabelText('Yeni şifre'), NEW_PASSWORD);
    await fireEvent.press(screen.getByTestId('password-submit'));
    await waitFor(() => expect(screen.getByTestId('password-box')).toBeTruthy());
    expect(screen.getByTestId('password-submit')).toBeDisabled();
  });

  it('başarı (204): ekran kapanır, Y-01 kısa bildirimi; bu telefonda oturum açık', async () => {
    const server = startOutfitServer();
    server.handle = (request, path) =>
      path === '/me/password' ? new Response(null, { status: 204 }) : null;
    await openPasswordScreen(server);
    await fireEvent.changeText(screen.getByLabelText('Mevcut şifre'), PASSWORD);
    await fireEvent.changeText(screen.getByLabelText('Yeni şifre'), NEW_PASSWORD);
    await fireEvent.press(screen.getByTestId('password-submit'));
    await waitFor(() =>
      expect(
        screen.getByText('Şifren değişti. Diğer cihazlardaki oturumların kapandı.'),
      ).toBeTruthy(),
    );
    expect(screen.queryByTestId('password-submit')).toBeNull();
    expect(secureStoreMap().get(SECURE_KEYS.sessionToken)).toBe(TOKEN);
  });
});

describe('Y-04 Hava ve konum', () => {
  function grantedServer() {
    return startOutfitServer({
      preferences: { cityId: ISTANBUL, lastActivity: null, avatarId: 14 },
      locationConsent: { status: 'GRANTED', textVersion: 2, updatedAt: null },
    });
  }

  async function openWeather(server: OutfitServer) {
    await openSettings(server);
    await fireEvent.press(screen.getByTestId('settings-weather'));
    await waitFor(() => expect(screen.getByTestId('consent-switch')).toBeTruthy());
  }

  it('kapatma onaysız WITHDRAWN; bağlantı yokken anahtar eski yerinde, kutu + "Tekrar dene"', async () => {
    const server = grantedServer();
    let offline = true;
    const base = server.handle;
    server.handle = (request, path) =>
      path === '/me/location-consent' && offline ? networkFailure() : base(request, path);
    await openWeather(server);
    expect(screen.getByTestId('consent-state')).toHaveTextContent('Açık');
    expect(screen.getByTestId('consent-switch')).toHaveProp('value', true);
    expect(screen.getByTestId('saved-city')).toHaveTextContent('İstanbul');

    await fireEvent(screen.getByTestId('consent-switch'), 'valueChange', false);
    await waitFor(() => expect(screen.getByTestId('weather-error')).toBeTruthy());
    expect(screen.getByTestId('consent-switch')).toHaveProp('value', true);

    offline = false;
    await fireEvent.press(screen.getByTestId('weather-retry'));
    await waitFor(() => expect(screen.getByTestId('consent-state')).toHaveTextContent('Kapalı'));
    expect(screen.queryByTestId('weather-error')).toBeNull();
    expect(bodyOf(requestsTo(server, '/me/location-consent', 'PUT').at(-1))).toEqual({
      action: 'WITHDRAWN',
      textVersion: 2,
    });
    expect(screen.getByText(/Konum kapalıyken kayıtlı şehrin havası kullanılır\./)).toBeTruthy();
  });

  it('6.6 (rev. 1.12.7): WITHDRAWN 409 → /meta yeniden çekilir, kendiliğinden yineleme yok; "Tekrar dene" güncel sürümle', async () => {
    const server = grantedServer();
    // Telefon sürüm 3'ü görmüş; sunucu 2'ye döndü (gönderilen sürüm güncelden büyük → 409).
    let metaVersion = 3;
    server.handle = (request, path) => {
      if (path === '/meta') {
        return jsonResponse(200, { ...META, locationConsentTextVersion: metaVersion });
      }
      if (path === '/me/location-consent' && request.method === 'PUT') {
        const body = bodyOf(request) as { textVersion: number };
        if (body.textVersion > 2) {
          return apiError(409, 'LEGAL_VERSION_MISMATCH', 'Metin güncellendi.');
        }
      }
      return null;
    };
    await openWeather(server);
    const metaCalls = () => requestsTo(server, '/meta').length;
    metaVersion = 2;
    const metaBefore = metaCalls();

    await fireEvent(screen.getByTestId('consent-switch'), 'valueChange', false);
    await waitFor(() => expect(screen.getByTestId('weather-error')).toBeTruthy());
    await waitFor(() => expect(metaCalls()).toBeGreaterThan(metaBefore));
    expect(screen.getByTestId('consent-switch')).toHaveProp('value', true);
    // Metin yeniden gösterilmez (K-01 açılmaz) ve istek kendiliğinden yinelenmez.
    expect(screen.queryByTestId('screen-location-consent')).toBeNull();
    // renderRouter sahte zamanlayıcı kurar: bekleyen her zamanlayıcı ilerletilir, yine de tek istek.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(5_000);
    });
    const puts = () => requestsTo(server, '/me/location-consent', 'PUT');
    expect(puts()).toHaveLength(1);
    expect(bodyOf(puts()[0])).toEqual({ action: 'WITHDRAWN', textVersion: 3 });

    // Kişinin dokunuşu: güncel sürümle (2) gider.
    await fireEvent.press(screen.getByTestId('weather-retry'));
    await waitFor(() => expect(screen.getByTestId('consent-state')).toHaveTextContent('Kapalı'));
    expect(puts()).toHaveLength(2);
    expect(bodyOf(puts()[1])).toEqual({ action: 'WITHDRAWN', textVersion: 2 });
    expect(screen.queryByTestId('weather-error')).toBeNull();
  });

  it('Kugisaki M7 Ö-1: WITHDRAWN 409 + bağlantısız (/meta çekilemiyor): askıda kalmaz, kutu hemen; eski sürümle yineleme yok', async () => {
    const server = grantedServer();
    let metaVersion = 3;
    let metaDown = false;
    server.handle = (request, path) => {
      if (path === '/meta') {
        return metaDown
          ? networkFailure()
          : jsonResponse(200, { ...META, locationConsentTextVersion: metaVersion });
      }
      if (path === '/me/location-consent' && request.method === 'PUT') {
        const body = bodyOf(request) as { textVersion: number };
        if (body.textVersion > 2) {
          return apiError(409, 'LEGAL_VERSION_MISMATCH', 'Metin güncellendi.');
        }
      }
      return null;
    };
    await openWeather(server);
    const puts = () => requestsTo(server, '/me/location-consent', 'PUT');
    // 409 yanıtından hemen sonra bağlantı gider: /meta çekilemez, TanStack de çevrimdışı.
    metaDown = true;
    await setOnline(false);

    await fireEvent(screen.getByTestId('consent-switch'), 'valueChange', false);
    await waitFor(() => expect(screen.getByTestId('weather-error')).toBeTruthy());
    // Gösterge dönmüyor, anahtar kilitli değil.
    expect(screen.queryByTestId('consent-saving')).toBeNull();
    expect(screen.getByTestId('consent-switch')).toHaveProp('value', true);
    expect(screen.getByTestId('weather-retry')).toBeTruthy();
    expect(puts()).toHaveLength(1);

    // "Tekrar dene" /meta'yı yeniden dener; çekilemezse eski sürüm (3) yeniden GİTMEZ.
    await fireEvent.press(screen.getByTestId('weather-retry'));
    await waitFor(() => expect(screen.getByTestId('weather-error')).toBeTruthy());
    await waitFor(() => expect(screen.queryByTestId('consent-saving')).toBeNull());
    expect(screen.getByText('Bağlantı yok.')).toBeTruthy();
    expect(puts()).toHaveLength(1);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(5_000);
    });
    expect(puts()).toHaveLength(1);

    // Bağlantı geldi, sunucu sürümü 2: dokunuşla /meta çekilir, geri alma 2 ile gider.
    metaVersion = 2;
    metaDown = false;
    await setOnline(true);
    await fireEvent.press(screen.getByTestId('weather-retry'));
    await waitFor(() => expect(screen.getByTestId('consent-state')).toHaveTextContent('Kapalı'));
    expect(puts()).toHaveLength(2);
    expect(bodyOf(puts()[1])).toEqual({ action: 'WITHDRAWN', textVersion: 2 });
  });

  it('açma K-01 ile: "Konumumu kullan" GRANTED yazar, Y-04 anahtarı açık döner', async () => {
    const server = startOutfitServer({
      locationConsent: { status: 'WITHDRAWN', textVersion: 1, updatedAt: null },
    });
    await openWeather(server);
    expect(screen.getByTestId('consent-state')).toHaveTextContent('Kapalı');
    expect(screen.getByTestId('saved-city')).toHaveTextContent('Kayıtlı şehir yok');
    expect(screen.getByTestId('city-pick')).toBeTruthy();

    await fireEvent(screen.getByTestId('consent-switch'), 'valueChange', true);
    await waitFor(() => expect(screen.getByTestId('consent-use-location')).toBeTruthy());
    // Anahtar rıza yazılmadan açılmaz.
    expect(requestsTo(server, '/me/location-consent')).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('consent-use-location'));
    await waitFor(() => expect(screen.queryByTestId('screen-location-consent')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('consent-state')).toHaveTextContent('Açık'));
    expect(bodyOf(requestsTo(server, '/me/location-consent', 'PUT')[0])).toEqual({
      action: 'GRANTED',
      textVersion: 2,
    });
  });

  it('kayıtlı şehri sil: onaysız cityId null, kısa bildirim, "Şehir seç" görünür', async () => {
    const server = grantedServer();
    await openWeather(server);
    await fireEvent.press(screen.getByTestId('city-delete'));
    await waitFor(() => expect(screen.getByText('Kayıtlı şehir silindi.')).toBeTruthy());
    expect(screen.getByTestId('saved-city')).toHaveTextContent('Kayıtlı şehir yok');
    expect(screen.getByTestId('city-pick')).toBeTruthy();
    expect(bodyOf(requestsTo(server, '/me/preferences', 'PATCH')[0])).toEqual({ cityId: null });
  });

  it('rıza var, telefon izni kapalı: uyarı + "Ayarları aç"', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue(permission('denied'));
    const openSettingsSpy = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    await openWeather(grantedServer());
    await waitFor(() => expect(screen.getByTestId('weather-permission-off')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('weather-open-settings'));
    expect(openSettingsSpy).toHaveBeenCalledTimes(1);
  });
});

describe('Y-07 Çıkış onayı', () => {
  it('Y-01 "Çıkış yap": pencere metni; "Vazgeç" kapatır; bağlantı yok satırı; onay → H-01', async () => {
    const server = startOutfitServer();
    server.handle = (_request, path) =>
      path === '/auth/logout' ? new Response(null, { status: 204 }) : null;
    await openSettings(server);
    await fireEvent.press(screen.getByTestId('settings-sign-out'));
    await waitForHeader('Çıkış yapılsın mı?');
    expect(screen.getByText(T.signOutBody)).toBeTruthy();
    expect(screen.queryByTestId('sign-out-offline')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Vazgeç' }));
    await waitFor(() => expect(screen.queryByTestId('sign-out-dialog')).toBeNull());
    expect(secureStoreMap().get(SECURE_KEYS.sessionToken)).toBe(TOKEN);

    await setOnline(false);
    await fireEvent.press(screen.getByTestId('settings-sign-out'));
    await waitFor(() => expect(screen.getByTestId('sign-out-offline')).toBeTruthy());
    await setOnline(true);
    await waitFor(() => expect(screen.queryByTestId('sign-out-offline')).toBeNull());
    await fireEvent.press(screen.getByTestId('sign-out-dialog-confirm'));
    await waitForHeader('Giriş yap');
    expect(secureStoreMap().has(SECURE_KEYS.sessionToken)).toBe(false);
    expect(requestsTo(server, '/auth/logout')).toHaveLength(1);
  });

  it('bekleyen iş cümleleri (maket) ve sayım kuralları', () => {
    expect(T.pendingWarning(0, 0)).toBeNull();
    expect(T.pendingWarning(3, 0)).toBe(
      'Yüklenmeyi bekleyen 3 fotoğrafın var. Çıkış yaparsan yüklenmeden silinir.',
    );
    expect(T.pendingWarning(2, 1)).toBe(
      'Yüklenmeyi bekleyen 2 fotoğrafın ve gönderilmeyi bekleyen 1 paylaşımın var. Çıkış yaparsan yüklenmeden silinir; paylaşım sonradan yapılamaz.',
    );
    const uploads = {
      entries: [
        { state: 'queued' },
        { state: 'waiting' },
        { state: 'duplicate' },
        { state: 'failed' },
        { state: 'sent' },
        { state: 'uploading' },
      ],
    } as unknown as QueueData;
    expect(pendingUploadCount(uploads, () => true)).toBe(5);
    // Fotoğrafı telefonda kalmayan yüklenemez, sayılmaz; süren istek her durumda sayılır (A23).
    expect(pendingUploadCount(uploads, () => false)).toBe(1);
    const shares = {
      jobs: [
        { state: 'queued' },
        { state: 'processing' },
        { state: 'failed' },
        { state: 'closed' },
      ],
    } as unknown as ShareQueueData;
    const sendable = () => true;
    expect(pendingShareCount(shares, sendable)).toBe(2);
    // Sunucuda başarısız olmuş, yeniden sorulacak paylaşım da kaybolur (Ö-1).
    const rechecking = {
      jobs: [
        { state: 'processing', recheck: true },
        { state: 'processing', recheck: false },
      ],
    } as unknown as ShareQueueData;
    expect(pendingShareCount(rechecking, sendable)).toBe(1);
    // Artık gönderilemeyen sayılmaz; süren istek sunucuya ulaşabilir, her durumda sayılır (A23).
    const all = {
      jobs: [
        { state: 'queued' },
        { state: 'waiting' },
        { state: 'failed' },
        { state: 'processing', recheck: true },
        { state: 'sending' },
      ],
    } as unknown as ShareQueueData;
    expect(pendingShareCount(all, sendable)).toBe(5);
    expect(pendingShareCount(all, () => false)).toBe(1);
  });
});

describe('Y-08 Hesabımı sil (Y-01)', () => {
  it('eksikken pasif + neden; WRONG_PASSWORD, 429, bağlantı yok; başarı → H-01 kutusu', async () => {
    const server = startOutfitServer();
    let mode: 'wrong' | 'offline' | 'limited' | 'ok' = 'wrong';
    server.handle = (_request, path) => {
      if (path !== '/me/account-deletion') return null;
      if (mode === 'wrong') {
        return apiError(400, 'WRONG_PASSWORD', ERROR_CODES.WRONG_PASSWORD.message);
      }
      if (mode === 'offline') return networkFailure();
      if (mode === 'limited') {
        return jsonResponse(
          429,
          { error: { code: 'RATE_LIMITED', message: ERROR_CODES.RATE_LIMITED.message } },
          { 'Retry-After': '1' },
        );
      }
      return new Response(null, { status: 204 });
    };
    await openSettings(server);
    await fireEvent.press(screen.getByTestId('settings-delete-account'));
    await waitFor(() => expect(screen.getByTestId('screen-delete-account')).toBeTruthy());
    expect(screen.getByText('Bu işlem geri alınamaz.', { exact: false })).toBeTruthy();
    expect(screen.getByText('SİLİNECEKLER')).toBeTruthy();
    expect(screen.getByText(/Kullanıcı adın \(@Ayse_K\) başkası alamasın/)).toBeTruthy();
    expect(screen.queryByLabelText('E-posta veya kullanıcı adı')).toBeNull();
    const submit = () => screen.getByTestId('delete-submit');
    expect(submit()).toBeDisabled();
    expect(screen.getByText(T.deleteReason)).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText('Şifre'), PASSWORD);
    await fireEvent.press(screen.getByTestId('delete-confirm'));
    expect(screen.queryByText(T.deleteReason)).toBeNull();
    await fireEvent.press(submit());
    await waitFor(() => expect(screen.getByText(T.wrongPassword)).toBeTruthy());
    expect(screen.getByLabelText('Şifre')).toHaveDisplayValue('');
    expect(screen.getByTestId('delete-confirm')).toBeChecked();

    mode = 'offline';
    await fireEvent.changeText(screen.getByLabelText('Şifre'), PASSWORD);
    await fireEvent.press(submit());
    await waitFor(() => expect(screen.getByTestId('delete-box')).toBeTruthy());
    expect(secureStoreMap().get(SECURE_KEYS.sessionToken)).toBe(TOKEN);

    mode = 'limited';
    await fireEvent.press(
      within(screen.getByTestId('delete-box')).getByRole('button', { name: 'Tekrar dene' }),
    );
    await waitFor(() => expect(screen.getByText(ERROR_CODES.RATE_LIMITED.message)).toBeTruthy());
    expect(submit()).toBeDisabled();
    // Retry-After (1 sn) dolunca düğme açılır.
    await waitFor(() => expect(submit()).toBeEnabled(), { timeout: 3000 });

    mode = 'ok';
    await fireEvent.press(submit());
    await waitForHeader('Giriş yap');
    expect(
      screen.getByText(
        'Hesabın ve verilerin silindi. Yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir.',
      ),
    ).toBeTruthy();
    // KOMBIN-HESAP-05: eski "en geç 7 gün" vaadi hiçbir yerde kalmaz.
    expect(screen.queryByText(/en geç/)).toBeNull();
    expect(secureStoreMap().has(SECURE_KEYS.sessionToken)).toBe(false);
    expect(bodyOf(requestsTo(server, '/me/account-deletion').at(-1))).toEqual({
      password: PASSWORD,
      confirm: true,
    });
    // Çıkış isteği (5.5) gönderilmez: oturumlar sunucuda zaten silindi.
    expect(requestsTo(server, '/auth/logout')).toHaveLength(0);
  });
});

describe('Kugisaki M6a bulguları (ekranlar)', () => {
  function deferred() {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  /**
   * İki olay aynı çizim içinde (durum güncellenmeden): yarışın kendisi. Dıştaki `act` açıkken
   * içteki `fireEvent`'lerin `act`'i iç içe kalır; React yeniden çizimi dış `act` bitene kadar
   * bekletir, ikinci olay da ilkiyle aynı (eski durumlu) işleyiciye gider.
   */
  async function doubleFire(testID: string, event = 'press', ...data: unknown[]) {
    const element = screen.getByTestId(testID);
    const fire = () =>
      event === 'press' ? fireEvent.press(element) : fireEvent(element, event, ...data);
    await act(async () => {
      await fire();
      await fire();
    });
  }

  const doublePress = (testID: string) => doubleFire(testID);

  it('Ö-2: Y-03 ve Y-02 çift dokunuşta tek istek', async () => {
    const server = startOutfitServer();
    const password = deferred();
    const name = deferred();
    server.handle = (request, path) => {
      if (path === '/me/password') return password.promise as unknown as Response;
      if (path === '/me' && request.method === 'PATCH') return name.promise as unknown as Response;
      return null;
    };
    await openSettings(server);
    await fireEvent.press(screen.getByTestId('settings-password'));
    await waitFor(() => expect(screen.getByTestId('password-submit')).toBeTruthy());
    await fireEvent.changeText(screen.getByLabelText('Mevcut şifre'), PASSWORD);
    await fireEvent.changeText(screen.getByLabelText('Yeni şifre'), NEW_PASSWORD);
    await doublePress('password-submit');
    await waitFor(() => expect(requestsTo(server, '/me/password')).toHaveLength(1));
    await act(async () => {
      password.resolve(new Response(null, { status: 204 }));
    });
    await waitFor(() => expect(screen.queryByTestId('password-submit')).toBeNull());
    expect(requestsTo(server, '/me/password')).toHaveLength(1);

    await fireEvent.press(screen.getByTestId('settings-display-name'));
    await waitFor(() => expect(screen.getByTestId('display-name-input')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('display-name-input'), 'Ayşe Yeni');
    await doublePress('display-name-save');
    await waitFor(() => expect(requestsTo(server, '/me', 'PATCH')).toHaveLength(1));
    await act(async () => {
      name.resolve(jsonResponse(200, { me: { ...server.me, displayName: 'Ayşe Yeni' } }));
    });
    await waitFor(() => expect(screen.queryByTestId('display-name-input')).toBeNull());
    expect(requestsTo(server, '/me', 'PATCH')).toHaveLength(1);
  });

  it('K-1: görünen ad değişince akış, paylaşımlarım ve paylaşım ayrıntısı yenilenir', async () => {
    const server = startOutfitServer();
    server.handle = (request, path) =>
      path === '/me' && request.method === 'PATCH'
        ? jsonResponse(200, { me: { ...server.me, displayName: 'Ayşe Yeni' } })
        : null;
    await openSettings(server);
    const invalidate = jest.spyOn(appQueryClient, 'invalidateQueries');
    await fireEvent.press(screen.getByTestId('settings-display-name'));
    await waitFor(() => expect(screen.getByTestId('display-name-input')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('display-name-input'), 'Ayşe Yeni');
    await fireEvent.press(screen.getByTestId('display-name-save'));
    await waitFor(() => expect(screen.getByText('Görünen adın değişti.')).toBeTruthy());
    const keys = invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
    expect(keys).toEqual(
      expect.arrayContaining([
        JSON.stringify(['social', 'feed']),
        JSON.stringify(['myShares']),
        JSON.stringify(['social', 'share']),
      ]),
    );
  });

  it('K-2: Y-03 429 kutusu kilit bitince kalkar', async () => {
    const server = startOutfitServer();
    server.handle = (_request, path) =>
      path === '/me/password'
        ? jsonResponse(
            429,
            { error: { code: 'RATE_LIMITED', message: ERROR_CODES.RATE_LIMITED.message } },
            { 'Retry-After': '1' },
          )
        : null;
    await openSettings(server);
    await fireEvent.press(screen.getByTestId('settings-password'));
    await waitFor(() => expect(screen.getByTestId('password-submit')).toBeTruthy());
    await fireEvent.changeText(screen.getByLabelText('Mevcut şifre'), PASSWORD);
    await fireEvent.changeText(screen.getByLabelText('Yeni şifre'), NEW_PASSWORD);
    await fireEvent.press(screen.getByTestId('password-submit'));
    await waitFor(() => expect(screen.getByTestId('password-box')).toBeTruthy());
    await waitFor(() => expect(screen.queryByTestId('password-box')).toBeNull(), {
      timeout: 3000,
    });
    expect(screen.getByTestId('password-submit')).toBeEnabled();
  });

  it('K-3: güncel rıza metni bu sürümde yoksa K-01 eski metni göstermez; açıklama + "Şehir seç"', async () => {
    const server = startOutfitServer({
      locationConsent: { status: 'WITHDRAWN', textVersion: 1, updatedAt: null },
    });
    server.handle = (_request, path) =>
      path === '/meta' ? jsonResponse(200, { ...META, locationConsentTextVersion: 3 }) : null;
    await openSettings(server);
    await fireEvent.press(screen.getByTestId('settings-weather'));
    await waitFor(() => expect(screen.getByTestId('consent-switch')).toBeTruthy());
    await fireEvent(screen.getByTestId('consent-switch'), 'valueChange', true);
    await waitFor(() => expect(screen.getByTestId('consent-unavailable')).toBeTruthy());
    // Y1j onaylı metin (düz dize).
    expect(
      screen.getByText(
        'Konum izni metni güncellendi. Konumunu kullanmak için uygulamayı güncelle.',
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId('consent-use-location')).toBeNull();
    await fireEvent.press(screen.getByTestId('consent-unavailable-city'));
    await waitFor(() => expect(screen.getByRole('header', { name: 'Şehir seç' })).toBeTruthy());
  });

  it('K-3: "Konumumu kullan" 409 ve metin bu sürümde yok: sessiz dönüş yok, açıklama görünür', async () => {
    const server = startOutfitServer({
      locationConsent: { status: 'WITHDRAWN', textVersion: 1, updatedAt: null },
    });
    let metaVersion = 2;
    server.handle = (request, path) => {
      if (path === '/meta') {
        return jsonResponse(200, { ...META, locationConsentTextVersion: metaVersion });
      }
      if (path === '/me/location-consent' && request.method === 'PUT') {
        metaVersion = 3;
        return apiError(409, 'LEGAL_VERSION_MISMATCH', 'Sözleşme güncellendi, yeniden oku.');
      }
      return null;
    };
    await openSettings(server);
    await fireEvent.press(screen.getByTestId('settings-weather'));
    await waitFor(() => expect(screen.getByTestId('consent-switch')).toBeTruthy());
    await fireEvent(screen.getByTestId('consent-switch'), 'valueChange', true);
    await waitFor(() => expect(screen.getByTestId('consent-use-location')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('consent-use-location'));
    await waitFor(() => expect(screen.getByTestId('consent-unavailable')).toBeTruthy());
    expect(screen.getByTestId('screen-location-consent')).toBeTruthy();
  });

  it('K-5: Y-06 bağlantı yokken "Tekrar dene" kısa bildirim verir', async () => {
    await openSettings();
    await setOnline(false);
    await fireEvent.press(screen.getByTestId('settings-legal-TERMS_OF_USE'));
    await waitFor(() => expect(screen.getByTestId('screen-legal-offline')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('legal-retry'));
    await waitFor(() => expect(screen.getByText('Bağlantı yok.')).toBeTruthy());
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it('K-6: Y-01 satırına çift dokunuş tek ekran açar; geri dönünce yeniden açılır', async () => {
    await openSettings();
    await doublePress('settings-password');
    await waitFor(() => expect(screen.getByTestId('password-submit')).toBeTruthy());
    expect(screen.getAllByTestId('screen-change-password')).toHaveLength(1);
    await fireEvent.press(screen.getAllByRole('button', { name: 'Geri' }).at(-1)!);
    await waitFor(() => expect(screen.queryByTestId('screen-change-password')).toBeNull());
    await fireEvent.press(screen.getByTestId('settings-password'));
    await waitFor(() => expect(screen.getByTestId('screen-change-password')).toBeTruthy());
  });

  it('K-a: Y-04 çift dokunuşta tek istek (rıza kapatma, şehir silme) ve tek K-02', async () => {
    const server = startOutfitServer({
      preferences: { cityId: ISTANBUL, lastActivity: null, avatarId: 14 },
      locationConsent: { status: 'GRANTED', textVersion: 2, updatedAt: null },
    });
    const consent = deferred();
    const city = deferred();
    server.handle = (request, path) => {
      if (path === '/me/location-consent' && request.method === 'PUT') {
        return consent.promise as unknown as Response;
      }
      if (path === '/me/preferences' && request.method === 'PATCH') {
        return city.promise as unknown as Response;
      }
      return null;
    };
    await openSettings(server);
    await fireEvent.press(screen.getByTestId('settings-weather'));
    await waitFor(() => expect(screen.getByTestId('consent-switch')).toBeTruthy());

    // Rıza kapatma: iki valueChange aynı çizimde → tek 6.6; sürerken şehir silme de gitmez.
    await doubleFire('consent-switch', 'valueChange', false);
    await waitFor(() => expect(requestsTo(server, '/me/location-consent', 'PUT')).toHaveLength(1));
    await fireEvent.press(screen.getByTestId('city-delete'));
    expect(requestsTo(server, '/me/preferences', 'PATCH')).toHaveLength(0);
    const withdrawn = { status: 'WITHDRAWN', textVersion: 1, updatedAt: null } as const;
    server.me = { ...server.me, locationConsent: withdrawn };
    await act(async () => {
      consent.resolve(jsonResponse(200, { locationConsent: withdrawn }));
    });
    await waitFor(() => expect(screen.getByTestId('consent-switch')).toBeTruthy());
    expect(requestsTo(server, '/me/location-consent', 'PUT')).toHaveLength(1);

    // Şehir silme: iki dokunuş → tek 6.5.
    await doublePress('city-delete');
    await waitFor(() => expect(requestsTo(server, '/me/preferences', 'PATCH')).toHaveLength(1));
    server.me = { ...server.me, preferences: { ...server.me.preferences, cityId: null } };
    await act(async () => {
      city.resolve(jsonResponse(200, { preferences: server.me.preferences }));
    });
    await waitFor(() => expect(screen.getByTestId('city-pick')).toBeTruthy());
    expect(requestsTo(server, '/me/preferences', 'PATCH')).toHaveLength(1);

    // "Şehir seç": iki dokunuş → tek K-02 ekranı.
    await doublePress('city-pick');
    await waitFor(() => expect(screen.getByRole('header', { name: 'Şehir seç' })).toBeTruthy());
    expect(screen.getAllByRole('header', { name: 'Şehir seç' })).toHaveLength(1);
  });

  it('K-b: Y-08 me önbellekte yoksa çekilir; istisna cümlesinde "(@kullanıcı_adı)" görünür', async () => {
    const server = startOutfitServer();
    await openSettings(server);
    const me = deferred();
    server.handle = (request, path) =>
      path === '/me' && request.method === 'GET' ? (me.promise as unknown as Response) : null;
    await act(async () => {
      appQueryClient.removeQueries({ queryKey: ['me'] });
    });
    const before = requestsTo(server, '/me', 'GET').length;
    await fireEvent.press(screen.getByTestId('settings-delete-account'));
    await waitFor(() => expect(screen.getByTestId('screen-delete-account')).toBeTruthy());
    await waitFor(() => expect(requestsTo(server, '/me', 'GET').length).toBeGreaterThan(before));
    // Yanıt gelene kadar cümle kullanıcı adsız ama eksiksiz (yedek); form kullanılabilir.
    expect(screen.getByText(T.deleteKept(null))).toBeTruthy();
    // KOMBIN-HESAP-05: yedek cümlesi texts.ts'ten değil, sabit dizeyle ekranda aranır
    // (paragrafın parçası olduğu için kısmi eşleşme); eski "en geç" vaadi yoktur.
    expect(screen.getByText(BACKUP_SENTENCE, { exact: false })).toBeTruthy();
    expect(screen.queryByText(/en geç/)).toBeNull();
    await act(async () => {
      me.resolve(jsonResponse(200, { me: server.me }));
    });
    await waitFor(() => expect(screen.getByText(T.deleteKept('Ayse_K'))).toBeTruthy());
    expect(screen.getByText(/\(@Ayse_K\)/)).toBeTruthy();
    expect(screen.getByText(BACKUP_SENTENCE, { exact: false })).toBeTruthy();
    expect(screen.queryByText(/en geç/)).toBeNull();
  });
});
