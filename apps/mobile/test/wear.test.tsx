// M4b: "Bunu giydim" (12.1, K-04 + P-10), Giydiklerim (12.2, P-30/P-31) ve "Beğendiğim kombinler"
// (11.3/11.4, G-09). Paylaşım köprüsü gerektiğinde çizimden sonra sahteyle değiştirilir.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import * as Network from 'expo-network';
import { act, fireEvent, screen, waitFor, within } from 'expo-router/testing-library';
import { updateOutfitFlow } from '../src/outfit/flow';
import { formatLocalDate } from '../src/outfit/texts';
import { localDateOf } from '../src/outfit/time';
import { appQueryClient, shouldRetry } from '../src/query/queryClient';
import { signOutLocally } from '../src/session/userData';
import { SHARE_WINDOW_MS, registerShareBridge, shareStateOf } from '../src/share/bridge';
import { SHARE_QUEUE_STORAGE_KEY } from '../src/share/engine';
import type { ShareJob } from '../src/share/types';
import { WEAR_KEYS } from '../src/wear/api';
import { conditionsLabel, dayHeader, previousDay, shortDate, upperTr } from '../src/wear/texts';
import { USER_ID, renderApp, resetApp, seedSession } from './appHarness';
import { jsonResponse, type RecordedRequest } from './helpers';
import {
  apiError,
  bodyOf,
  outfit,
  outfitKey,
  startOutfitServer,
  suggestionsBody,
  type OutfitServer,
} from './outfitFixtures';
import { itemId, media } from './wardrobeFixtures';

const networkFailure = () => Promise.reject(new TypeError('Network request failed'));

/** HTTP `Date` başlığı (IMF-fixdate, Fastify'ın gönderdiği biçim). */
const httpDate = (ms: number) => new Date(ms).toUTCString();

/** Telefon bağlantısız (expo-network sahtesi; kök yerleşim onlineManager'a bağlar). */
function goOffline() {
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
    isConnected: false,
    isInternetReachable: false,
  } as Network.NetworkState);
}

beforeEach(async () => {
  await resetApp();
});

afterEach(() => {
  appQueryClient.clear();
  appQueryClient.setQueryDefaults(WEAR_KEYS.liked, { retry: shouldRetry });
});

function requestsTo(server: OutfitServer, path: string, method?: string) {
  return server.requests.filter(
    (request) =>
      request.url.split('/api/v1')[1]?.split('?')[0] === path &&
      (method === undefined || request.method === method),
  );
}

function wearLogId(n: number): string {
  return `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function wearLog(n: number, overrides: Record<string, unknown> = {}) {
  return {
    id: wearLogId(n),
    localDate: localDateOf(),
    activity: 'WORK_SCHOOL',
    conditions: { type: 'WEATHER', tempMaxC: 11.2, precipitation: true },
    outfitKey: outfitKey(1),
    items: [1, 2, 3].map((id, index) => ({
      itemId: itemId(id),
      slot: (['TOP', 'BOTTOM', 'SHOES'] as const)[index],
      photo: media(id),
      cleanupStatus: 'FAILED',
      activeView: 'ORIGINAL',
      cutout: null,
    })),
    share: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

const INPUT = {
  activity: 'WORK_SCHOOL' as const,
  conditions: { type: 'WEATHER' as const, tempMaxC: 14, precipitation: true },
  timeZone: 'Europe/Istanbul',
  localDate: '2026-12-12',
  ignoreDislikes: false,
  relaxRules: false,
};

/** K-04'ü öneri isteğiyle doğrudan açar (K-03 akışı M4a testlerinde). */
async function openSuggestions(
  server: OutfitServer,
  wear: (request: RecordedRequest) => Response | Promise<Response> | null,
  input: typeof INPUT | Record<string, unknown> = INPUT,
) {
  const previous = server.handle;
  server.handle = (request, path) => {
    if (path === '/wear-logs' && request.method === 'POST') return wear(request) as Response;
    return previous(request, path);
  };
  updateOutfitFlow({ request: input as typeof INPUT });
  seedSession();
  await renderApp('/oneriler');
  await waitFor(() => expect(screen.getByText('Öneri 1 / 3')).toBeTruthy());
}

interface FiberLike {
  memoizedProps?: { onPress?: unknown } | null;
  return: FiberLike | null;
}

/**
 * Düğmenin `onPress` işleyicisini React ağacından alır: `fireEvent` her dokunuşu ayrı act'te
 * işlediğinden aynı act içinde çift dokunuş (durum güncellenmeden) yalnız böyle denenebilir.
 */
function onPressOf(element: unknown): () => void {
  let fiber = (element as { unstable_fiber: FiberLike | null }).unstable_fiber;
  while (fiber) {
    const handler = fiber.memoizedProps?.onPress;
    if (typeof handler === 'function') return handler as () => void;
    fiber = fiber.return;
  }
  throw new Error('onPress bulunamadı');
}

/**
 * Uygulama yeniden açılmış gibi: kalıcı paylaşım kuyruğunda bu kayda ait, sunucunun kalıcı retle
 * (`422 BANNED_CONTENT`) kapattığı satır durur (K-1; PAYLASIM-01 rev. 16.25). Açılışta
 * `shareQueue.load` diskten okur; gerçek köprü bağlanır.
 */
async function seedClosedShare(log: ReturnType<typeof wearLog>) {
  const job: ShareJob = {
    id: 'eeeeeeee-0000-4000-8000-000000000001',
    wearLogId: log.id,
    wearLogCreatedAt: log.createdAt,
    conditions: log.conditions as ShareJob['conditions'],
    activity: 'WORK_SCHOOL',
    caption: 'kötü söz',
    itemIds: [],
    fileUri: null,
    state: 'closed',
    shareId: null,
    acceptedAt: null,
    createdAt: Date.now(),
    closedCode: 'BANNED_CONTENT',
  };
  await AsyncStorage.setItem(
    SHARE_QUEUE_STORAGE_KEY,
    JSON.stringify({ version: 1, owner: USER_ID, data: { removedNotice: false, jobs: [job] } }),
  );
}

/**
 * Dokunuştan sonra olası gezinmenin, sorguların ve zamanlayıcıların işlenmesini bekler: "açılmaz"
 * gibi olumsuz denetimler ancak bundan SONRA anlamlıdır (K-4); aksi halde ekran henüz
 * çizilmediği için yanlışlıkla geçer. `renderRouter` sahte zamanlayıcı açtığından süre ilerletilir.
 */
async function settle() {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1_000);
  });
}

/** Sahte köprü: gerçek köprü kök yerleşimde bağlandığı için çizimden SONRA çağrılır. */
async function bridgeMock(local: boolean) {
  const bridge = {
    start: jest.fn(),
    hasLocalPhoto: jest.fn(() => local),
    localState: jest.fn(() => (local ? ('failed' as const) : null)),
    retry: jest.fn(),
  };
  await act(async () => {
    registerShareBridge(bridge);
  });
  return bridge;
}

describe('"Bunu giydim" (12.1, K-04 + P-10)', () => {
  it('201: istek kartın parçaları + aktivite + telefonun saat dilimi + koşul; "Kaydediliyor"; P-10 açılır', async () => {
    const server = startOutfitServer();
    let release: () => void = () => undefined;
    await openSuggestions(
      server,
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(jsonResponse(201, { wearLog: wearLog(1) }));
        }) as never,
    );
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByText('Kaydediliyor')).toBeTruthy());
    // Gönderilirken ikinci dokunuş yok sayılır.
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    expect(requestsTo(server, '/wear-logs', 'POST')).toHaveLength(1);
    expect(bodyOf(requestsTo(server, '/wear-logs', 'POST')[0])).toEqual({
      itemIds: [itemId(1), itemId(2), itemId(3)],
      activity: 'WORK_SCHOOL',
      timeZone: expect.any(String),
      conditions: { type: 'WEATHER', tempMaxC: 14, precipitation: true },
    });
    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId('worn-sheet')).toBeTruthy());
    expect(screen.getByRole('header', { name: 'Giydiklerime kaydedildi.' })).toBeTruthy();
    // Oturum açıkken paylaşım köprüsü bağlıdır (M5a): "Paylaş" + ipucu.
    expect(screen.getByTestId('worn-share')).toBeTruthy();
    expect(screen.getByText('Paylaşım yalnız şimdi yapılabilir.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Parçaları kirli yap' })).toBeTruthy();
    await fireEvent.press(screen.getByTestId('worn-not-now'));
    await waitFor(() => expect(screen.queryByTestId('worn-sheet')).toBeNull());
    expect(screen.getByTestId(`worn-badge-${outfitKey(1)}`)).toHaveTextContent('Bugün giydin');
    expect(screen.queryByTestId(`worn-badge-${outfitKey(2)}`)).toBeNull();
  });

  it('elle seçilen mevsim conditions olarak gider', async () => {
    const server = startOutfitServer();
    await openSuggestions(server, () => jsonResponse(201, { wearLog: wearLog(1) }), {
      ...INPUT,
      conditions: { type: 'MANUAL', season: 'WINTER' },
    });
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(2)}`));
    await waitFor(() => expect(screen.getByTestId('worn-sheet')).toBeTruthy());
    expect(bodyOf(requestsTo(server, '/wear-logs', 'POST')[0])).toMatchObject({
      itemIds: [itemId(4), itemId(2)],
      conditions: { type: 'MANUAL', season: 'WINTER' },
    });
  });

  it('köprü bağlıyken (M5): "Paylaş" + ipucu; "Paylaş" kaydı köprüye verir ve sayfa kapanır', async () => {
    const server = startOutfitServer();
    await openSuggestions(server, () => jsonResponse(201, { wearLog: wearLog(7) }));
    const bridge = await bridgeMock(false);
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('worn-share')).toBeTruthy());
    expect(screen.getByText('Paylaşım yalnız şimdi yapılabilir.')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('worn-share'));
    expect(bridge.start).toHaveBeenCalledWith(expect.objectContaining({ id: wearLogId(7) }));
    await waitFor(() => expect(screen.queryByTestId('worn-sheet')).toBeNull());
  });

  it('"Parçaları kirli yap": 8.6 isDirty, kısa bildirim, düğme kalkar, "Şimdi değil" kalır', async () => {
    const server = startOutfitServer();
    await openSuggestions(server, () => jsonResponse(201, { wearLog: wearLog(1) }));
    const wearHandle = server.handle;
    server.handle = (request, path) =>
      path === '/wardrobe/items/bulk-update'
        ? jsonResponse(200, { updated: 3, items: [] })
        : wearHandle(request, path);
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('worn-dirty')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('worn-dirty'));
    await waitFor(() => expect(screen.getByText('3 parça kirli yapıldı.')).toBeTruthy());
    expect(bodyOf(requestsTo(server, '/wardrobe/items/bulk-update', 'POST')[0])).toEqual({
      itemIds: [itemId(1), itemId(2), itemId(3)],
      changes: { isDirty: true },
    });
    expect(screen.queryByTestId('worn-dirty')).toBeNull();
    expect(screen.getByTestId('worn-not-now')).toBeTruthy();
  });

  it('"Parçaları kirli yap" bağlantı yok: "Bağlantı yok." + "Tekrar dene" ile yinelenir', async () => {
    const server = startOutfitServer();
    await openSuggestions(server, () => jsonResponse(201, { wearLog: wearLog(1) }));
    const wearHandle = server.handle;
    let fail = true;
    server.handle = (request, path) => {
      if (path === '/wardrobe/items/bulk-update') {
        return fail ? (networkFailure() as never) : jsonResponse(200, { updated: 3, items: [] });
      }
      return wearHandle(request, path);
    };
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('worn-dirty')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('worn-dirty'));
    await waitFor(() => expect(screen.getByTestId('worn-dirty-offline')).toBeTruthy());
    fail = false;
    await fireEvent.press(screen.getByTestId('worn-dirty-retry'));
    await waitFor(() => expect(screen.getByText('3 parça kirli yapıldı.')).toBeTruthy());
    expect(screen.queryByTestId('worn-dirty-offline')).toBeNull();
  });

  it('200 (aynı gün aynı kombin): P-10 açılmaz; "Bu kombini bugün zaten giydin." + rozet', async () => {
    const server = startOutfitServer();
    await openSuggestions(server, () => jsonResponse(200, { wearLog: wearLog(1) }));
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('wear-again')).toBeTruthy());
    expect(screen.getByText('Bu kombini bugün zaten giydin.')).toBeTruthy();
    expect(screen.queryByTestId('worn-sheet')).toBeNull();
    expect(screen.queryByText('Paylaş')).toBeNull();
    expect(screen.getByTestId(`worn-badge-${outfitKey(1)}`)).toBeTruthy();
    expect(screen.queryByTestId('wear-share-closed')).toBeNull();
  });

  it('200 + share FAILED, yerel fotoğraf yok (M4b): "Bu kombin artık paylaşılamaz.", düğme yok', async () => {
    const server = startOutfitServer();
    await openSuggestions(server, () =>
      jsonResponse(200, { wearLog: wearLog(1, { share: { id: 'x', status: 'FAILED' } }) }),
    );
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('wear-share-closed')).toBeTruthy());
    expect(screen.getByText('Bu kombin artık paylaşılamaz.')).toBeTruthy();
    expect(screen.queryByTestId('wear-share-retry')).toBeNull();
  });

  it('200 + share FAILED, yerel fotoğraf var ve 24 saat dolmadı: "Paylaşılamadı, tekrar dene" + Tekrar dene', async () => {
    const server = startOutfitServer();
    await openSuggestions(server, () =>
      jsonResponse(200, { wearLog: wearLog(3, { share: { id: 'x', status: 'FAILED' } }) }),
    );
    const bridge = await bridgeMock(true);
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('wear-share-failed')).toBeTruthy());
    expect(screen.getByText('Paylaşılamadı, tekrar dene')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('wear-share-retry'));
    expect(bridge.retry).toHaveBeenCalledWith(wearLogId(3));
  });

  it('200 + share FAILED, 24 saat doldu (SHARE_WINDOW_CLOSED): yerel fotoğraf olsa da kapalı', async () => {
    const server = startOutfitServer();
    const old = new Date(Date.now() - SHARE_WINDOW_MS - 60_000).toISOString();
    await openSuggestions(server, () =>
      jsonResponse(200, {
        wearLog: wearLog(1, { share: { id: 'x', status: 'FAILED' }, createdAt: old }),
      }),
    );
    await bridgeMock(true);
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('wear-share-closed')).toBeTruthy());
  });

  it('K-1 (PAYLASIM-01 rev. 16.25, karar 58): share null + yerel satır BANNED_CONTENT ile kapalı → ikinci dokunuşta "Bu kombin artık paylaşılamaz.", seçici açılmaz', async () => {
    const server = startOutfitServer();
    await seedClosedShare(wearLog(1));
    await openSuggestions(server, () => jsonResponse(200, { wearLog: wearLog(1) }));
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('wear-share-closed')).toBeTruthy());
    expect(screen.getByText('Bu kombin artık paylaşılamaz.')).toBeTruthy();
    expect(screen.queryByTestId('wear-share-retry')).toBeNull();
    expect(screen.queryByTestId('worn-sheet')).toBeNull();
    expect(screen.queryByTestId('worn-share')).toBeNull();
    await fireEvent.press(screen.getByTestId('wear-share-closed'));
    await settle();
    await waitFor(() => expect(screen.getByTestId('wear-share-closed')).toBeTruthy());
    expect(screen.queryByTestId('compose-photo-empty')).toBeNull();
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    // Kalıcı ret yeniden gönderilmez (karar 58).
    expect(requestsTo(server, '/shares', 'POST')).toHaveLength(0);
  });

  it('bağlantı yok: kart içinde "Bağlantı yok." + "Tekrar dene"; yinelenince P-10', async () => {
    const server = startOutfitServer();
    let fail = true;
    await openSuggestions(server, () =>
      fail ? (networkFailure() as never) : jsonResponse(201, { wearLog: wearLog(1) }),
    );
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('wear-offline')).toBeTruthy());
    expect(screen.queryByTestId(`worn-badge-${outfitKey(1)}`)).toBeNull();
    fail = false;
    await fireEvent.press(screen.getByTestId('wear-retry'));
    await waitFor(() => expect(screen.getByTestId('worn-sheet')).toBeTruthy());
    expect(screen.queryByTestId('wear-offline')).toBeNull();
  });

  it('K1 (M4b yönetici kararı): önceki deneme yanıtsız + yeniden deneme 200 & share null → 201 sayılır, P-10 açılır', async () => {
    const server = startOutfitServer();
    let fail = true;
    // İlk istek sunucuda kaydı oluşturdu ama yanıt telefona ulaşmadı; yinelemede 200 döner.
    await openSuggestions(server, () =>
      fail
        ? (networkFailure() as never)
        : jsonResponse(200, { wearLog: wearLog(1) }, { Date: httpDate(Date.now()) }),
    );
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('wear-offline')).toBeTruthy());
    fail = false;
    await fireEvent.press(screen.getByTestId('wear-retry'));
    await waitFor(() => expect(screen.getByTestId('worn-sheet')).toBeTruthy());
    expect(screen.getByTestId('worn-share')).toBeTruthy();
    expect(screen.queryByText('Bu kombini bugün zaten giydin.')).toBeNull();
    const posts = requestsTo(server, '/wear-logs', 'POST');
    expect(posts).toHaveLength(2);
  });

  it('K1: kart denemede zaten "Bugün giydin" ise yanıtsız deneme + 200 share null P-10 açmaz', async () => {
    const server = startOutfitServer();
    server.handle = (request, path) =>
      path === '/suggestions'
        ? jsonResponse(
            200,
            suggestionsBody({
              outfits: [
                outfit(1, [1, 2, 3], { wornToday: true }),
                outfit(2, [4, 2]),
                outfit(3, [1, 5]),
              ],
            }),
          )
        : null;
    let fail = true;
    // Geçerli Date başlığı: P-10'u yalnız `alreadyWorn` şartı engellesin (K-4).
    await openSuggestions(server, () =>
      fail
        ? (networkFailure() as never)
        : jsonResponse(200, { wearLog: wearLog(1) }, { Date: httpDate(Date.now()) }),
    );
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('wear-offline')).toBeTruthy());
    fail = false;
    await fireEvent.press(screen.getByTestId('wear-retry'));
    await waitFor(() => expect(screen.getByTestId('wear-again')).toBeTruthy());
    expect(screen.queryByTestId('worn-sheet')).toBeNull();
  });

  it('K1: kayıt yanıtsız denemeden önce oluşmuşsa (createdAt eski) 201 sayılmaz', async () => {
    const server = startOutfitServer();
    let fail = true;
    const earlier = new Date(Date.now() - 60 * 60_000).toISOString();
    await openSuggestions(server, () =>
      fail
        ? (networkFailure() as never)
        : jsonResponse(
            200,
            { wearLog: wearLog(1, { createdAt: earlier }) },
            { Date: httpDate(Date.now()) },
          ),
    );
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('wear-offline')).toBeTruthy());
    fail = false;
    await fireEvent.press(screen.getByTestId('wear-retry'));
    await waitFor(() => expect(screen.getByTestId('wear-again')).toBeTruthy());
    expect(screen.queryByTestId('worn-sheet')).toBeNull();
  });

  it.each([
    ['yok', undefined],
    ['okunamıyor', 'yesterday noon'],
    ['ISO biçiminde (IMF-fixdate değil)', '2026-12-18T08:00:00Z'],
  ])(
    'K1 (rev. 1.12.7): yanıtın Date başlığı %s → 200 & share null 201 sayılmaz, P-10 açılmaz',
    async (_label, date) => {
      const server = startOutfitServer();
      let fail = true;
      await openSuggestions(server, () =>
        fail
          ? (networkFailure() as never)
          : jsonResponse(200, { wearLog: wearLog(1) }, date === undefined ? {} : { Date: date }),
      );
      await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
      await waitFor(() => expect(screen.getByTestId('wear-offline')).toBeTruthy());
      fail = false;
      await fireEvent.press(screen.getByTestId('wear-retry'));
      await waitFor(() => expect(screen.getByTestId('wear-again')).toBeTruthy());
      expect(screen.queryByTestId('worn-sheet')).toBeNull();
    },
  );

  it('K1: telefon saati sunucudan 1 saat ileride; kayıt sunucu saatiyle ilk gönderimden sonra → P-10 açılır', async () => {
    const server = startOutfitServer();
    const SKEW = -60 * 60_000;
    let fail = true;
    await openSuggestions(server, () => {
      if (fail) return networkFailure() as never;
      const serverNow = Date.now() + SKEW;
      return jsonResponse(
        200,
        { wearLog: wearLog(1, { createdAt: new Date(serverNow - 500).toISOString() }) },
        { Date: httpDate(serverNow) },
      );
    });
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('wear-offline')).toBeTruthy());
    fail = false;
    await fireEvent.press(screen.getByTestId('wear-retry'));
    await waitFor(() => expect(screen.getByTestId('worn-sheet')).toBeTruthy());
  });

  it('K1: telefon saati sunucudan 1 saat geride; önceki dokunuşun kaydı (sunucu saatiyle ilk gönderimden önce) → P-10 açılmaz', async () => {
    const server = startOutfitServer();
    const SKEW = 60 * 60_000;
    let fail = true;
    await openSuggestions(server, () => {
      if (fail) return networkFailure() as never;
      const serverNow = Date.now() + SKEW;
      // Telefon saatiyle "gelecekte" görünür ama sunucu saatiyle 10 dk önce oluşmuştur.
      return jsonResponse(
        200,
        { wearLog: wearLog(1, { createdAt: new Date(serverNow - 10 * 60_000).toISOString() }) },
        { Date: httpDate(serverNow) },
      );
    });
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('wear-offline')).toBeTruthy());
    fail = false;
    await fireEvent.press(screen.getByTestId('wear-retry'));
    await waitFor(() => expect(screen.getByTestId('wear-again')).toBeTruthy());
    expect(screen.queryByTestId('worn-sheet')).toBeNull();
  });

  it('K1: önceki deneme yanıtsız ama 200 + share dolu (paylaşılmış): P-10 açılmaz', async () => {
    const server = startOutfitServer();
    let fail = true;
    await openSuggestions(server, () =>
      fail
        ? (networkFailure() as never)
        : // Geçerli Date başlığı: P-10'u yalnız `share !== null` şartı engellesin (K-4).
          jsonResponse(
            200,
            { wearLog: wearLog(1, { share: { id: 'x', status: 'READY' } }) },
            { Date: httpDate(Date.now()) },
          ),
    );
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('wear-offline')).toBeTruthy());
    fail = false;
    await fireEvent.press(screen.getByTestId('wear-retry'));
    await waitFor(() => expect(screen.getByTestId('wear-again')).toBeTruthy());
    expect(screen.queryByTestId('worn-sheet')).toBeNull();
  });

  it.each([
    [404, 'NOT_FOUND', 'Bulunamadı.', true],
    [422, 'ITEM_NOT_READY', 'Parçalardan biri hazır değil.', true],
    [422, 'INVALID_OUTFIT', 'Bu parçalar bir kombin oluşturmuyor.', true],
    [400, 'INVALID_TIME_ZONE', 'Telefonunun saat dilimi tanınmadı.', false],
    [400, 'VALIDATION_ERROR', 'Gönderilen bilgiler geçersiz.', false],
  ])(
    '%i %s: API metni, "Tekrar dene" yok, gerekirse öneriler yenilenir',
    async (status, code, message, refresh) => {
      const server = startOutfitServer();
      await openSuggestions(server, () => apiError(status, code, message));
      const before = requestsTo(server, '/suggestions').length;
      await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
      await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
      expect(screen.queryByTestId('wear-retry')).toBeNull();
      expect(screen.queryByTestId('worn-sheet')).toBeNull();
      if (refresh) {
        await waitFor(() =>
          expect(requestsTo(server, '/suggestions').length).toBeGreaterThan(before),
        );
      } else {
        expect(requestsTo(server, '/suggestions')).toHaveLength(before);
      }
    },
  );

  it('500: metin + "Tekrar dene"', async () => {
    const server = startOutfitServer();
    await openSuggestions(server, () => apiError(500, 'INTERNAL_ERROR', 'Bir şeyler ters gitti.'));
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('wear-error')).toBeTruthy());
    expect(screen.getByTestId('wear-retry')).toBeTruthy();
  });

  it('çift dokunuş aynı anda (durum güncellenmeden): yalnız ref koruması ile tek istek', async () => {
    const server = startOutfitServer();
    let release: () => void = () => undefined;
    await openSuggestions(
      server,
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(jsonResponse(201, { wearLog: wearLog(1) }));
        }) as never,
    );
    // Düğmenin `busy`/`disabled` hâli devreye girmeden işleyici aynı act içinde iki kez çağrılır.
    const press = onPressOf(screen.getByTestId(`wear-${outfitKey(1)}`));
    await act(async () => {
      press();
      press();
    });
    expect(requestsTo(server, '/wear-logs', 'POST')).toHaveLength(1);
    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId('worn-sheet')).toBeTruthy());
  });

  it('iki karta hızlı dokunuş, iki 201: P-10 sırayla açılır; ikincisi ilk kapanınca temiz durumla', async () => {
    const server = startOutfitServer();
    const pending: (() => void)[] = [];
    let n = 0;
    await openSuggestions(server, () => {
      const id = ++n;
      return new Promise<Response>((resolve) => {
        pending.push(() => resolve(jsonResponse(201, { wearLog: wearLog(id) })));
      }) as never;
    });
    const wearHandle = server.handle;
    server.handle = (request, path) =>
      path === '/wardrobe/items/bulk-update'
        ? jsonResponse(200, {
            updated: (bodyOf(request) as { itemIds: string[] }).itemIds.length,
            items: [],
          })
        : wearHandle(request, path);
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(2)}`));
    expect(pending).toHaveLength(2);
    await act(async () => {
      pending[0]?.();
      pending[1]?.();
    });
    await waitFor(() => expect(screen.getByTestId('worn-dirty')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('worn-dirty'));
    await waitFor(() => expect(screen.getByText('3 parça kirli yapıldı.')).toBeTruthy());
    expect(screen.queryByTestId('worn-dirty')).toBeNull();
    // İlk sayfa kapanınca ikinci kaydın sayfası: düğme geri gelir, bildirim kalkar.
    await fireEvent.press(screen.getByTestId('worn-not-now'));
    await waitFor(() => expect(screen.getByTestId('worn-dirty')).toBeTruthy());
    expect(screen.queryByText('3 parça kirli yapıldı.')).toBeNull();
    await fireEvent.press(screen.getByTestId('worn-dirty'));
    await waitFor(() => expect(screen.getByText('2 parça kirli yapıldı.')).toBeTruthy());
    expect(bodyOf(requestsTo(server, '/wardrobe/items/bulk-update', 'POST')[1])).toMatchObject({
      itemIds: [itemId(4), itemId(2)],
    });
    await fireEvent.press(screen.getByTestId('worn-not-now'));
    await waitFor(() => expect(screen.queryByTestId('worn-sheet')).toBeNull());
  });

  it('köprü bağlıyken iki 201: "Paylaş" sırayla iki kaydı köprüye verir', async () => {
    const server = startOutfitServer();
    let n = 0;
    await openSuggestions(server, () => jsonResponse(201, { wearLog: wearLog(++n) }));
    const bridge = await bridgeMock(false);
    const press1 = onPressOf(screen.getByTestId(`wear-${outfitKey(1)}`));
    const press2 = onPressOf(screen.getByTestId(`wear-${outfitKey(2)}`));
    await act(async () => {
      press1();
      press2();
    });
    await waitFor(() => expect(screen.getByTestId('worn-share')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('worn-share'));
    expect(bridge.start).toHaveBeenLastCalledWith(expect.objectContaining({ id: wearLogId(1) }));
    await waitFor(() => expect(screen.getByTestId('worn-share')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('worn-share'));
    expect(bridge.start).toHaveBeenLastCalledWith(expect.objectContaining({ id: wearLogId(2) }));
    await waitFor(() => expect(screen.queryByTestId('worn-sheet')).toBeNull());
  });

  it('429: metin + "Tekrar dene" Retry-After dolana kadar pasif, sonra yinelenir', async () => {
    const server = startOutfitServer();
    let limited = true;
    await openSuggestions(server, () =>
      limited
        ? jsonResponse(
            429,
            { error: { code: 'RATE_LIMITED', message: 'Çok fazla istek. Biraz bekle.' } },
            { 'Retry-After': '1' },
          )
        : jsonResponse(201, { wearLog: wearLog(1) }),
    );
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByText('Çok fazla istek. Biraz bekle.')).toBeTruthy());
    expect(screen.getByTestId('wear-retry')).toBeDisabled();
    limited = false;
    await waitFor(() => expect(screen.getByTestId('wear-retry')).toBeEnabled(), {
      timeout: 3000,
    });
    await fireEvent.press(screen.getByTestId('wear-retry'));
    await waitFor(() => expect(screen.getByTestId('worn-sheet')).toBeTruthy());
  });

  it('kirli yap 404: details.itemIds eksikleri çıkarılır, kalanlarla yeniden denenir', async () => {
    const server = startOutfitServer();
    await openSuggestions(server, () => jsonResponse(201, { wearLog: wearLog(1) }));
    const wearHandle = server.handle;
    server.handle = (request, path) => {
      if (path !== '/wardrobe/items/bulk-update') return wearHandle(request, path);
      const ids = (bodyOf(request) as { itemIds: string[] }).itemIds;
      return ids.includes(itemId(3))
        ? jsonResponse(404, {
            error: { code: 'NOT_FOUND', message: 'Bulunamadı.', details: { itemIds: [itemId(3)] } },
          })
        : jsonResponse(200, { updated: ids.length, items: [] });
    };
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('worn-dirty')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('worn-dirty'));
    await waitFor(() => expect(screen.getByText('2 parça kirli yapıldı.')).toBeTruthy());
    const calls = requestsTo(server, '/wardrobe/items/bulk-update', 'POST');
    expect(calls).toHaveLength(2);
    expect(bodyOf(calls[1])).toMatchObject({ itemIds: [itemId(1), itemId(2)] });
    expect(screen.queryByTestId('worn-dirty-error')).toBeNull();
  });

  it('kirli yap 404 ve hiç parça kalmadı: API metni, düğme kalkar', async () => {
    const server = startOutfitServer();
    await openSuggestions(server, () => jsonResponse(201, { wearLog: wearLog(1) }));
    const wearHandle = server.handle;
    server.handle = (request, path) =>
      path === '/wardrobe/items/bulk-update'
        ? jsonResponse(404, {
            error: {
              code: 'NOT_FOUND',
              message: 'Bulunamadı.',
              details: { itemIds: (bodyOf(request) as { itemIds: string[] }).itemIds },
            },
          })
        : wearHandle(request, path);
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('worn-dirty')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('worn-dirty'));
    await waitFor(() => expect(screen.getByTestId('worn-dirty-error')).toBeTruthy());
    expect(screen.getByText('Bulunamadı.')).toBeTruthy();
    expect(screen.queryByTestId('worn-dirty')).toBeNull();
    expect(requestsTo(server, '/wardrobe/items/bulk-update', 'POST')).toHaveLength(1);
  });

  it('sunucu wornToday: true → kartta "Bugün giydin" baştan görünür', async () => {
    const server = startOutfitServer();
    server.handle = (request, path) =>
      path === '/suggestions'
        ? jsonResponse(
            200,
            suggestionsBody({
              outfits: [
                outfit(1, [1, 2, 3], { wornToday: true }),
                outfit(2, [4, 2]),
                outfit(3, [1, 5]),
              ],
            }),
          )
        : null;
    await openSuggestions(server, () => null);
    expect(screen.getByTestId(`worn-badge-${outfitKey(1)}`)).toBeTruthy();
    expect(screen.queryByTestId(`worn-badge-${outfitKey(3)}`)).toBeNull();
  });
});

// ---------- P-31 ----------

function wornServer(pages: Record<string, unknown>[]) {
  const server = startOutfitServer();
  server.handle = (request, path) => {
    if (path.startsWith('/wear-logs?')) {
      const cursor = /cursor=([^&]+)/.exec(path)?.[1];
      const index = cursor ? Number(decodeURIComponent(cursor)) : 0;
      return jsonResponse(200, pages[index] ?? { items: [], nextCursor: null });
    }
    return null;
  };
  return server;
}

/** Profil açılır ve Giydiklerim bölümüne geçilir (Paylaşımlarım açık gelir, M5a). */
async function openWorn() {
  await waitFor(() => expect(screen.getByTestId('profile-tab-worn')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('profile-tab-worn'));
}

async function openProfile() {
  seedSession();
  await renderApp('/profil');
  await openWorn();
}

describe('Giydiklerim (12.2, P-30/P-31)', () => {
  it('gün başlıkları, hava + aktivite rozeti, "Bugün giydin" yalnız bugün, paylaşım hâlleri', async () => {
    const today = localDateOf();
    const yesterday = previousDay(today);
    const older = previousDay(yesterday);
    const server = wornServer([
      {
        items: [
          wearLog(1, { share: { id: 's1', status: 'FAILED' } }),
          wearLog(2, {
            activity: 'MEETUP',
            conditions: { type: 'MANUAL', season: 'WINTER' },
            share: { id: 's2', status: 'PROCESSING' },
          }),
          wearLog(3, { localDate: yesterday, share: { id: 's3', status: 'READY' } }),
          wearLog(4, {
            localDate: older,
            activity: 'CASUAL',
            conditions: { type: 'WEATHER', tempMaxC: -0.3, precipitation: false },
            items: [],
          }),
        ],
        nextCursor: null,
      },
    ]);
    await openProfile();
    await waitFor(() => expect(screen.getByTestId(`wear-log-${wearLogId(1)}`)).toBeTruthy());
    expect(requestsTo(server, '/wear-logs')[0]?.url).toContain('limit=20');
    expect(screen.getByText(dayHeader(today, today))).toBeTruthy();
    expect(screen.getByText(dayHeader(yesterday, today))).toBeTruthy();
    expect(screen.getByText(dayHeader(older, today))).toBeTruthy();
    expect(dayHeader(today, today)).toMatch(/^BUGÜN · /);
    expect(dayHeader(yesterday, today)).toMatch(/^DÜN · /);

    const first = within(screen.getByTestId(`wear-log-${wearLogId(1)}`));
    expect(first.getByText('11 °C, İş/Okul')).toBeTruthy();
    expect(first.getByText('Bugün giydin')).toBeTruthy();
    // M4b'de yerel fotoğraf yok: FAILED → kapalı metin, düğme yok.
    expect(first.getByText('Bu kombin artık paylaşılamaz.')).toBeTruthy();
    expect(first.queryByRole('button', { name: 'Tekrar dene' })).toBeNull();

    const second = within(screen.getByTestId(`wear-log-${wearLogId(2)}`));
    expect(second.getByText('Kış, Buluşma')).toBeTruthy();
    expect(second.getByText('Paylaşılıyor…')).toBeTruthy();

    const third = within(screen.getByTestId(`wear-log-${wearLogId(3)}`));
    expect(third.queryByText('Bugün giydin')).toBeNull();
    expect(third.queryByText('Bu kombin artık paylaşılamaz.')).toBeNull();
    expect(third.queryByText('Paylaşılıyor…')).toBeNull();

    expect(
      within(screen.getByTestId(`wear-log-${wearLogId(4)}`)).getByText('0 °C, Günlük'),
    ).toBeTruthy();
    // Profil başı ve bölüm seçici.
    expect(screen.getByTestId('profile-name')).toHaveTextContent('Ayşe K.');
    expect(screen.getByText('@Ayse_K')).toBeTruthy();
    expect(screen.getByTestId('profile-friends')).toHaveTextContent('0 arkadaş');
    expect(screen.getByTestId('profile-tab-worn')).toBeSelected();
    expect(screen.getByTestId('profile-tab-shares')).not.toBeSelected();
  });

  it('yerel fotoğraf varken (M5 köprüsü) FAILED: "Paylaşılamadı, tekrar dene" + Tekrar dene', async () => {
    wornServer([
      { items: [wearLog(1, { share: { id: 's1', status: 'FAILED' } })], nextCursor: null },
    ]);
    await openProfile();
    const bridge = await bridgeMock(true);
    await waitFor(() => expect(screen.getByText('Paylaşılamadı, tekrar dene')).toBeTruthy());
    // Ekran okuyucu hangi kaydın yineleneceğini duyar: tarih + koşul.
    await fireEvent.press(
      screen.getByRole('button', {
        name: `Tekrar dene, ${formatLocalDate(localDateOf())}, 11 °C, İş/Okul`,
      }),
    );
    expect(bridge.retry).toHaveBeenCalledWith(wearLogId(1));
  });

  it('K-1 (PAYLASIM-01 rev. 16.25, karar 58): share null + yerel satır BANNED_CONTENT ile kapalı → "Bu kombin artık paylaşılamaz.", Tekrar dene yok, dokununca seçici açılmaz', async () => {
    const server = wornServer([{ items: [wearLog(1)], nextCursor: null }]);
    await seedClosedShare(wearLog(1));
    await openProfile();
    await waitFor(() =>
      expect(screen.getByTestId(`wear-log-share-${wearLogId(1)}-closed`)).toBeTruthy(),
    );
    const card = within(screen.getByTestId(`wear-log-${wearLogId(1)}`));
    expect(card.getByText('Bu kombin artık paylaşılamaz.')).toBeTruthy();
    expect(card.queryByRole('button', { name: /Tekrar dene/ })).toBeNull();
    expect(card.queryByText('Paylaşılamadı, tekrar dene')).toBeNull();
    await fireEvent.press(screen.getByTestId(`wear-log-${wearLogId(1)}`));
    await fireEvent.press(screen.getByTestId(`wear-log-share-${wearLogId(1)}-closed`));
    await settle();
    await waitFor(() =>
      expect(screen.getByTestId(`wear-log-share-${wearLogId(1)}-closed`)).toBeTruthy(),
    );
    expect(screen.queryByTestId('compose-photo-empty')).toBeNull();
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    expect(requestsTo(server, '/shares', 'POST')).toHaveLength(0);
  });

  it('sonraki sayfa hatası: alt bilgide kısa hata + "Tekrar dene" ile sayfa yüklenir', async () => {
    const server = startOutfitServer();
    let fail = true;
    server.handle = (request, path) => {
      if (!path.startsWith('/wear-logs?')) return null;
      if (!path.includes('cursor=1')) {
        return jsonResponse(200, { items: [wearLog(1)], nextCursor: '1' });
      }
      return fail
        ? apiError(400, 'VALIDATION_ERROR', 'Gönderilen bilgiler geçersiz.')
        : jsonResponse(200, {
            items: [wearLog(2, { localDate: '2026-01-05' })],
            nextCursor: null,
          });
    };
    await openProfile();
    await waitFor(() => expect(screen.getByTestId(`wear-log-${wearLogId(1)}`)).toBeTruthy());
    await fireEvent(screen.getByTestId('worn-list'), 'onEndReached');
    await waitFor(() => expect(screen.getByTestId('worn-next-error')).toBeTruthy());
    expect(
      within(screen.getByTestId('worn-next-error')).getByText(
        'Bir şeyler ters gitti, tekrar dene.',
      ),
    ).toBeTruthy();
    // İlk sayfa yerinde kalır; liste sonu hata varken kendiliğinden yeniden istemez.
    expect(screen.getByTestId(`wear-log-${wearLogId(1)}`)).toBeTruthy();
    const before = requestsTo(server, '/wear-logs').length;
    await fireEvent(screen.getByTestId('worn-list'), 'onEndReached');
    expect(requestsTo(server, '/wear-logs')).toHaveLength(before);
    fail = false;
    await fireEvent.press(screen.getByTestId('worn-next-retry'));
    await waitFor(() => expect(screen.getByTestId(`wear-log-${wearLogId(2)}`)).toBeTruthy());
    expect(screen.queryByTestId('worn-next-error')).toBeNull();
  });

  it('çıkışta Giydiklerim ve Beğendiğim kombinler önbelleği silinir', async () => {
    wornServer([{ items: [wearLog(1)], nextCursor: null }]);
    await openProfile();
    await waitFor(() => expect(screen.getByTestId(`wear-log-${wearLogId(1)}`)).toBeTruthy());
    appQueryClient.setQueryData(WEAR_KEYS.liked, {
      pages: [{ items: [likedRow(1)], nextCursor: null }],
      pageParams: [null],
    });
    expect(appQueryClient.getQueryData(WEAR_KEYS.wearLogs)).toBeDefined();
    await act(async () => {
      await signOutLocally(appQueryClient);
    });
    expect(appQueryClient.getQueryData(WEAR_KEYS.wearLogs)).toBeUndefined();
    expect(appQueryClient.getQueryData(WEAR_KEYS.liked)).toBeUndefined();
  });

  it('boş: "Henüz kayıt yok" + açıklama', async () => {
    wornServer([{ items: [], nextCursor: null }]);
    await openProfile();
    await waitFor(() => expect(screen.getByTestId('worn-empty')).toBeTruthy());
    expect(screen.getByText('Henüz kayıt yok')).toBeTruthy();
    expect(
      screen.getByText('Bir öneriyi giydiğinde "Bunu giydim" de, burada görünür.'),
    ).toBeTruthy();
  });

  it('yükleniyor iskeleti, sonra liste', async () => {
    const server = startOutfitServer();
    let release: () => void = () => undefined;
    server.handle = (request, path) =>
      path.startsWith('/wear-logs?')
        ? (new Promise<Response>((resolve) => {
            release = () => resolve(jsonResponse(200, { items: [wearLog(1)], nextCursor: null }));
          }) as never)
        : null;
    await openProfile();
    await waitFor(() => expect(screen.getByTestId('worn-loading')).toBeTruthy());
    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId(`wear-log-${wearLogId(1)}`)).toBeTruthy());
  });

  it('hata: "Bir şeyler ters gitti, tekrar dene." + "Tekrar dene"', async () => {
    const server = startOutfitServer();
    let fail = true;
    server.handle = (request, path) =>
      path.startsWith('/wear-logs?')
        ? fail
          ? apiError(400, 'INVALID_CURSOR', 'Liste yenilenmeli.')
          : jsonResponse(200, { items: [wearLog(1)], nextCursor: null })
        : null;
    await openProfile();
    await waitFor(() => expect(screen.getByTestId('worn-error')).toBeTruthy());
    expect(screen.getByText('Bir şeyler ters gitti, tekrar dene.')).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByTestId('worn-retry'));
    await waitFor(() => expect(screen.getByTestId(`wear-log-${wearLogId(1)}`)).toBeTruthy());
  });

  it('sonsuz kaydırma: liste sonunda nextCursor ile ikinci sayfa', async () => {
    const server = wornServer([
      { items: [wearLog(1)], nextCursor: '1' },
      { items: [wearLog(2, { localDate: '2026-01-05' })], nextCursor: null },
    ]);
    await openProfile();
    await waitFor(() => expect(screen.getByTestId(`wear-log-${wearLogId(1)}`)).toBeTruthy());
    await fireEvent(screen.getByTestId('worn-list'), 'onEndReached');
    await waitFor(() => expect(screen.getByTestId(`wear-log-${wearLogId(2)}`)).toBeTruthy());
    expect(requestsTo(server, '/wear-logs')[1]?.url).toContain('cursor=1');
    expect(screen.getByText('5 OCAK PAZARTESİ')).toBeTruthy();
  });

  it('bağlantı yok: son kaydedilen hâl + şerit', async () => {
    seedSession();
    startOutfitServer();
    appQueryClient.setQueryData(WEAR_KEYS.wearLogs, {
      pages: [{ items: [wearLog(9)], nextCursor: null }],
      pageParams: [null],
    });
    goOffline();
    await renderApp('/profil');
    await openWorn();
    await waitFor(() => expect(screen.getByTestId('offline-banner')).toBeTruthy());
    expect(screen.getByTestId(`wear-log-${wearLogId(9)}`)).toBeTruthy();
  });

  it('bağlantı yok ve kayıtlı hâl yok: "Bağlantı yok." + "Tekrar dene"', async () => {
    seedSession();
    startOutfitServer();
    goOffline();
    await renderApp('/profil');
    await openWorn();
    await waitFor(() => expect(screen.getByTestId('worn-error')).toBeTruthy());
    expect(within(screen.getByTestId('worn-error')).getByText('Bağlantı yok.')).toBeTruthy();
  });

  it('"Bunu giydim" sonrası Giydiklerim yenilenir', async () => {
    const server = startOutfitServer();
    appQueryClient.setQueryData(WEAR_KEYS.wearLogs, {
      pages: [{ items: [], nextCursor: null }],
      pageParams: [null],
    });
    await openSuggestions(server, () => jsonResponse(201, { wearLog: wearLog(1) }));
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('worn-sheet')).toBeTruthy());
    expect(appQueryClient.getQueryState(WEAR_KEYS.wearLogs)?.isInvalidated).toBe(true);
  });
});

// ---------- G-09 ----------

function likedRow(n: number, overrides: Record<string, unknown> = {}) {
  const year = new Date().getFullYear();
  return {
    outfitKey: outfitKey(n),
    items: [1, 2].map((id, index) => ({
      itemId: itemId(id),
      slot: (['TOP', 'BOTTOM'] as const)[index],
      photo: media(id),
      cleanupStatus: 'FAILED',
      activeView: 'ORIGINAL',
      cutout: null,
    })),
    likedAt: `${year}-12-0${n}T10:00:00.000Z`,
    ...overrides,
  };
}

function likedServer(pages: Record<string, unknown>[]) {
  const server = startOutfitServer();
  server.handle = (request, path) => {
    if (path.startsWith('/outfit-feedback/liked')) {
      const cursor = /cursor=([^&]+)/.exec(path)?.[1];
      return jsonResponse(
        200,
        pages[cursor ? Number(cursor) : 0] ?? { items: [], nextCursor: null },
      );
    }
    return null;
  };
  return server;
}

describe('Beğendiğim kombinler (11.3/11.4, G-09)', () => {
  it('Gardırop ⋯ menüsünden açılır; "Beğendin · 9 Aralık", yuva adları; küçük resim → K-06', async () => {
    const server = likedServer([{ items: [likedRow(9), likedRow(6)], nextCursor: null }]);
    seedSession();
    await renderApp('/gardirop');
    await waitFor(() => expect(screen.getByTestId('wardrobe-more')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('wardrobe-more'));
    await waitFor(() => expect(screen.getByTestId('menu-liked')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('menu-liked'));
    await waitFor(() =>
      expect(screen.getByRole('header', { name: 'Beğendiğim kombinler' })).toBeTruthy(),
    );
    await waitFor(() => expect(screen.getByTestId(`liked-${outfitKey(9)}`)).toBeTruthy());
    expect(requestsTo(server, '/outfit-feedback/liked')[0]?.url).toContain('limit=20');
    const card = within(screen.getByTestId(`liked-${outfitKey(9)}`));
    expect(card.getByText('Beğendin · 9 Aralık')).toBeTruthy();
    expect(card.getByText('Üst')).toBeTruthy();
    expect(card.getByText('Alt')).toBeTruthy();
    await fireEvent.press(card.getByTestId(`thumb-${itemId(1)}`));
    await waitFor(() => expect(screen.getByTestId('outfit-item-photo')).toBeTruthy());
  });

  it('listeden silme: onay → DELETE /outfit-feedback/{outfitKey} → kart kalkar', async () => {
    const server = likedServer([{ items: [likedRow(1), likedRow(2)], nextCursor: null }]);
    const liked = server.handle;
    server.handle = (request, path) =>
      request.method === 'DELETE' && path.startsWith('/outfit-feedback/')
        ? new Response(null, { status: 204 })
        : liked(request, path);
    seedSession();
    await renderApp('/begendiklerim');
    await waitFor(() => expect(screen.getByTestId(`liked-${outfitKey(1)}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`liked-remove-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByText('Listeden silinsin mi?')).toBeTruthy());
    expect(
      screen.getByText('Kombin bu listeden çıkar. Parçaların gardırobunda kalır.'),
    ).toBeTruthy();
    expect(requestsTo(server, `/outfit-feedback/${outfitKey(1)}`, 'DELETE')).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('liked-remove-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId(`liked-${outfitKey(1)}`)).toBeNull());
    expect(requestsTo(server, `/outfit-feedback/${outfitKey(1)}`, 'DELETE')).toHaveLength(1);
    expect(screen.getByTestId(`liked-${outfitKey(2)}`)).toBeTruthy();
  });

  it('silme "Vazgeç": istek gitmez, kart durur', async () => {
    const server = likedServer([{ items: [likedRow(1)], nextCursor: null }]);
    seedSession();
    await renderApp('/begendiklerim');
    await waitFor(() => expect(screen.getByTestId(`liked-${outfitKey(1)}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`liked-remove-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByText('Vazgeç')).toBeTruthy());
    await fireEvent.press(screen.getByText('Vazgeç'));
    await waitFor(() => expect(screen.queryByText('Listeden silinsin mi?')).toBeNull());
    expect(requestsTo(server, `/outfit-feedback/${outfitKey(1)}`, 'DELETE')).toHaveLength(0);
    expect(screen.getByTestId(`liked-${outfitKey(1)}`)).toBeTruthy();
  });

  it('silme bağlantı yok: pencere açık kalır, "Bağlantı yok." + "Tekrar dene"', async () => {
    const server = likedServer([{ items: [likedRow(1)], nextCursor: null }]);
    const liked = server.handle;
    let fail = true;
    server.handle = (request, path) => {
      if (request.method === 'DELETE') {
        return fail ? (networkFailure() as never) : new Response(null, { status: 204 });
      }
      return liked(request, path);
    };
    seedSession();
    await renderApp('/begendiklerim');
    await waitFor(() => expect(screen.getByTestId(`liked-${outfitKey(1)}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`liked-remove-${outfitKey(1)}`));
    await fireEvent.press(screen.getByTestId('liked-remove-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('liked-remove-dialog-error')).toBeTruthy());
    expect(screen.getByText('Listeden silinsin mi?')).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByRole('button', { name: 'Tekrar dene' }));
    await waitFor(() => expect(screen.queryByTestId(`liked-${outfitKey(1)}`)).toBeNull());
  });

  it('boş: "Henüz beğendiğin kombin yok"', async () => {
    likedServer([{ items: [], nextCursor: null }]);
    seedSession();
    await renderApp('/begendiklerim');
    await waitFor(() => expect(screen.getByTestId('liked-empty')).toBeTruthy());
    expect(screen.getByText('Henüz beğendiğin kombin yok')).toBeTruthy();
    expect(
      screen.getByText('Kombin önerilerinde "Beğendim"e dokunduğun kombinler burada görünür.'),
    ).toBeTruthy();
  });

  it('hata + "Tekrar dene"; sonsuz kaydırma ikinci sayfayı imleçle ister', async () => {
    const server = startOutfitServer();
    let fail = true;
    server.handle = (request, path) => {
      if (!path.startsWith('/outfit-feedback/liked')) return null;
      if (fail) return apiError(400, 'INVALID_CURSOR', 'Liste yenilenmeli.');
      return jsonResponse(
        200,
        path.includes('cursor=1')
          ? { items: [likedRow(2)], nextCursor: null }
          : { items: [likedRow(1)], nextCursor: '1' },
      );
    };
    seedSession();
    await renderApp('/begendiklerim');
    await waitFor(() => expect(screen.getByTestId('liked-error')).toBeTruthy());
    fail = false;
    await fireEvent.press(screen.getByTestId('liked-retry'));
    await waitFor(() => expect(screen.getByTestId(`liked-${outfitKey(1)}`)).toBeTruthy());
    await fireEvent(screen.getByTestId('liked-list'), 'onEndReached');
    await waitFor(() => expect(screen.getByTestId(`liked-${outfitKey(2)}`)).toBeTruthy());
  });

  it('sil düğmesinin erişilebilirlik adı tarihi içerir', async () => {
    likedServer([{ items: [likedRow(9)], nextCursor: null }]);
    seedSession();
    await renderApp('/begendiklerim');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Listeden sil, Beğendin 9 Aralık' })).toBeTruthy(),
    );
  });

  it('sonraki sayfa bağlantı hatası: alt bilgide "Bağlantı yok." + "Tekrar dene"', async () => {
    const server = startOutfitServer();
    let fail = true;
    server.handle = (request, path) => {
      if (!path.startsWith('/outfit-feedback/liked')) return null;
      if (!path.includes('cursor=1')) {
        return jsonResponse(200, { items: [likedRow(1)], nextCursor: '1' });
      }
      return fail
        ? (networkFailure() as never)
        : jsonResponse(200, { items: [likedRow(2)], nextCursor: null });
    };
    // Sorgunun kendi bağlantı yinelemeleri (artan bekleme) testte kapatılır; hata hemen görünür.
    appQueryClient.setQueryDefaults(WEAR_KEYS.liked, { retry: false });
    seedSession();
    await renderApp('/begendiklerim');
    await waitFor(() => expect(screen.getByTestId(`liked-${outfitKey(1)}`)).toBeTruthy());
    await fireEvent(screen.getByTestId('liked-list'), 'onEndReached');
    await waitFor(() => expect(screen.getByTestId('liked-next-error')).toBeTruthy());
    expect(within(screen.getByTestId('liked-next-error')).getByText('Bağlantı yok.')).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByTestId('liked-next-retry'));
    await waitFor(() => expect(screen.getByTestId(`liked-${outfitKey(2)}`)).toBeTruthy());
    expect(screen.queryByTestId('liked-next-error')).toBeNull();
  });

  it('K-04 "Beğendim" sonrası liste önbelleği yenilenmek üzere işaretlenir', async () => {
    const server = startOutfitServer();
    appQueryClient.setQueryData(WEAR_KEYS.liked, {
      pages: [{ items: [], nextCursor: null }],
      pageParams: [null],
    });
    await openSuggestions(server, () => null);
    await fireEvent.press(screen.getByTestId(`like-${outfitKey(1)}`));
    await waitFor(() =>
      expect(appQueryClient.getQueryState(WEAR_KEYS.liked)?.isInvalidated).toBe(true),
    );
  });
});

// ---------- Saf işlevler ----------

describe('yardımcılar', () => {
  it('dayHeader: BUGÜN / DÜN / tarih, Türkçe büyük harf', () => {
    expect(dayHeader('2026-12-12', '2026-12-12')).toBe('BUGÜN · 12 ARALIK CUMARTESİ');
    expect(dayHeader('2026-12-11', '2026-12-12')).toBe('DÜN · 11 ARALIK CUMA');
    expect(dayHeader('2026-12-10', '2026-12-12')).toBe('10 ARALIK PERŞEMBE');
    expect(dayHeader('2026-12-31', '2027-01-01')).toBe('DÜN · 31 ARALIK PERŞEMBE');
    expect(dayHeader('2026-03-02', '2026-12-12')).toBe('2 MART PAZARTESİ');
    expect(upperTr('Şubat ılık iğne')).toBe('ŞUBAT ILIK İĞNE');
  });

  it('conditionsLabel ve shortDate', () => {
    expect(
      conditionsLabel({ type: 'WEATHER', tempMaxC: 13.6, precipitation: false }, 'EVENT'),
    ).toBe('14 °C, Davet/Özel gün');
    expect(conditionsLabel({ type: 'MANUAL', season: 'SPRING_AUTUMN' }, 'HOME')).toBe(
      'İlkbahar/Sonbahar, Evde',
    );
    const now = new Date(2026, 11, 16);
    expect(shortDate(new Date(2026, 11, 9, 12).toISOString(), now)).toBe('9 Aralık');
    expect(shortDate(new Date(2025, 10, 28, 12).toISOString(), now)).toBe('28 Kasım 2025');
  });

  it('shareStateOf: 12.1 kuralı', () => {
    const now = Date.parse('2026-12-12T12:00:00.000Z');
    const fresh = '2026-12-12T08:00:00.000Z';
    const stale = '2026-12-11T11:00:00.000Z';
    const local = {
      start: jest.fn(),
      hasLocalPhoto: () => true,
      localState: () => 'failed' as const,
      retry: jest.fn(),
    };
    const none = {
      start: jest.fn(),
      hasLocalPhoto: () => false,
      localState: () => null,
      retry: jest.fn(),
    };
    const log = (share: unknown, createdAt = fresh) =>
      ({ id: 'w', share, createdAt }) as Parameters<typeof shareStateOf>[0];
    expect(shareStateOf(log(null), null, now)).toBe('none');
    expect(shareStateOf(log({ id: 's', status: 'READY' }), local, now)).toBe('none');
    expect(shareStateOf(log({ id: 's', status: 'PROCESSING' }), null, now)).toBe('processing');
    expect(shareStateOf(log({ id: 's', status: 'FAILED' }), null, now)).toBe('closed');
    expect(shareStateOf(log({ id: 's', status: 'FAILED' }), none, now)).toBe('closed');
    expect(shareStateOf(log({ id: 's', status: 'FAILED' }), local, now)).toBe('retry');
    expect(shareStateOf(log({ id: 's', status: 'FAILED' }, stale), local, now)).toBe('closed');
    // `share: null` ama kuyrukta bekleyen gönderim (yerel fotoğraf) var.
    expect(shareStateOf(log(null), local, now)).toBe('retry');
    expect(shareStateOf(log(null, stale), local, now)).toBe('closed');
    // Bilinmeyen durum (yeni sunucu sürümü, 1.1): paylaşım alanı gösterilmez.
    expect(shareStateOf(log({ id: 's', status: 'ARCHIVED' }), local, now)).toBe('none');
    // K-4: yerelde kapanmış satır olsa bile sunucu READY ise tek kart (sunucunun).
    const closedLocal = { ...local, localState: () => 'closed' as const };
    expect(shareStateOf(log({ id: 's', status: 'READY' }), closedLocal, now)).toBe('none');
  });
});
