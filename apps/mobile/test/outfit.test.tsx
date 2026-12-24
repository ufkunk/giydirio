// G4 (M4a) ekranları uçtan uca: K-01 konum rızası (NONE / WITHDRAWN / 409 / 403 / bağlantı yok),
// K-02 şehir seç, K-03 hava hata sırası ve K-05 mevsim, "Kombin öner" ve K-04 durumları, G-10 avatar
// kaydı (ilk seçim ve Ayarlar), Beğendim / Beğenmedim ve geri alma, K-06.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { fireEvent, screen, waitFor } from 'expo-router/testing-library';
import { getOutfitFlow, updateOutfitFlow } from '../src/outfit/flow';
import { QUERY_CACHE_STORAGE_KEY, appQueryClient, queryPersister } from '../src/query/queryClient';
import { clearUserData } from '../src/session/userData';
import { renderApp, resetApp, seedSession, META } from './appHarness';
import { jsonResponse } from './helpers';
import {
  ANKARA,
  ISTANBUL,
  apiError,
  bodyOf,
  outfit,
  outfitKey,
  startOutfitServer,
  suggestionsBody,
  type OutfitServer,
} from './outfitFixtures';
import { itemId } from './wardrobeFixtures';

type PermissionResponse = Awaited<ReturnType<typeof Location.getForegroundPermissionsAsync>>;

function permission(status: 'granted' | 'denied' | 'undetermined'): PermissionResponse {
  return { status, granted: status === 'granted', canAskAgain: true } as PermissionResponse;
}

beforeEach(async () => {
  await resetApp();
  jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue(permission('undetermined'));
  jest.mocked(Location.requestForegroundPermissionsAsync).mockResolvedValue(permission('granted'));
  jest.mocked(Location.getCurrentPositionAsync).mockResolvedValue({
    coords: { latitude: 41.012345, longitude: 28.987654 },
  } as Location.LocationObject);
  jest.mocked(Location.getLastKnownPositionAsync).mockResolvedValue(null);
});

afterEach(() => {
  appQueryClient.clear();
});

const networkFailure = () => Promise.reject(new TypeError('Network request failed'));

/** Beğendim / Beğenmedim basılı mı (`togglebutton`, `accessibilityState.checked`). */
function pressed(testID: string): boolean {
  const state = screen.getByTestId(testID).props.accessibilityState as
    { checked?: boolean } | undefined;
  return state?.checked === true;
}

function requestsTo(server: OutfitServer, path: string, method?: string) {
  return server.requests.filter(
    (request) =>
      request.url.endsWith(`/api/v1${path}`) && (method === undefined || request.method === method),
  );
}

async function openOutfitTab() {
  seedSession();
  await renderApp('/kombin');
}

/** Kayıtlı şehirle hava (rıza yok, konum kullanılmaz); aktivite İş/Okul hazır. */
function cityServer(changes: Parameters<typeof startOutfitServer>[0] = {}, stats = {}) {
  return startOutfitServer(
    {
      preferences: { cityId: ISTANBUL, lastActivity: 'WORK_SCHOOL', avatarId: 14 },
      ...changes,
    },
    stats,
  );
}

async function openWithWeather(server: OutfitServer) {
  await openOutfitTab();
  await waitFor(() => expect(screen.getByTestId('weather-card')).toBeTruthy());
  expect(requestsTo(server, '/weather').length).toBeGreaterThan(0);
}

async function suggestAndOpen() {
  await fireEvent.press(screen.getByTestId('suggest'));
  await waitFor(() => expect(screen.getByRole('header', { name: 'Öneriler' })).toBeTruthy());
}

describe('K-01 konum rızası', () => {
  it('rıza yok + kayıtlı şehir yok: K-01; "Konumumu kullan" önce rızayı yazar, sonra izin, sonra konumla hava', async () => {
    const server = startOutfitServer();
    await openOutfitTab();
    await waitFor(() =>
      expect(screen.getByRole('header', { name: 'Konumunu kullanalım mı?' })).toBeTruthy(),
    );
    expect(screen.getByText("Yaklaşık 2 km'ye yuvarlanır.")).toBeTruthy();
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();

    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue(permission('granted'));
    await fireEvent.press(screen.getByTestId('consent-use-location'));
    await waitFor(() => expect(screen.getByTestId('weather-card')).toBeTruthy());

    const [consent] = requestsTo(server, '/me/location-consent', 'PUT');
    expect(bodyOf(consent)).toEqual({ action: 'GRANTED', textVersion: 2 });
    expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
    const weather = requestsTo(server, '/weather');
    // 41.012345, 28.987654 → `coarsenLocation` (0,02° ızgara; karar 56). Ham değer gitmez.
    expect(bodyOf(weather[0])).toEqual({
      location: { lat: 41.02, lon: 28.98 },
      timeZone: expect.any(String),
    });
    expect(server.requests.indexOf(consent!)).toBeLessThan(server.requests.indexOf(weather[0]!));
    expect(screen.getByText('Konumuna göre')).toBeTruthy();
    expect(screen.getByTestId('weather-max')).toHaveTextContent('En yüksek 14°');
    expect(screen.getByText('Hava verisi: MET Norway')).toBeTruthy();
  });

  it('"Şehir seçerek devam et": rıza olayı yazılmaz, izin penceresi açılmaz, K-02 açılır', async () => {
    const server = startOutfitServer();
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('consent-pick-city')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('consent-pick-city'));
    await waitFor(() => expect(screen.getByRole('header', { name: 'Şehir seç' })).toBeTruthy());
    expect(requestsTo(server, '/me/location-consent')).toHaveLength(0);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(
      screen.getByText("Seçtiğin şehir kaydedilir. Ayarlar'dan değiştirebilir ya da silebilirsin."),
    ).toBeTruthy();
  });

  it('WITHDRAWN: K-01 gösterilmez, kayıtlı şehirle hava istenir', async () => {
    const server = startOutfitServer({
      preferences: { cityId: ISTANBUL, lastActivity: null, avatarId: 14 },
      locationConsent: { status: 'WITHDRAWN', textVersion: 1, updatedAt: null },
    } as never);
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('weather-card')).toBeTruthy());
    expect(screen.queryByText('Konumunu kullanalım mı?')).toBeNull();
    expect(bodyOf(requestsTo(server, '/weather')[0])).toMatchObject({ cityId: ISTANBUL });
    expect(screen.getByText('İstanbul · seçtiğin şehir')).toBeTruthy();
  });

  it('409 LEGAL_VERSION_MISMATCH: sessiz yeniden deneme yok, güncel metin kutusu, izin istenmez', async () => {
    const server = startOutfitServer();
    server.handle = (request, path) =>
      path === '/me/location-consent'
        ? apiError(409, 'LEGAL_VERSION_MISMATCH', 'Sözleşme güncellendi, yeniden oku.')
        : null;
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('consent-use-location')).toBeTruthy());
    const metaBefore = requestsTo(server, '/meta').length;
    await fireEvent.press(screen.getByTestId('consent-use-location'));
    await waitFor(() =>
      expect(
        screen.getByText('Konum izni metni güncellendi. Okuyup yeniden onaylaman gerekiyor.'),
      ).toBeTruthy(),
    );
    expect(requestsTo(server, '/me/location-consent')).toHaveLength(1);
    expect(requestsTo(server, '/meta').length).toBeGreaterThan(metaBefore);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(requestsTo(server, '/weather')).toHaveLength(0);
  });

  it('409 ve meta daha yeni metin söylüyor: K-01 eski metinle gösterilmez, K-02 açılır', async () => {
    const server = startOutfitServer();
    let consentCalls = 0;
    server.handle = (request, path) => {
      if (path === '/me/location-consent') {
        consentCalls += 1;
        return apiError(409, 'LEGAL_VERSION_MISMATCH', 'Sözleşme güncellendi, yeniden oku.');
      }
      if (path === '/meta' && consentCalls > 0) {
        return jsonResponse(200, { ...META, locationConsentTextVersion: 3 });
      }
      return null;
    };
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('consent-use-location')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('consent-use-location'));
    await waitFor(() => expect(screen.getByRole('header', { name: 'Şehir seç' })).toBeTruthy());
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  });

  it('403 LOCATION_CONSENT_REQUIRED (sunucu rızayı tanımadı): K-01 uyarı kutusuyla', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue(permission('granted'));
    const server = startOutfitServer({
      locationConsent: { status: 'GRANTED', textVersion: 2, updatedAt: null },
    } as never);
    server.handle = (request, path) =>
      path === '/weather'
        ? apiError(
            403,
            'LOCATION_CONSENT_REQUIRED',
            'Konumunu kullanmak için önce izin vermelisin.',
          )
        : null;
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('consent-required')).toBeTruthy());
    expect(screen.getByText('Konumunu kullanmak için önce izin vermelisin.')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Konumunu kullanalım mı?' })).toBeTruthy();
  });

  it('rıza kaydedilirken bağlantı yok: kutu + "Tekrar dene"; izin penceresi açılmaz', async () => {
    const server = startOutfitServer();
    server.handle = (request, path) =>
      path === '/me/location-consent' ? (networkFailure() as never) : null;
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('consent-use-location')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('consent-use-location'));
    await waitFor(() => expect(screen.getByTestId('consent-offline')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Tekrar dene' })).toBeTruthy();
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  });

  it('rıza verildi ama telefon izni reddedildi: K-01 yeniden sorulmaz, K-02 açılır', async () => {
    jest.mocked(Location.requestForegroundPermissionsAsync).mockResolvedValue(permission('denied'));
    startOutfitServer();
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('consent-use-location')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('consent-use-location'));
    await waitFor(() => expect(screen.getByRole('header', { name: 'Şehir seç' })).toBeTruthy());
  });
});

describe('K-03 hava hata sırası ve K-05 mevsim (KOMBIN-HAVA-01)', () => {
  it('adım 1 yalnız "Şehir seç"; seçilen şehirle de alınamazsa adım 2 "Mevsimi seç"; mevsimle öneri', async () => {
    const server = cityServer();
    server.handle = (request, path) =>
      path === '/weather' ? apiError(503, 'WEATHER_UNAVAILABLE', 'Hava bilgisi alınamadı.') : null;
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('weather-error-1')).toBeTruthy());
    expect(screen.getByText('Şehir seçerek yeniden deneyebilirsin.')).toBeTruthy();
    expect(screen.queryByText('Mevsimi seç')).toBeNull();
    expect(screen.getByTestId('suggest-reason')).toHaveTextContent('Öneri için şehir seç.');

    await fireEvent.press(screen.getByTestId('weather-error-pick-city'));
    await waitFor(() => expect(screen.getByTestId(`city-${ANKARA}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`city-${ANKARA}`));
    await waitFor(() => expect(screen.getByTestId('weather-error-2')).toBeTruthy());
    expect(bodyOf(requestsTo(server, '/me/preferences', 'PATCH')[0])).toEqual({ cityId: ANKARA });
    expect(
      screen.getByText('Ankara için de alınamadı. Mevsimi kendin seçip öneri alabilirsin.'),
    ).toBeTruthy();
    expect(screen.getByTestId('suggest-reason')).toHaveTextContent('Öneri için mevsim seç.');

    await fireEvent.press(screen.getByTestId('weather-pick-season'));
    await waitFor(() => expect(screen.getByTestId('season-WINTER')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('season-WINTER'));
    await waitFor(() =>
      expect(screen.getByTestId('manual-season')).toHaveTextContent('Mevsim: Kış'),
    );

    await suggestAndOpen();
    const [suggestion] = requestsTo(server, '/suggestions');
    expect(bodyOf(suggestion)).toMatchObject({
      activity: 'WORK_SCHOOL',
      conditions: { type: 'MANUAL', season: 'WINTER' },
      mode: 'INITIAL',
    });
  });

  it('hava kartından "Şehir seç" (konum kullanılırken) yalnız bugün içindir: PATCH yok', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue(permission('granted'));
    const server = startOutfitServer({
      locationConsent: { status: 'GRANTED', textVersion: 2, updatedAt: null },
    } as never);
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('weather-card')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('weather-pick-city'));
    await waitFor(() =>
      expect(screen.getByText('Bu şehir yalnız bugün için kullanılır.')).toBeTruthy(),
    );
    await fireEvent.press(screen.getByTestId(`city-${ANKARA}`));
    await waitFor(() => expect(screen.getByText('Ankara · seçtiğin şehir')).toBeTruthy());
    expect(requestsTo(server, '/me/preferences', 'PATCH')).toHaveLength(0);
    expect(bodyOf(requestsTo(server, '/weather').at(-1))).toMatchObject({ cityId: ANKARA });
  });

  it('K-02 şehir kaydı bağlantısızken: satır seçili kalır, "Bağlantı yok." + "Tekrar dene"', async () => {
    const server = startOutfitServer();
    server.handle = (request, path) =>
      path === '/me/preferences' ? (networkFailure() as never) : null;
    seedSession();
    await renderApp('/sehir-sec');
    await waitFor(() => expect(screen.getByTestId(`city-${ISTANBUL}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`city-${ISTANBUL}`));
    await waitFor(() => expect(screen.getByTestId('city-offline')).toBeTruthy());
    expect(screen.getByTestId(`city-${ISTANBUL}`)).toBeChecked();
    await fireEvent.changeText(screen.getByTestId('city-search'), 'Ankaraa');
    expect(screen.getByText('Şehir bulunamadı.')).toBeTruthy();
  });

  it('aktivite seçilmemişse "Kombin öner" pasif ve nedeni yazılı', async () => {
    cityServer({ preferences: { cityId: ISTANBUL, lastActivity: null, avatarId: 14 } } as never);
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('weather-card')).toBeTruthy());
    expect(screen.getByTestId('suggest-reason')).toHaveTextContent('Öneri için aktivite seç.');
    expect(screen.getByTestId('suggest')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('activity-SPORT'));
    expect(screen.queryByTestId('suggest-reason')).toBeNull();
  });
});

describe('"Kombin öner" ve K-04 durumları', () => {
  it('OK: istek gövdesi, özet satırı, "Öneri 1 / 3", notlar ve parça şeridi', async () => {
    const server = cityServer();
    server.handle = (request, path) =>
      path === '/suggestions'
        ? jsonResponse(
            200,
            suggestionsBody({
              outfits: [
                outfit(1, [1, 2], { notes: ['NO_SHOES', 'NO_OUTERWEAR'] }),
                outfit(2, [4, 2]),
                outfit(3, [1, 5]),
              ],
            }),
          )
        : null;
    await openWithWeather(server);
    await suggestAndOpen();
    expect(bodyOf(requestsTo(server, '/suggestions')[0])).toEqual({
      activity: 'WORK_SCHOOL',
      timeZone: expect.any(String),
      conditions: { type: 'WEATHER', tempMaxC: 14, precipitation: true },
      mode: 'INITIAL',
      ignoreDislikes: false,
      relaxRules: false,
    });
    expect(screen.getByTestId('summary')).toHaveTextContent('En yüksek 14° · Yağış var · İş/Okul');
    expect(screen.getByText('Öneri 1 / 3')).toBeTruthy();
    expect(screen.getByText('Bu kombine uygun ayakkabın yok.')).toBeTruthy();
    expect(screen.getByText('Bugün için uygun dış giyimin yok.')).toBeTruthy();
    // Kesik görüntü henüz yok (M3b): parçalar avatarın yanında kart olarak ve şeritte.
    await waitFor(() =>
      expect(screen.getAllByLabelText('Üst, Kırmızı. Büyük fotoğrafı aç').length).toBeGreaterThan(
        0,
      ),
    );
    // M4b: her kartta "Bunu giydim" (g4-oneri-7); bugün giyilmemiş kartta rozet yok.
    expect(screen.getAllByRole('button', { name: 'Bunu giydim' })).toHaveLength(3);
    expect(screen.queryByText('Bugün giydin')).toBeNull();
  });

  it('SINGLE: başlıksız tek kart, API mesajı, "Kıyafet ekle" ve "Kirlileri gör"', async () => {
    const server = cityServer();
    server.handle = (request, path) =>
      path === '/suggestions'
        ? jsonResponse(
            200,
            suggestionsBody({
              status: 'SINGLE',
              outfits: [outfit(1, [1, 2])],
              message: 'Daha fazla öneri için gardırobuna parça ekle veya kirlileri temiz yap',
              actions: ['ADD_ITEMS', 'SHOW_DIRTY'],
            }),
          )
        : null;
    await openWithWeather(server);
    await suggestAndOpen();
    expect(screen.getByTestId('single-message')).toBeTruthy();
    expect(screen.queryByText(/Öneri 1 \//)).toBeNull();
    expect(screen.getByRole('button', { name: 'Kıyafet ekle' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Kirlileri gör' })).toBeTruthy();
    expect(screen.queryByTestId('more')).toBeNull();
  });

  it('INSUFFICIENT + TAG_ITEMS + canRelax: etiketle birincil; "Kuralları gevşet" relaxRules ile yineler', async () => {
    const server = cityServer();
    server.handle = (request, path) => {
      if (path !== '/suggestions') return null;
      const relaxed = bodyOf(request).relaxRules === true;
      return jsonResponse(
        200,
        relaxed
          ? suggestionsBody()
          : suggestionsBody({
              status: 'INSUFFICIENT',
              outfits: [],
              message: 'Davet için etiketli altın yok.',
              actions: ['TAG_ITEMS', 'ADD_ITEMS', 'SHOW_DIRTY'],
              canRelax: true,
            }),
      );
    };
    await openWithWeather(server);
    await suggestAndOpen();
    expect(screen.getByText('Davet için etiketli altın yok.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Parçalarını etiketle' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Kıyafet ekle' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Kirlileri gör' })).toBeTruthy();
    await fireEvent.press(screen.getByTestId('action-relax'));
    await waitFor(() => expect(screen.getByText('Öneri 1 / 3')).toBeTruthy());
    expect(bodyOf(requestsTo(server, '/suggestions').at(-1))).toMatchObject({ relaxRules: true });
  });

  it('ALL_DISLIKED: "Beğenmediklerimi yine de göster" ignoreDislikes ile yineler', async () => {
    const server = cityServer();
    server.handle = (request, path) => {
      if (path !== '/suggestions') return null;
      return jsonResponse(
        200,
        bodyOf(request).ignoreDislikes === true
          ? suggestionsBody({
              outfits: [outfit(1, [1, 2], { feedback: 'DISLIKE' }), outfit(2, [4, 2])],
            })
          : suggestionsBody({
              status: 'ALL_DISLIKED',
              outfits: [],
              message: 'Gardırobundaki uygun kombinlerin hepsini son 30 günde beğenmedin.',
              actions: ['ADD_ITEMS', 'SHOW_DISLIKED'],
            }),
      );
    };
    await openWithWeather(server);
    await suggestAndOpen();
    expect(
      screen.getByText('Gardırobundaki uygun kombinlerin hepsini son 30 günde beğenmedin.'),
    ).toBeTruthy();
    await fireEvent.press(screen.getByTestId('action-disliked'));
    await waitFor(() => expect(screen.getByText('Öneri 1 / 2')).toBeTruthy());
    expect(bodyOf(requestsTo(server, '/suggestions').at(-1))).toMatchObject({
      ignoreDislikes: true,
    });
    expect(pressed(`dislike-${outfitKey(1)}`)).toBe(true);
  });

  it('sunucu EMPTY_WARDROBE: K-04 açılmaz, K-03 "Gardırobun boş"', async () => {
    const server = cityServer();
    server.handle = (request, path) =>
      path === '/suggestions'
        ? jsonResponse(
            200,
            suggestionsBody({
              status: 'EMPTY_WARDROBE',
              outfits: [],
              message: 'Gardırobun boş.',
              actions: ['UPLOAD_WARDROBE'],
            }),
          )
        : null;
    await openWithWeather(server);
    await fireEvent.press(screen.getByTestId('suggest'));
    await waitFor(() => expect(screen.getByTestId('outfit-empty-wardrobe')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Gardırobunu yükle' })).toBeTruthy();
    expect(screen.queryByRole('header', { name: 'Öneriler' })).toBeNull();
  });

  it('bağlantı yok: "Bağlantı yok, öneri alınamadı" + "Tekrar dene"; K-04 açılmaz', async () => {
    const server = cityServer();
    server.handle = (request, path) =>
      path === '/suggestions' ? (networkFailure() as never) : null;
    await openWithWeather(server);
    await fireEvent.press(screen.getByTestId('suggest'));
    await waitFor(() => expect(screen.getByTestId('suggest-failed')).toBeTruthy());
    expect(screen.getByText('Bağlantı yok, öneri alınamadı')).toBeTruthy();
    expect(screen.getByTestId('suggest-retry')).toBeTruthy();
    expect(screen.getByTestId('weather-card')).toBeTruthy();
  });

  it('telefonda: gardırop boş → istek gitmez, "Gardırobun boş"', async () => {
    const server = cityServer({}, { total: 0 });
    server.items.length = 0;
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('outfit-empty-wardrobe')).toBeTruthy());
    expect(requestsTo(server, '/suggestions')).toHaveLength(0);
  });

  it('telefonda: parçaların hepsi işleniyor → "Parçaların hazırlanıyor" + "Gardırobu aç"', async () => {
    const server = cityServer({}, { total: 3, processing: 3, untagged: 3 });
    await openWithWeather(server);
    await fireEvent.press(screen.getByTestId('suggest'));
    await waitFor(() => expect(screen.getByTestId('outfit-preparing')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Gardırobu aç' })).toBeTruthy();
    expect(requestsTo(server, '/suggestions')).toHaveLength(0);
  });

  it('telefonda: hepsi etiket bekliyor → istek gitmez, avatar yokken G-10 açılmaz, K-04 mesajı', async () => {
    const server = cityServer(
      { preferences: { cityId: ISTANBUL, lastActivity: 'WORK_SCHOOL', avatarId: null } } as never,
      { total: 14, untagged: 14 },
    );
    await openWithWeather(server);
    await suggestAndOpen();
    expect(
      screen.getByText('14 parçan etiket bekliyor. Etiketlediğin parçalarla kombin önerebiliriz.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Parçalarını etiketle' })).toBeTruthy();
    expect(requestsTo(server, '/suggestions')).toHaveLength(0);
  });

  it('"Başka öner" MORE; NO_MORE gelince kartlar kalır, bilgi kutusu çıkar', async () => {
    const server = cityServer();
    server.handle = (request, path) =>
      path === '/suggestions' && bodyOf(request).mode === 'MORE'
        ? jsonResponse(200, suggestionsBody({ status: 'NO_MORE', outfits: [] }))
        : null;
    await openWithWeather(server);
    await suggestAndOpen();
    await fireEvent.press(screen.getByTestId('more'));
    await waitFor(() =>
      expect(screen.getByText('Bugün için gösterilecek yeni kombin kalmadı.')).toBeTruthy(),
    );
    expect(screen.getByText('Öneri 1 / 3')).toBeTruthy();
    expect(screen.queryByTestId('more')).toBeNull();
  });
});

describe('G-10 avatarını seç', () => {
  it('ilk seçim: hiçbiri seçili gelmez; "Devam" → PATCH avatarId → öneri → K-04', async () => {
    const server = cityServer({
      preferences: { cityId: ISTANBUL, lastActivity: 'WORK_SCHOOL', avatarId: null },
    } as never);
    await openWithWeather(server);
    await fireEvent.press(screen.getByTestId('suggest'));
    await waitFor(() => expect(screen.getByRole('header', { name: 'Avatarını seç' })).toBeTruthy());
    expect(requestsTo(server, '/suggestions')).toHaveLength(0);
    expect(screen.getByTestId('avatar-submit')).toBeDisabled();
    expect(screen.getByTestId('avatar-reason')).toHaveTextContent(
      'Devam etmek için bir avatar seç.',
    );
    expect(screen.getByTestId('avatar-placeholder', { includeHiddenElements: true })).toBeTruthy();

    await fireEvent.press(screen.getByTestId('avatar-14'));
    expect(screen.getByTestId('avatar-14')).toBeChecked();
    expect(screen.getByLabelText('Önizleme: Kadın avatar 4')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('avatar-submit'));
    await waitFor(() => expect(screen.getByRole('header', { name: 'Öneriler' })).toBeTruthy());
    expect(bodyOf(requestsTo(server, '/me/preferences', 'PATCH')[0])).toEqual({ avatarId: 14 });
    expect(requestsTo(server, '/suggestions')).toHaveLength(1);
  });

  it('kayıt başarısız: ekran açık, seçim durur, "Avatar kaydedilemedi. Tekrar dene.", öneri istenmez', async () => {
    const server = cityServer({
      preferences: { cityId: ISTANBUL, lastActivity: 'WORK_SCHOOL', avatarId: null },
    } as never);
    server.handle = (request, path) =>
      path === '/me/preferences' ? (networkFailure() as never) : null;
    await openWithWeather(server);
    await fireEvent.press(screen.getByTestId('suggest'));
    await waitFor(() => expect(screen.getByTestId('avatar-3')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('avatar-3'));
    await fireEvent.press(screen.getByTestId('avatar-submit'));
    await waitFor(() =>
      expect(screen.getByText('Avatar kaydedilemedi. Tekrar dene.')).toBeTruthy(),
    );
    expect(screen.getByTestId('avatar-3')).toBeChecked();
    expect(requestsTo(server, '/suggestions')).toHaveLength(0);
  });

  it('Ayarlar kipi: mevcut avatar seçili gelir, "Kaydet" PATCH gönderir', async () => {
    const server = startOutfitServer({
      preferences: { cityId: null, lastActivity: null, avatarId: 7 },
    } as never);
    seedSession();
    await renderApp('/avatar-sec?mod=ayar');
    await waitFor(() => expect(screen.getByTestId('avatar-7')).toBeChecked());
    expect(screen.getByRole('button', { name: 'Kaydet' })).toBeTruthy();
    await fireEvent.press(screen.getByTestId('avatar-3'));
    await fireEvent.press(screen.getByTestId('avatar-submit'));
    await waitFor(() => expect(requestsTo(server, '/me/preferences', 'PATCH')).toHaveLength(1));
    expect(bodyOf(requestsTo(server, '/me/preferences', 'PATCH')[0])).toEqual({ avatarId: 3 });
    expect(requestsTo(server, '/suggestions')).toHaveLength(0);
  });
});

describe('Beğendim / Beğenmedim (11.2, 11.3) ve K-06', () => {
  async function openSuggestions(server: OutfitServer) {
    await openWithWeather(server);
    await suggestAndOpen();
  }

  it('Beğendim → PUT (kartın parçaları); yeniden dokunuş → DELETE ile geri alınır', async () => {
    const server = cityServer();
    await openSuggestions(server);
    const like = screen.getByTestId(`like-${outfitKey(1)}`);
    await fireEvent.press(like);
    await waitFor(() => expect(requestsTo(server, '/outfit-feedback', 'PUT')).toHaveLength(1));
    expect(bodyOf(requestsTo(server, '/outfit-feedback', 'PUT')[0])).toEqual({
      itemIds: [itemId(1), itemId(2), itemId(3)],
      verdict: 'LIKE',
    });
    await waitFor(() => expect(pressed(`like-${outfitKey(1)}`)).toBe(true));

    await fireEvent.press(screen.getByTestId(`like-${outfitKey(1)}`));
    await waitFor(() =>
      expect(requestsTo(server, `/outfit-feedback/${outfitKey(1)}`, 'DELETE')).toHaveLength(1),
    );
    await waitFor(() => expect(pressed(`like-${outfitKey(1)}`)).toBe(false));
  });

  it('Beğenmedim seçiliyken Beğendim: tek seçim; kart ekranda kalır', async () => {
    const server = cityServer();
    await openSuggestions(server);
    await fireEvent.press(screen.getByTestId(`dislike-${outfitKey(1)}`));
    await waitFor(() => expect(pressed(`dislike-${outfitKey(1)}`)).toBe(true));
    await fireEvent.press(screen.getByTestId(`like-${outfitKey(1)}`));
    await waitFor(() => expect(pressed(`like-${outfitKey(1)}`)).toBe(true));
    expect(pressed(`dislike-${outfitKey(1)}`)).toBe(false);
    const verdicts = requestsTo(server, '/outfit-feedback', 'PUT').map((r) => bodyOf(r).verdict);
    expect(verdicts).toEqual(['DISLIKE', 'LIKE']);
    expect(screen.getByTestId(`outfit-${outfitKey(1)}`)).toBeTruthy();
  });

  it('bağlantı yok: dokunuş geri alınır, kart içinde "Bağlantı yok." + "Tekrar dene"', async () => {
    const server = cityServer();
    let fail = true;
    server.handle = (request, path) =>
      path === '/outfit-feedback' && fail ? (networkFailure() as never) : null;
    await openSuggestions(server);
    await fireEvent.press(screen.getByTestId(`like-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('feedback-offline')).toBeTruthy());
    expect(pressed(`like-${outfitKey(1)}`)).toBe(false);
    fail = false;
    await fireEvent.press(screen.getByTestId('feedback-retry'));
    await waitFor(() => expect(pressed(`like-${outfitKey(1)}`)).toBe(true));
    expect(screen.queryByTestId('feedback-offline')).toBeNull();
  });

  it('422 ITEM_NOT_READY: API metni, "Tekrar dene" yok, öneriler yenilenir', async () => {
    const server = cityServer();
    server.handle = (request, path) =>
      path === '/outfit-feedback'
        ? apiError(422, 'ITEM_NOT_READY', 'Parçalardan biri hazır değil.')
        : null;
    await openSuggestions(server);
    const before = requestsTo(server, '/suggestions').length;
    await fireEvent.press(screen.getByTestId(`like-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByText('Parçalardan biri hazır değil.')).toBeTruthy());
    expect(screen.queryByTestId('feedback-retry')).toBeNull();
    expect(pressed(`like-${outfitKey(1)}`)).toBe(false);
    await waitFor(() => expect(requestsTo(server, '/suggestions').length).toBeGreaterThan(before));
  });

  it('parçaya dokununca K-06: kategori başlıkta, renk ve mevsim altta', async () => {
    const server = cityServer();
    await openSuggestions(server);
    const [part] = screen.getAllByTestId(`part-${itemId(1)}`);
    await fireEvent.press(part!);
    await waitFor(() => expect(screen.getByTestId('outfit-item-photo')).toBeTruthy());
    expect(screen.getByRole('header', { name: 'Üst' })).toBeTruthy();
    expect(screen.getByText('Kırmızı · Kış')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Kapat' })).toBeTruthy();
  });
});

describe('Kugisaki inceleme düzeltmeleri (M4a)', () => {
  const granted = {
    locationConsent: { status: 'GRANTED', textVersion: 2, updatedAt: null },
  } as never;

  it('izin penceresi yalnız rıza PUT yanıtından sonra açılır; gönderilirken "Şehir seçerek devam et" pasif', async () => {
    const server = startOutfitServer();
    let release: () => void = () => undefined;
    server.handle = (request, path) => {
      if (path !== '/me/location-consent') return null;
      return new Promise<Response>((resolve) => {
        release = () =>
          resolve(
            jsonResponse(200, {
              locationConsent: { status: 'GRANTED', textVersion: 2, updatedAt: null },
            }),
          );
      }) as never;
    };
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('consent-use-location')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('consent-use-location'));
    await waitFor(() => expect(screen.getByTestId('consent-pick-city')).toBeDisabled());
    expect(requestsTo(server, '/me/location-consent')).toHaveLength(1);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    release();
    await waitFor(() => expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalled());
  });

  it('rıza PUT 500: genel hata kutusu + "Tekrar dene" (sarı konum kutusu değil)', async () => {
    const server = startOutfitServer();
    server.handle = (request, path) =>
      path === '/me/location-consent'
        ? apiError(500, 'INTERNAL_ERROR', 'Bir şeyler ters gitti.')
        : null;
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('consent-use-location')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('consent-use-location'));
    await waitFor(() => expect(screen.getByTestId('consent-error')).toBeTruthy());
    expect(screen.queryByTestId('consent-required')).toBeNull();
    expect(screen.getByRole('button', { name: 'Tekrar dene' })).toBeTruthy();
  });

  it('konum alınamadı (LocationUnavailable) ve kayıtlı şehir yok → K-02', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue(permission('granted'));
    jest.mocked(Location.getCurrentPositionAsync).mockRejectedValue(new Error('kapalı'));
    const server = startOutfitServer(granted);
    await openOutfitTab();
    await waitFor(() => expect(screen.getByRole('header', { name: 'Şehir seç' })).toBeTruthy());
    expect(requestsTo(server, '/weather')).toHaveLength(0);
  });

  it('konumla hava 503 ve kayıtlı şehir var → kayıtlı şehirle yeniden denenir', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue(permission('granted'));
    const server = startOutfitServer({
      ...(granted as object),
      preferences: { cityId: ISTANBUL, lastActivity: null, avatarId: 14 },
    } as never);
    server.handle = (request, path) =>
      path === '/weather' && bodyOf(request).location
        ? apiError(503, 'WEATHER_UNAVAILABLE', 'Hava bilgisi alınamadı.')
        : null;
    await openOutfitTab();
    await waitFor(() => expect(screen.getByText('İstanbul · seçtiğin şehir')).toBeTruthy());
    const bodies = requestsTo(server, '/weather').map(bodyOf);
    expect(bodies[0]).toHaveProperty('location');
    expect(bodies.at(-1)).toMatchObject({ cityId: ISTANBUL });
  });

  it('konumla hava 429 ve bugün hava yok: mevsim seçimi sunulur, şehre geçilmez', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue(permission('granted'));
    const server = startOutfitServer({
      ...(granted as object),
      preferences: { cityId: ISTANBUL, lastActivity: 'CASUAL', avatarId: 14 },
    } as never);
    server.handle = (request, path) =>
      path === '/weather'
        ? apiError(429, 'RATE_LIMITED', 'Çok fazla istek gönderdin, biraz sonra tekrar dene.')
        : null;
    await openOutfitTab();
    await waitFor(() => expect(screen.getByTestId('weather-error-2')).toBeTruthy());
    expect(
      screen.getByText('Hava bilgisi şu an alınamıyor. Mevsimi kendin seçip öneri alabilirsin.'),
    ).toBeTruthy();
    expect(screen.getByTestId('weather-pick-season')).toBeTruthy();
    expect(requestsTo(server, '/weather').every((r) => bodyOf(r).location)).toBe(true);
  });

  it('K-04 yüklenirken "Kombinler hazırlanıyor…" yazar', async () => {
    const server = cityServer();
    let release: () => void = () => undefined;
    server.handle = (request, path) =>
      path === '/suggestions'
        ? (new Promise<Response>((resolve) => {
            release = () => resolve(jsonResponse(200, suggestionsBody()));
          }) as never)
        : null;
    updateOutfitFlow({
      request: {
        activity: 'CASUAL',
        conditions: { type: 'WEATHER', tempMaxC: 14, precipitation: true },
        timeZone: 'Europe/Istanbul',
        localDate: '2026-12-12',
        ignoreDislikes: false,
        relaxRules: false,
      },
    });
    seedSession();
    await renderApp('/oneriler');
    await waitFor(() => expect(screen.getByTestId('suggestions-loading')).toBeTruthy());
    expect(screen.getByText('Kombinler hazırlanıyor…')).toBeTruthy();
    release();
    await waitFor(() => expect(screen.getByText('Öneri 1 / 3')).toBeTruthy());
  });

  it('K-04 EMPTY_WARDROBE: G-01 boş gardırop metni + "Gardırobunu yükle"', async () => {
    const server = cityServer();
    server.handle = (request, path) => {
      if (path !== '/suggestions') return null;
      return jsonResponse(
        200,
        bodyOf(request).relaxRules === true
          ? suggestionsBody({
              status: 'EMPTY_WARDROBE',
              outfits: [],
              message: 'Gardırop boş.',
              actions: ['UPLOAD_WARDROBE'],
            })
          : suggestionsBody({
              status: 'INSUFFICIENT',
              outfits: [],
              message: 'Davet için etiketli altın yok.',
              actions: ['ADD_ITEMS'],
              canRelax: true,
            }),
      );
    };
    await openWithWeather(server);
    await suggestAndOpen();
    await fireEvent.press(screen.getByTestId('action-relax'));
    await waitFor(() => expect(screen.getByTestId('suggestions-EMPTY_WARDROBE')).toBeTruthy());
    expect(screen.getByText('Gardırobun boş')).toBeTruthy();
    expect(screen.queryByText('Gardırop boş.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Gardırobunu yükle' })).toBeTruthy();
  });

  it('"Kombin öner" istek sürerken ikinci dokunuş yeni istek göndermez', async () => {
    const server = cityServer();
    let release: () => void = () => undefined;
    server.handle = (request, path) =>
      path === '/suggestions'
        ? (new Promise<Response>((resolve) => {
            release = () => resolve(jsonResponse(200, suggestionsBody()));
          }) as never)
        : null;
    await openWithWeather(server);
    await fireEvent.press(screen.getByTestId('suggest'));
    await fireEvent.press(screen.getByTestId('suggest'));
    expect(screen.getByText('Kombinler hazırlanıyor…')).toBeTruthy();
    expect(requestsTo(server, '/suggestions')).toHaveLength(1);
    release();
    await waitFor(() => expect(screen.getByRole('header', { name: 'Öneriler' })).toBeTruthy());
    expect(requestsTo(server, '/suggestions')).toHaveLength(1);
  });

  it('kalıcı önbelleğe (flush sonrası) hava ve öneri sorgusu yazılmaz', async () => {
    const server = cityServer();
    await openWithWeather(server);
    await suggestAndOpen();
    await queryPersister.flush();
    const raw = (await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)) ?? '';
    expect(raw).toContain('wardrobe');
    expect(raw).not.toContain('"outfit"');
    expect(raw).not.toContain('41.01');
  });

  it('çıkışta (kullanıcı verisi temizliği) kombin akışı sıfırlanır', async () => {
    updateOutfitFlow({
      todayCity: { cityId: ANKARA, localDate: '2026-12-12' },
      consentDeclined: true,
      notice: 'network',
    });
    await clearUserData(appQueryClient);
    expect(getOutfitFlow()).toMatchObject({
      todayCity: null,
      consentDeclined: false,
      notice: null,
      request: null,
    });
  });
});
