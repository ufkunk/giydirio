// M5a: P-10 "Paylaş" → P-11 Paylaşım oluştur (12.3), kalıcı kuyruğun ekrandaki hâlleri (12.4), P-01
// Akış (13.1), beğeni (13.2-13.4, P-03), P-02 ayrıntı, P-04 ⋯ menüsü (12.5/12.6), P-05 ve P-30
// "Paylaşımlarım" ızgarası.
import * as ImagePicker from 'expo-image-picker';
import * as Network from 'expo-network';
import { render } from '@testing-library/react-native';
import { act, fireEvent, screen, waitFor, within } from 'expo-router/testing-library';
import { AppState } from 'react-native';
import { updateOutfitFlow } from '../src/outfit/flow';
import { localDateOf } from '../src/outfit/time';
import { appQueryClient } from '../src/query/queryClient';
import { ApiError } from '../src/api/errors';
import { SHARE_KEYS } from '../src/share/api';
import { setShareDraft } from '../src/share/draft';
import { SHARE_QUEUE_STORAGE_KEY, ShareEngine, type ShareEngineDeps } from '../src/share/engine';
import { shareQueue } from '../src/share/queue';
import { PendingShareCard } from '../src/share/ShareCard';
import { COMPOSE_TEXTS, FEED_TEXTS } from '../src/share/texts';
import type { ShareJob } from '../src/share/types';
import { USER_ID, renderApp, resetApp, seedSession } from './appHarness';
import { fileSet, jsonResponse, type RecordedRequest } from './helpers';
import {
  apiError,
  bodyOf,
  outfitKey,
  startOutfitServer,
  type OutfitServer,
} from './outfitFixtures';
import { itemId, media } from './wardrobeFixtures';

const mockState = { saved: 0 };

/** Çok parçalı gövdenin ham parçaları (jest'in FormData'sı dosya parçasını metne çevirir). */
const formRecords = new WeakMap<FormData, [string, unknown][]>();
const originalAppend = FormData.prototype.append;
const appendText = originalAppend as (this: FormData, name: string, value: string) => void;
beforeAll(() => {
  FormData.prototype.append = function append(this: FormData, name: string, value: unknown) {
    const parts = formRecords.get(this) ?? [];
    parts.push([name, value]);
    formRecords.set(this, parts);
    appendText.call(this, name, typeof value === 'string' ? value : JSON.stringify(value));
  } as typeof FormData.prototype.append;
});
afterAll(() => {
  FormData.prototype.append = originalAppend;
});

// jest'in AppState sahtesinde currentState bir işlev; kuyruk yalnız öndeyken yoklar (12.4).
const appStateDescriptor = Object.getOwnPropertyDescriptor(AppState, 'currentState');
beforeAll(() => {
  Object.defineProperty(AppState, 'currentState', {
    value: 'active',
    configurable: true,
    writable: true,
  });
});
afterAll(() => {
  if (appStateDescriptor) Object.defineProperty(AppState, 'currentState', appStateDescriptor);
});

function rawParts(form: FormData | undefined): [string, unknown][] {
  return form ? (formRecords.get(form) ?? []) : [];
}

jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: {
    manipulate: () => ({
      renderAsync: () =>
        Promise.resolve({
          width: 1600,
          height: 2000,
          saveAsync: () => {
            mockState.saved += 1;
            const out = `file:///cache/ImageManipulator/out-${mockState.saved}.jpg`;
            (jest.requireMock('expo-file-system') as { __files: Set<string> }).__files.add(out);
            return Promise.resolve({ uri: out });
          },
        }),
    }),
  },
}));

const FRIEND = '7a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d';
const networkFailure = () => Promise.reject(new TypeError('Network request failed'));

beforeEach(async () => {
  await resetApp();
});

const realSetImmediate = (
  jest.requireActual('timers') as { setImmediate: (done: () => void) => unknown }
).setImmediate;

afterEach(async () => {
  // renderRouter her testte sahte zamanlayıcıyı yeniden kurar; React'in bekleyen işi bitmeden test
  // biterse sonraki testin güncellemeleri işlenmez.
  await shareQueue.clear();
  appQueryClient.clear();
  await act(async () => {
    await jest.runOnlyPendingTimersAsync();
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  });
});

function shareId(n: number): string {
  return `5a5a5a5a-0000-4000-8000-${String(n).padStart(12, '0')}`;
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

function friendShare(n: number, overrides: Record<string, unknown> = {}) {
  return {
    id: shareId(n),
    author: { id: FRIEND, username: 'mehmet', displayName: 'Mehmet' },
    caption: 'Yağmurlu gün',
    activity: 'WORK_SCHOOL',
    conditions: { type: 'WEATHER', tempMaxC: 11, precipitation: true },
    status: 'READY',
    photo: media(50 + n),
    items: [{ copy: media(70 + n), category: 'TOP', position: 0 }],
    likeCount: 2,
    likedByMe: false,
    createdAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    own: null,
    ...overrides,
  };
}

function ownShare(n: number, overrides: Record<string, unknown> = {}) {
  return friendShare(n, {
    author: { id: USER_ID, username: 'Ayse_K', displayName: 'Ayşe K.' },
    likeCount: 0,
    own: { visibility: 'NORMAL', canEditCaption: true, wearLogId: null },
    ...overrides,
  });
}

function feedPage(
  items: unknown[],
  nextCursor: string | null = null,
  emptyReason: string | null = null,
) {
  return jsonResponse(200, { items, nextCursor, emptyReason });
}

type Route = (request: RecordedRequest, path: string) => Response | Promise<Response> | null;

/** Sahte sunucuya uç ekler (sorgu dizesi `path`'ten ayrılmış olarak `route`'a verilir). */
function addRoutes(server: OutfitServer, route: Route) {
  const previous = server.handle;
  server.handle = (request, path) =>
    (route(request, path.split('?')[0] ?? path) as Response | null) ?? previous(request, path);
}

function requestsTo(server: OutfitServer, path: string, method?: string) {
  return server.requests.filter(
    (request) =>
      request.url.split('/api/v1')[1]?.split('?')[0] === path &&
      (method === undefined || request.method === method),
  );
}

function goOffline() {
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
    isConnected: false,
    isInternetReachable: false,
  } as Network.NetworkState);
}

/** Galeri seçicisi tek fotoğraf döndürür (seçicinin önbellek kopyası dosya kümesinde). */
function galleryReturns(name = 'IMG_1.jpg', fileSize = 1024) {
  const uri = `file:///cache/ImagePicker/${name}`;
  fileSet().add(uri);
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [{ uri, fileName: name, fileSize, mimeType: 'image/jpeg', width: 3000, height: 4000 }],
  } as unknown as ImagePicker.ImagePickerResult);
  return uri;
}

function shareFiles(): string[] {
  return [...fileSet()].filter((file) => file.includes('/kombin-shares/'));
}

/** P-11'i doğrudan açar (P-10'dan geçiş ayrı testte). */
async function openCompose(server: OutfitServer, log = wearLog(1)) {
  void server;
  setShareDraft(log as never);
  seedSession();
  await renderApp('/paylas');
  await waitFor(() => expect(screen.getByTestId('compose-photo-empty')).toBeTruthy());
}

async function pickFromGallery() {
  await fireEvent.press(screen.getByTestId('compose-gallery'));
  await waitFor(() => expect(screen.getByTestId('compose-preview')).toBeTruthy());
}

describe('P-11 Paylaşım oluştur (12.3) ve kuyruk', () => {
  it('P-10 "Paylaş" → P-11; galeri → çok parçalı gövde (metinler dosyadan önce) + Idempotency-Key; Akış\'ta "Paylaşılıyor…" (yoklama shareEngine testinde)', async () => {
    const server = startOutfitServer();
    addRoutes(server, (request, path) => {
      if (path === '/wear-logs' && request.method === 'POST') {
        return jsonResponse(201, { wearLog: wearLog(1) });
      }
      if (path === '/shares' && request.method === 'POST') {
        return jsonResponse(202, { share: ownShare(1, { status: 'PROCESSING', photo: null }) });
      }
      if (path === `/shares/${shareId(1)}`) {
        return jsonResponse(200, { share: ownShare(1, { status: 'PROCESSING' }) });
      }
      if (path === '/feed') return feedPage([], null, 'NO_SHARES');
      return null;
    });
    updateOutfitFlow({
      request: {
        activity: 'WORK_SCHOOL',
        conditions: { type: 'WEATHER', tempMaxC: 14, precipitation: true },
        timeZone: 'Europe/Istanbul',
        localDate: '2026-12-12',
        ignoreDislikes: false,
        relaxRules: false,
      },
    });
    seedSession();
    await renderApp('/oneriler');
    await waitFor(() => expect(screen.getByText('Öneri 1 / 3')).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`wear-${outfitKey(1)}`));
    await waitFor(() => expect(screen.getByTestId('worn-share')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('worn-share'));
    await waitFor(() => expect(screen.getByTestId('compose-photo-empty')).toBeTruthy());
    expect(screen.getByText(COMPOSE_TEXTS.needPhoto)).toBeTruthy();
    expect(screen.getByTestId('compose-submit')).toBeDisabled();

    const picked = galleryReturns();
    await pickFromGallery();
    // Seçicinin EXIF/GPS'li önbellek kopyası hazırlanınca silinir; kopya paylaşım klasöründe.
    expect(fileSet().has(picked)).toBe(false);
    expect(shareFiles()).toHaveLength(1);

    await fireEvent.changeText(screen.getByTestId('compose-caption'), 'Bugün yağmur');
    expect(screen.getByTestId('compose-counter')).toHaveTextContent('12 / 2.200');
    await fireEvent(screen.getByTestId(`compose-part-${itemId(2)}`), 'valueChange', false);
    expect(screen.getByText(/· gizli$/)).toBeTruthy();

    await fireEvent.press(screen.getByTestId('compose-submit'));
    await waitFor(() =>
      expect(screen.getByTestId(`pending-share-${wearLogId(1)}-sharing`)).toBeTruthy(),
    );
    expect(screen.getByText(FEED_TEXTS.sharing)).toBeTruthy();

    const post = requestsTo(server, '/shares', 'POST');
    expect(post).toHaveLength(1);
    const parts = rawParts(post[0]?.form);
    expect(parts.map(([name]) => name)).toEqual(['wearLogId', 'caption', 'itemIds', 'photo']);
    expect(parts[0]?.[1]).toBe(wearLogId(1));
    expect(parts[1]?.[1]).toBe('Bugün yağmur');
    expect(JSON.parse(parts[2]?.[1] as string)).toEqual([itemId(1), itemId(3)]);
    const key = post[0]?.headers['Idempotency-Key'];
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(parts[3]?.[1]).toMatchObject({ name: `${key}.jpg`, type: 'image/jpeg' });
    expect(Object.keys(post[0]?.headers ?? {}).map((h) => h.toLowerCase())).not.toContain(
      'x-install-id',
    );
    expect(shareQueue.localState(wearLogId(1))).toBe('processing');
  });

  it('200 + READY (aynı anahtarla önceki gönderim işlenmiş): kart akışta, yerel kopya silinir', async () => {
    const server = startOutfitServer();
    let posted = false;
    addRoutes(server, (request, path) => {
      if (path === '/shares' && request.method === 'POST') {
        posted = true;
        return jsonResponse(200, { share: ownShare(1) });
      }
      if (path === '/feed')
        return posted ? feedPage([ownShare(1)]) : feedPage([], null, 'NO_SHARES');
      return null;
    });
    await openCompose(server);
    galleryReturns();
    await pickFromGallery();
    await fireEvent.press(screen.getByTestId('compose-submit'));
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}`)).toBeTruthy());
    expect(screen.queryByTestId(`pending-share-${wearLogId(1)}`)).toBeNull();
    expect(shareQueue.getSnapshot().jobs).toHaveLength(0);
    expect(shareFiles()).toHaveLength(0);
  });

  it('kamera izni reddedildi: çökmez, ayarlar görünümü + "Galeriden seç"; × ile geri', async () => {
    const server = startOutfitServer();
    await openCompose(server);
    jest.mocked(ImagePicker.requestCameraPermissionsAsync).mockResolvedValueOnce({
      status: 'denied',
      granted: false,
      canAskAgain: false,
    } as unknown as ImagePicker.CameraPermissionResponse);
    await fireEvent.press(screen.getByTestId('compose-camera'));
    await waitFor(() => expect(screen.getByTestId('compose-denied-camera')).toBeTruthy());
    expect(screen.getByText(COMPOSE_TEXTS.cameraDeniedTitle)).toBeTruthy();
    expect(screen.getByTestId('compose-open-settings')).toBeTruthy();
    expect(screen.getByTestId('compose-denied-gallery')).toBeTruthy();
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('compose-denied-close'));
    expect(screen.getByTestId('compose-photo-empty')).toBeTruthy();
  });

  it('25 MB üstü fotoğraf: fotoğraf alanında hata, seçim yok, seçici kopyası silinir', async () => {
    const server = startOutfitServer();
    await openCompose(server);
    const picked = galleryReturns('BUYUK.jpg', 26 * 1024 * 1024);
    await fireEvent.press(screen.getByTestId('compose-gallery'));
    await waitFor(() => expect(screen.getByTestId('compose-photo-error')).toBeTruthy());
    expect(screen.getByText(COMPOSE_TEXTS.tooBig)).toBeTruthy();
    expect(screen.queryByTestId('compose-preview')).toBeNull();
    expect(fileSet().has(picked)).toBe(false);
    expect(shareFiles()).toHaveLength(0);
  });

  it('"Tümünü gizle": bütün parçalar kapanır, "Yalnız fotoğraf paylaşılacak."; "Tümünü göster" geri açar', async () => {
    const server = startOutfitServer();
    await openCompose(server);
    await fireEvent.press(screen.getByTestId('compose-toggle-all'));
    expect(screen.getByTestId('compose-photo-only')).toBeTruthy();
    expect(screen.getByText(COMPOSE_TEXTS.showAll)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('compose-toggle-all'));
    expect(screen.queryByTestId('compose-photo-only')).toBeNull();
  });

  it('paylaşmadan çıkma onayı; "Paylaşmadan çık" ekranı kapatır ve seçilen kopyayı siler', async () => {
    const server = startOutfitServer();
    await openCompose(server);
    galleryReturns();
    await pickFromGallery();
    expect(shareFiles()).toHaveLength(1);
    await fireEvent.press(screen.getAllByRole('button', { name: 'Kapat' })[0]!);
    await waitFor(() => expect(screen.getByTestId('compose-exit')).toBeTruthy());
    expect(screen.getByText(COMPOSE_TEXTS.exitTitle)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('compose-exit-confirm'));
    await waitFor(() => expect(screen.queryByTestId('compose-preview')).toBeNull());
    expect(shareFiles()).toHaveLength(0);
  });

  it('BANNED_CONTENT: alanın altında API metni; fotoğraf ve açıklama korunur, kuyrukta satır yok', async () => {
    const server = startOutfitServer();
    addRoutes(server, (request, path) =>
      path === '/shares' && request.method === 'POST'
        ? apiError(422, 'BANNED_CONTENT', 'Bu metin topluluk kurallarına uygun değil.')
        : null,
    );
    await openCompose(server);
    galleryReturns();
    await pickFromGallery();
    await fireEvent.changeText(screen.getByTestId('compose-caption'), 'kötü söz');
    await fireEvent.press(screen.getByTestId('compose-submit'));
    await waitFor(() =>
      expect(screen.getByText('Bu metin topluluk kurallarına uygun değil.')).toBeTruthy(),
    );
    expect(screen.getByTestId('compose-preview')).toBeTruthy();
    expect(screen.getByTestId('compose-caption').props.value).toBe('kötü söz');
    expect(shareQueue.getSnapshot().jobs).toHaveLength(0);
    expect(shareFiles()).toHaveLength(1);
    expect(screen.getByTestId('compose-submit')).not.toBeDisabled();
  });

  it('K-1 (PAYLASIM-01 rev. 16.25, MODERASYON-04): bağlantı varken BANNED_CONTENT → açıklama düzeltilince yeniden gönderilir ve paylaşım yapılır', async () => {
    const server = startOutfitServer();
    addRoutes(server, (request, path) => {
      if (path === '/shares' && request.method === 'POST') {
        const caption = rawParts(request.form).find(([name]) => name === 'caption')?.[1];
        return caption === 'kötü söz'
          ? apiError(422, 'BANNED_CONTENT', 'Bu metin topluluk kurallarına uygun değil.')
          : jsonResponse(202, {
              share: ownShare(1, { status: 'PROCESSING', photo: null, caption: 'Bugün yağmur' }),
            });
      }
      if (path === `/shares/${shareId(1)}`) {
        return jsonResponse(200, { share: ownShare(1, { status: 'PROCESSING' }) });
      }
      if (path === '/feed') return feedPage([], null, 'NO_SHARES');
      return null;
    });
    await openCompose(server);
    galleryReturns();
    await pickFromGallery();
    await fireEvent.changeText(screen.getByTestId('compose-caption'), 'kötü söz');
    await fireEvent.press(screen.getByTestId('compose-submit'));
    await waitFor(() =>
      expect(screen.getByText('Bu metin topluluk kurallarına uygun değil.')).toBeTruthy(),
    );
    // Ret kuyruğa satır bırakmaz (kalıcı ret yolu yalnız sıradaki paylaşım için, karar 58).
    expect(shareQueue.getSnapshot().jobs).toHaveLength(0);
    expect(screen.queryByText('Bu kombin artık paylaşılamaz.')).toBeNull();

    await fireEvent.changeText(screen.getByTestId('compose-caption'), 'Bugün yağmur');
    await fireEvent.press(screen.getByTestId('compose-submit'));
    await waitFor(() =>
      expect(screen.getByTestId(`pending-share-${wearLogId(1)}-sharing`)).toBeTruthy(),
    );
    expect(screen.queryByText('Bu metin topluluk kurallarına uygun değil.')).toBeNull();

    const posts = requestsTo(server, '/shares', 'POST');
    expect(posts).toHaveLength(2);
    const captionOf = (request: RecordedRequest | undefined) =>
      rawParts(request?.form).find(([name]) => name === 'caption')?.[1];
    expect(captionOf(posts[0])).toBe('kötü söz');
    expect(captionOf(posts[1])).toBe('Bugün yağmur');
    // 422 kayıt oluşmadan döner (12.3 adım 4); aynı fotoğrafın anahtarı yeni gövdeyle geçerli.
    expect(posts[1]?.headers['Idempotency-Key']).toBe(posts[0]?.headers['Idempotency-Key']);
    expect(shareQueue.localState(wearLogId(1))).toBe('processing');
  });

  it('ALREADY_SHARED: düğmenin üstünde metin, "Paylaş" pasif', async () => {
    const server = startOutfitServer();
    addRoutes(server, (request, path) =>
      path === '/shares' && request.method === 'POST'
        ? apiError(409, 'ALREADY_SHARED', 'Bu kombini zaten paylaştın.')
        : null,
    );
    await openCompose(server);
    galleryReturns();
    await pickFromGallery();
    await fireEvent.press(screen.getByTestId('compose-submit'));
    await waitFor(() => expect(screen.getByTestId('compose-error')).toBeTruthy());
    expect(screen.getByText('Bu kombini zaten paylaştın.')).toBeTruthy();
    expect(screen.getByTestId('compose-submit')).toBeDisabled();
  });

  it('bağlantı yok: "Paylaşımın bağlantı gelince gönderilecek."; satır kuyrukta, kopya korunur', async () => {
    const server = startOutfitServer();
    goOffline();
    await openCompose(server);
    galleryReturns();
    await pickFromGallery();
    await fireEvent.press(screen.getByTestId('compose-submit'));
    await waitFor(() => expect(screen.getByTestId('compose-offline')).toBeTruthy());
    expect(screen.getByText(COMPOSE_TEXTS.offlineQueued)).toBeTruthy();
    expect(screen.getByTestId('compose-submit')).toBeDisabled();
    expect(requestsTo(server, '/shares', 'POST')).toHaveLength(0);
    expect(shareQueue.localState(wearLogId(1))).toBe('sending');
    expect(shareFiles()).toHaveLength(1);
    // 2 sn sonra Akış'a geçiş: aşağıdaki "bağlantısız notu 2 sn" testinde.
  });

  it('Akış: kuyrukta bekleyen paylaşım bağlantısızken "Bağlantı bekleniyor" + açıklama', async () => {
    const server = startOutfitServer();
    addRoutes(server, (_request, path) =>
      path === '/feed' ? feedPage([], null, 'NO_SHARES') : null,
    );
    goOffline();
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId('feed-error')).toBeTruthy());
    const fileUri = 'file:///doc/kombin-shares/eeeeeeee-0000-4000-8000-000000000001.jpg';
    fileSet().add(fileUri);
    const log = wearLog(1);
    await act(async () => {
      await shareQueue.submit({
        id: 'eeeeeeee-0000-4000-8000-000000000001',
        wearLogId: log.id,
        wearLogCreatedAt: log.createdAt,
        conditions: log.conditions as never,
        activity: 'WORK_SCHOOL',
        caption: '',
        itemIds: [],
        fileUri,
      });
    });
    await waitFor(() =>
      expect(screen.getByTestId(`pending-share-${wearLogId(1)}-waiting`)).toBeTruthy(),
    );
    expect(screen.getByText(FEED_TEXTS.waiting)).toBeTruthy();
    expect(screen.getByText(FEED_TEXTS.waitingHelp)).toBeTruthy();
  });

  it('FAILED: Akış\'ta "Paylaşılamadı, tekrar dene"; Tekrar dene aynı anahtarla yeniden gönderir', async () => {
    const server = startOutfitServer();
    let status = 'FAILED';
    addRoutes(server, (request, path) => {
      if (path === '/shares' && request.method === 'POST') {
        // 12.3 aynı anahtarla 200: önceki gönderim işlenememiş (FAILED), sonra yeniden işleniyor.
        return jsonResponse(200, { share: ownShare(1, { status, photo: null }) });
      }
      if (path === '/feed') return feedPage([], null, 'NO_SHARES');
      return null;
    });
    await openCompose(server);
    galleryReturns();
    await pickFromGallery();
    await fireEvent.press(screen.getByTestId('compose-submit'));
    await waitFor(() =>
      expect(screen.getByTestId(`pending-share-${wearLogId(1)}-failed`)).toBeTruthy(),
    );
    expect(screen.getByText(FEED_TEXTS.failed)).toBeTruthy();
    expect(shareFiles()).toHaveLength(1);
    status = 'PROCESSING';
    await fireEvent.press(screen.getByTestId(`pending-share-${wearLogId(1)}-retry`));
    await waitFor(() =>
      expect(screen.getByTestId(`pending-share-${wearLogId(1)}-sharing`)).toBeTruthy(),
    );
    const [first, second] = requestsTo(server, '/shares', 'POST');
    expect(second?.headers['Idempotency-Key']).toBe(first?.headers['Idempotency-Key']);
  });

  it('M5a açığı (sahte zamanlayıcı): bağlantısız notu 2 sn durur, sonra Akış\'a geçilir ve kart "Bağlantı bekleniyor"', async () => {
    const server = startOutfitServer();
    addRoutes(server, (_request, path) =>
      path === '/feed' ? feedPage([], null, 'NO_SHARES') : null,
    );
    goOffline();
    await openCompose(server);
    galleryReturns();
    await pickFromGallery();
    await fireEvent.press(screen.getByTestId('compose-submit'));
    await waitFor(() => expect(screen.getByTestId('compose-offline')).toBeTruthy());

    // 2 sn dolmadan P-11 açık kalır; × ve "Paylaş" pasif (çift gönderim yok).
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1_500);
    });
    expect(screen.getByTestId('compose-offline')).toBeTruthy();
    expect(screen.getByTestId('compose-submit')).toBeDisabled();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(600);
    });
    await waitFor(() =>
      expect(screen.getByTestId(`pending-share-${wearLogId(1)}-waiting`)).toBeTruthy(),
    );
    expect(screen.queryByTestId('compose-offline')).toBeNull();
    expect(screen.getByText(FEED_TEXTS.waiting)).toBeTruthy();
    expect(requestsTo(server, '/shares', 'POST')).toHaveLength(0);
    expect(shareFiles()).toHaveLength(1);
  });

  it('M5a açığı (sahte zamanlayıcı): akışta "Paylaşılıyor…" kartı 12.4 yoklaması READY dönünce gerçek karta döner', async () => {
    const server = startOutfitServer();
    let ready = false;
    addRoutes(server, (request, path) => {
      if (path === '/shares' && request.method === 'POST') {
        return jsonResponse(202, { share: ownShare(1, { status: 'PROCESSING', photo: null }) });
      }
      if (path === `/shares/${shareId(1)}`) {
        return jsonResponse(200, {
          share: ready ? ownShare(1) : ownShare(1, { status: 'PROCESSING', photo: null }),
        });
      }
      if (path === '/feed')
        return ready ? feedPage([ownShare(1)]) : feedPage([], null, 'NO_SHARES');
      return null;
    });
    await openCompose(server);
    galleryReturns();
    await pickFromGallery();
    await fireEvent.press(screen.getByTestId('compose-submit'));
    await waitFor(() =>
      expect(screen.getByTestId(`pending-share-${wearLogId(1)}-sharing`)).toBeTruthy(),
    );
    expect(shareFiles()).toHaveLength(1);

    // İlk yoklama (2 sn): hâlâ PROCESSING, kart sürer.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(2_000);
    });
    await waitFor(() => expect(requestsTo(server, `/shares/${shareId(1)}`)).toHaveLength(1));
    expect(screen.getByTestId(`pending-share-${wearLogId(1)}-sharing`)).toBeTruthy();
    expect(screen.queryByTestId(`share-${shareId(1)}`)).toBeNull();

    // Sunucu işledi: sonraki yoklama READY → satır biter, yerel kopya silinir, akış yenilenir.
    ready = true;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(2_000);
    });
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}`)).toBeTruthy());
    expect(screen.queryByTestId(`pending-share-${wearLogId(1)}`)).toBeNull();
    expect(screen.queryByTestId(`pending-share-${wearLogId(1)}-sharing`)).toBeNull();
    expect(requestsTo(server, `/shares/${shareId(1)}`).length).toBeGreaterThanOrEqual(2);
    expect(shareQueue.getSnapshot().jobs).toHaveLength(0);
    expect(shareFiles()).toHaveLength(0);
  });
});

describe('P-01 Akış (13.1)', () => {
  it('NO_FRIENDS: "Arkadaşlarını ekle…" + "Arkadaş bul"; zil (M5b) rozetsiz', async () => {
    const server = startOutfitServer();
    addRoutes(server, (_r, path) => (path === '/feed' ? feedPage([], null, 'NO_FRIENDS') : null));
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId('feed-empty-NO_FRIENDS')).toBeTruthy());
    expect(screen.getByText(FEED_TEXTS.noFriendsTitle)).toBeTruthy();
    expect(screen.getByTestId('feed-find-friends')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Akış' })).toBeTruthy();
    // /badges bu sahte sunucuda yok (404): zil görünür, rozet yok.
    expect(screen.getByLabelText('Bildirimler')).toBeTruthy();
    expect(screen.queryByTestId('feed-bell-badge')).toBeNull();
  });

  it('NO_SHARES: "Henüz paylaşım yok"', async () => {
    const server = startOutfitServer();
    addRoutes(server, (_r, path) => (path === '/feed' ? feedPage([], null, 'NO_SHARES') : null));
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId('feed-empty-NO_SHARES')).toBeTruthy());
    expect(screen.getByText(FEED_TEXTS.noSharesBody)).toBeTruthy();
  });

  it('hata kutusu + "Tekrar dene"', async () => {
    const server = startOutfitServer();
    let fail = true;
    addRoutes(server, (_r, path) =>
      path === '/feed'
        ? fail
          ? apiError(500, 'INTERNAL_ERROR', 'Bir şeyler ters gitti.')
          : feedPage([friendShare(1)])
        : null,
    );
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId('feed-error')).toBeTruthy(), { timeout: 8000 });
    fail = false;
    await fireEvent.press(screen.getByTestId('feed-retry'));
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}`)).toBeTruthy());
  });

  it('kart: ad, @kullanıcı · zaman, rozet, "N beğeni"; ⋯ hem başkasının hem kendi paylaşımımda', async () => {
    const server = startOutfitServer();
    addRoutes(server, (_r, path) =>
      path === '/feed' ? feedPage([friendShare(1), ownShare(2)]) : null,
    );
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}`)).toBeTruthy());
    const card = within(screen.getByTestId(`share-${shareId(1)}`));
    expect(card.getAllByText('Mehmet').length).toBeGreaterThan(0);
    expect(card.getByText('@mehmet · 2 sa önce')).toBeTruthy();
    expect(card.getByText('2 beğeni')).toBeTruthy();
    expect(card.getByText('11 °C, İş/Okul')).toBeTruthy();
    // M6b: başkasının paylaşımında ⋯ → Şikayet et / Engelle (P-04).
    expect(screen.getByTestId(`share-${shareId(1)}-menu`)).toBeTruthy();
    expect(screen.getByTestId(`share-${shareId(2)}-menu`)).toBeTruthy();
    // 0 beğenide "N beğeni" yok.
    expect(screen.queryByTestId(`share-${shareId(2)}-likes`)).toBeNull();
  });

  it('sonsuz kaydırma: nextCursor ile ikinci sayfa', async () => {
    const server = startOutfitServer();
    addRoutes(server, (request, path) => {
      if (path !== '/feed') return null;
      return request.url.includes('cursor=c2')
        ? feedPage([friendShare(2)])
        : feedPage([friendShare(1)], 'c2');
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}`)).toBeTruthy());
    await fireEvent(screen.getByTestId('feed-list'), 'endReached');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(2)}`)).toBeTruthy());
  });

  it('sonraki sayfa INVALID_CURSOR: akış baştan yüklenir, hata görünmez', async () => {
    const server = startOutfitServer();
    let expired = false;
    addRoutes(server, (request, path) => {
      if (path !== '/feed') return null;
      if (request.url.includes('cursor=c2')) {
        expired = true;
        return apiError(400, 'INVALID_CURSOR', 'Liste yenilenmeli.');
      }
      return expired ? feedPage([friendShare(3)]) : feedPage([friendShare(1)], 'c2');
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}`)).toBeTruthy());
    await fireEvent(screen.getByTestId('feed-list'), 'endReached');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(3)}`)).toBeTruthy());
    expect(screen.queryByTestId(`share-${shareId(1)}`)).toBeNull();
    expect(screen.queryByTestId('feed-next-error')).toBeNull();
    const nextPages = requestsTo(server, '/feed').map((r) => r.url.includes('cursor=c2'));
    expect(nextPages).toEqual([false, true, false]);
  });

  it('diskten gelen eski akış yenilenemediyse sona inince sayfa istenmez; altta hata + "Tekrar dene"', async () => {
    const server = startOutfitServer();
    let fail = true;
    addRoutes(server, (request, path) => {
      if (path !== '/feed') return null;
      if (fail) return apiError(400, 'VALIDATION_ERROR', 'Gönderilen bilgiler geçersiz.');
      return request.url.includes('cursor=c2')
        ? feedPage([friendShare(2)])
        : feedPage([friendShare(1)], 'c2');
    });
    seedSession();
    const updatedAt = Date.now() - 6 * 24 * 3_600_000;
    appQueryClient.setQueryData(
      SHARE_KEYS.feed,
      {
        pages: [{ items: [friendShare(1)], nextCursor: 'c2', emptyReason: null }],
        pageParams: [null],
      },
      { updatedAt },
    );
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}`)).toBeTruthy());
    await fireEvent(screen.getByTestId('feed-list'), 'endReached');
    await waitFor(() => expect(screen.getByTestId('feed-next-error')).toBeTruthy());
    expect(requestsTo(server, '/feed').some((r) => r.url.includes('cursor=c2'))).toBe(false);
    expect(appQueryClient.getQueryState(SHARE_KEYS.feed)?.dataUpdatedAt).toBe(updatedAt);
    fail = false;
    await fireEvent.press(screen.getByTestId('feed-next-retry'));
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(2)}`)).toBeTruthy());
  });
});

describe('Beğeni (13.2-13.4) ve P-03', () => {
  it('kalp: iyimser (hemen "3 beğeni"), yanıt gelince sunucu sayısı', async () => {
    const server = startOutfitServer();
    let release: () => void = () => undefined;
    addRoutes(server, (request, path) => {
      if (path === '/feed') return feedPage([friendShare(1)]);
      if (path === `/shares/${shareId(1)}/like` && request.method === 'PUT') {
        return new Promise<Response>((resolve) => {
          release = () => resolve(jsonResponse(200, { liked: true, likeCount: 5 }));
        });
      }
      return null;
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}-like`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-like`));
    await waitFor(() => expect(screen.getByText('3 beğeni')).toBeTruthy());
    expect(screen.getByRole('button', { name: FEED_TEXTS.unlike })).toBeSelected();
    await act(async () => release());
    await waitFor(() => expect(screen.getByText('5 beğeni')).toBeTruthy());
  });

  it('sonraki sayfa yoldayken yapılan beğeni, sayfa gelince geri dönmez', async () => {
    const server = startOutfitServer();
    let release: () => void = () => undefined;
    addRoutes(server, (request, path) => {
      if (path === '/feed') {
        if (!request.url.includes('cursor=c2')) return feedPage([friendShare(1)], 'c2');
        return new Promise<Response>((resolve) => {
          release = () => resolve(feedPage([friendShare(2)]));
        });
      }
      return path === `/shares/${shareId(1)}/like`
        ? jsonResponse(200, { liked: true, likeCount: 3 })
        : null;
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}-like`)).toBeTruthy());
    await fireEvent(screen.getByTestId('feed-list'), 'endReached');
    await waitFor(() => expect(requestsTo(server, '/feed')).toHaveLength(2));
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-like`));
    await waitFor(() => expect(screen.getByText('3 beğeni')).toBeTruthy());
    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(2)}`)).toBeTruthy());
    const card = within(screen.getByTestId(`share-${shareId(1)}`));
    expect(card.getByText('3 beğeni')).toBeTruthy();
    expect(card.getByRole('button', { name: FEED_TEXTS.unlike })).toBeSelected();
  });

  it('bağlantı yok: eski hâline döner, "Bağlantı yok." + "Tekrar dene" aynı isteği yineler', async () => {
    const server = startOutfitServer();
    let fail = true;
    addRoutes(server, (request, path) => {
      if (path === '/feed') return feedPage([friendShare(1)]);
      if (path === `/shares/${shareId(1)}/like`) {
        return fail
          ? (networkFailure() as never)
          : jsonResponse(200, { liked: true, likeCount: 3 });
      }
      return null;
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}-like`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-like`));
    await waitFor(() =>
      expect(screen.getByTestId(`share-${shareId(1)}-like-offline`)).toBeTruthy(),
    );
    expect(screen.getByText('2 beğeni')).toBeTruthy();
    expect(screen.getByRole('button', { name: FEED_TEXTS.like })).not.toBeSelected();
    fail = false;
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-like-retry`));
    await waitFor(() => expect(screen.getByText('3 beğeni')).toBeTruthy());
    expect(screen.queryByTestId(`share-${shareId(1)}-like-offline`)).toBeNull();
    expect(requestsTo(server, `/shares/${shareId(1)}/like`, 'PUT')).toHaveLength(2);
  });

  it('beğenilmişken kalp DELETE; fotoğrafa çift dokunuş yalnız beğenir (büyük kalp)', async () => {
    const server = startOutfitServer();
    addRoutes(server, (request, path) => {
      if (path === '/feed') {
        return feedPage([friendShare(1, { likedByMe: true }), friendShare(2)]);
      }
      if (path.endsWith('/like')) {
        return jsonResponse(200, {
          liked: request.method === 'PUT',
          likeCount: request.method === 'PUT' ? 3 : 1,
        });
      }
      return null;
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(2)}-photo`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-like`));
    await waitFor(() =>
      expect(requestsTo(server, `/shares/${shareId(1)}/like`, 'DELETE')).toHaveLength(1),
    );
    await fireEvent.press(screen.getByTestId(`share-${shareId(2)}-photo`));
    await fireEvent.press(screen.getByTestId(`share-${shareId(2)}-photo`));
    expect(screen.getByTestId(`share-${shareId(2)}-big-heart`)).toBeTruthy();
    await waitFor(() =>
      expect(requestsTo(server, `/shares/${shareId(2)}/like`, 'PUT')).toHaveLength(1),
    );
    // Beğenilmişken çift dokunuş beğeniyi geri almaz.
    await waitFor(() =>
      expect(within(screen.getByTestId(`share-${shareId(2)}`)).getByText('3 beğeni')).toBeTruthy(),
    );
    await fireEvent.press(screen.getByTestId(`share-${shareId(2)}-photo`));
    await fireEvent.press(screen.getByTestId(`share-${shareId(2)}-photo`));
    expect(requestsTo(server, `/shares/${shareId(2)}/like`, 'DELETE')).toHaveLength(0);
  });

  it('K-5: 429 → "Bağlantı yok." değil API metni + "Tekrar dene"; geri alınır', async () => {
    const server = startOutfitServer();
    let limited = true;
    addRoutes(server, (_request, path) => {
      if (path === '/feed') return feedPage([friendShare(1)]);
      if (path === `/shares/${shareId(1)}/like`) {
        return limited
          ? apiError(429, 'RATE_LIMITED', 'Çok fazla istek. Biraz sonra tekrar dene.')
          : jsonResponse(200, { liked: true, likeCount: 3 });
      }
      return null;
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}-like`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-like`));
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}-like-error`)).toBeTruthy());
    expect(screen.getByText('Çok fazla istek. Biraz sonra tekrar dene.')).toBeTruthy();
    expect(screen.queryByText(FEED_TEXTS.offline)).toBeNull();
    expect(screen.getByText('2 beğeni')).toBeTruthy();
    limited = false;
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-like-retry`));
    await waitFor(() => expect(screen.getByText('3 beğeni')).toBeTruthy());
  });

  it('K-5: geri alma araya giren yenilemenin değerini eski değerle ezmez', async () => {
    const server = startOutfitServer();
    let reject: (error: Error) => void = () => undefined;
    let feeds = 0;
    addRoutes(server, (_request, path) => {
      if (path === '/feed') {
        feeds += 1;
        // Hatadan sonraki yenileme yanıtsız kalır: ekranda geri almanın bıraktığı değer görünür.
        return feeds === 1 ? feedPage([friendShare(1)]) : new Promise<Response>(() => undefined);
      }
      if (path === `/shares/${shareId(1)}/like`) {
        return new Promise<Response>((_resolve, fail) => {
          reject = fail;
        });
      }
      return null;
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}-like`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-like`));
    await waitFor(() => expect(screen.getByText('3 beğeni')).toBeTruthy());
    // İstek sürerken akış yenilendi: sunucu (henüz beğeni yok) 5 beğeni diyor.
    await act(async () => {
      appQueryClient.setQueryData(SHARE_KEYS.feed, {
        pages: [
          {
            items: [friendShare(1, { likeCount: 5, likedByMe: false })],
            nextCursor: null,
            emptyReason: null,
          },
        ],
        pageParams: [null],
      });
    });
    await act(async () => {
      reject(new TypeError('Network request failed'));
    });
    await waitFor(() =>
      expect(screen.getByTestId(`share-${shareId(1)}-like-offline`)).toBeTruthy(),
    );
    expect(screen.getByText('5 beğeni')).toBeTruthy();
  });

  it('A19 K-C: beğeni sunucuda işlendi, yanıtı kayboldu: doğru değer sunucudan alınır, "Tekrar dene" ikinci istek atmaz', async () => {
    const server = startOutfitServer();
    let reject: (error: Error) => void = () => undefined;
    let liked = false;
    addRoutes(server, (_request, path) => {
      if (path === '/feed') {
        return feedPage([friendShare(1, liked ? { likedByMe: true, likeCount: 3 } : {})]);
      }
      if (path === `/shares/${shareId(1)}/like`) {
        liked = true;
        return new Promise<Response>((_resolve, fail) => {
          reject = fail;
        });
      }
      return null;
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}-like`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-like`));
    await waitFor(() => expect(liked).toBe(true));
    // İstek sürerken yenileme sunucudaki beğeniyi getirir.
    await act(async () => {
      await appQueryClient.refetchQueries({ queryKey: SHARE_KEYS.feed });
    });
    await act(async () => {
      reject(new TypeError('Network request failed'));
    });
    await waitFor(() =>
      expect(screen.getByTestId(`share-${shareId(1)}-like-offline`)).toBeTruthy(),
    );
    await waitFor(() => expect(screen.getByText('3 beğeni')).toBeTruthy());
    expect(screen.getByRole('button', { name: FEED_TEXTS.unlike })).toBeSelected();
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-like-retry`));
    await waitFor(() =>
      expect(screen.queryByTestId(`share-${shareId(1)}-like-offline`)).toBeNull(),
    );
    expect(requestsTo(server, `/shares/${shareId(1)}/like`, 'PUT')).toHaveLength(1);
  });

  it('"N beğeni" → P-03 beğenenler listesi', async () => {
    const server = startOutfitServer();
    addRoutes(server, (_request, path) => {
      if (path === '/feed') return feedPage([friendShare(1)]);
      if (path === `/shares/${shareId(1)}/likes`) {
        return jsonResponse(200, {
          items: [
            {
              user: { id: FRIEND, username: 'mehmet', displayName: 'Mehmet' },
              likedAt: new Date().toISOString(),
            },
            {
              user: { id: USER_ID, username: 'Ayse_K', displayName: 'Ayşe K.' },
              likedAt: new Date().toISOString(),
            },
          ],
          nextCursor: null,
        });
      }
      return null;
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}-likes`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-likes`));
    await waitFor(() => expect(screen.getByTestId(`liker-${FRIEND}`)).toBeTruthy());
    expect(screen.getByTestId(`liker-${USER_ID}`)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('likes-close'));
    await waitFor(() => expect(screen.queryByTestId(`liker-${FRIEND}`)).toBeNull());
  });
});

describe('P-04 ⋯ menüsü, P-05, P-02', () => {
  it('Sil: onay → DELETE /shares/{id} → kart kalkar, "Paylaşım silindi."', async () => {
    const server = startOutfitServer();
    let deleted = false;
    addRoutes(server, (request, path) => {
      if (path === '/feed')
        return feedPage(deleted ? [] : [ownShare(1)], null, deleted ? 'NO_SHARES' : null);
      if (path === `/shares/${shareId(1)}` && request.method === 'DELETE') {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      return null;
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}-menu`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-menu`));
    await waitFor(() => expect(screen.getByTestId('share-menu-delete')).toBeTruthy());
    expect(screen.getByTestId('share-menu-edit')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('share-menu-delete'));
    await waitFor(() => expect(screen.getByText('Paylaşım silinsin mi?')).toBeTruthy());
    expect(requestsTo(server, `/shares/${shareId(1)}`, 'DELETE')).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('share-delete-confirm'));
    await waitFor(() => expect(screen.queryByTestId(`share-${shareId(1)}`)).toBeNull());
    expect(screen.getByText('Paylaşım silindi.')).toBeTruthy();
  });

  it('Sil bağlantı yok: kartta "Bağlantı yok." + "Tekrar dene" (yeniden onay yok)', async () => {
    const server = startOutfitServer();
    let fail = true;
    addRoutes(server, (request, path) => {
      if (path === '/feed') return feedPage([ownShare(1)]);
      if (path === `/shares/${shareId(1)}` && request.method === 'DELETE') {
        return fail ? (networkFailure() as never) : new Response(null, { status: 204 });
      }
      return null;
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}-menu`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-menu`));
    await waitFor(() => expect(screen.getByTestId('share-menu-delete')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('share-menu-delete'));
    await waitFor(() => expect(screen.getByTestId('share-delete-confirm')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('share-delete-confirm'));
    await waitFor(() => expect(screen.getByTestId('share-delete-offline')).toBeTruthy());
    fail = false;
    await fireEvent.press(screen.getByTestId('share-delete-retry'));
    await waitFor(() => expect(screen.queryByTestId(`share-${shareId(1)}`)).toBeNull());
  });

  it('Açıklamayı düzenle → P-05: Kaydet PATCH { caption } → akışta yeni açıklama', async () => {
    const server = startOutfitServer();
    addRoutes(server, (request, path) => {
      if (path === '/feed') return feedPage([ownShare(1)]);
      if (path === `/shares/${shareId(1)}` && request.method === 'PATCH') {
        return jsonResponse(200, { share: ownShare(1, { caption: bodyOf(request).caption }) });
      }
      if (path === `/shares/${shareId(1)}`) return jsonResponse(200, { share: ownShare(1) });
      return null;
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}-menu`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-menu`));
    await waitFor(() => expect(screen.getByTestId('share-menu-edit')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('share-menu-edit'));
    await waitFor(() => expect(screen.getByTestId('edit-caption')).toBeTruthy());
    expect(screen.getByTestId('edit-save')).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId('edit-caption'), 'Güneş açtı');
    await fireEvent.press(screen.getByTestId('edit-save'));
    await waitFor(() => expect(screen.queryByTestId('edit-caption')).toBeNull());
    expect(bodyOf(requestsTo(server, `/shares/${shareId(1)}`, 'PATCH')[0])).toEqual({
      caption: 'Güneş açtı',
    });
    await waitFor(() =>
      expect(screen.getByTestId(`share-${shareId(1)}-caption`)).toHaveTextContent(/Güneş açtı/),
    );
  });

  it.each(['açıklama', 'silme'])(
    'A19 K-2: akış yenilemesi yoldayken %s: işlemden önce okunmuş yanıt eski kartı geri getirmez',
    async (action) => {
      const server = startOutfitServer();
      let changed = false;
      let hold = false;
      const held: ((response: Response) => void)[] = [];
      const current = () =>
        !changed
          ? feedPage([ownShare(1)])
          : action === 'silme'
            ? feedPage([], null, 'NO_SHARES')
            : feedPage([ownShare(1, { caption: 'Güneş açtı' })]);
      addRoutes(server, (request, path) => {
        if (path === '/feed') {
          if (!hold) return current();
          return new Promise<Response>((resolve) => held.push(resolve)) as never;
        }
        if (path !== `/shares/${shareId(1)}`) return null;
        if (request.method === 'DELETE') {
          changed = true;
          return new Response(null, { status: 204 });
        }
        if (request.method === 'PATCH') {
          changed = true;
          return jsonResponse(200, { share: ownShare(1, { caption: 'Güneş açtı' }) });
        }
        return jsonResponse(200, { share: ownShare(1) });
      });
      seedSession();
      await renderApp('/');
      await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}-menu`)).toBeTruthy());
      hold = true;
      await act(async () => {
        void appQueryClient.refetchQueries({ queryKey: ['social', 'feed'] });
      });
      await waitFor(() => expect(held).toHaveLength(1));
      const stale = current();
      hold = false;
      await fireEvent.press(screen.getByTestId(`share-${shareId(1)}-menu`));
      if (action === 'silme') {
        await waitFor(() => expect(screen.getByTestId('share-menu-delete')).toBeTruthy());
        await fireEvent.press(screen.getByTestId('share-menu-delete'));
        await waitFor(() => expect(screen.getByTestId('share-delete-confirm')).toBeTruthy());
        await fireEvent.press(screen.getByTestId('share-delete-confirm'));
        await waitFor(() => expect(screen.queryByTestId(`share-${shareId(1)}`)).toBeNull());
      } else {
        await waitFor(() => expect(screen.getByTestId('share-menu-edit')).toBeTruthy());
        await fireEvent.press(screen.getByTestId('share-menu-edit'));
        await waitFor(() => expect(screen.getByTestId('edit-caption')).toBeTruthy());
        await fireEvent.changeText(screen.getByTestId('edit-caption'), 'Güneş açtı');
        await fireEvent.press(screen.getByTestId('edit-save'));
        await waitFor(() => expect(screen.queryByTestId('edit-caption')).toBeNull());
      }
      await act(async () => {
        held[0]?.(stale);
        await jest.advanceTimersByTimeAsync(20);
      });
      if (action === 'silme') {
        expect(screen.queryByTestId(`share-${shareId(1)}`)).toBeNull();
      } else {
        expect(screen.getByTestId(`share-${shareId(1)}-caption`)).toHaveTextContent(/Güneş açtı/);
      }
    },
  );

  it('P-05 SHARE_HIDDEN: kutu, "Kaydet" pasif', async () => {
    const server = startOutfitServer();
    addRoutes(server, (request, path) => {
      if (path === `/shares/${shareId(1)}` && request.method === 'PATCH') {
        return apiError(409, 'SHARE_HIDDEN', 'Gizlenen paylaşımın açıklaması düzenlenemez.');
      }
      if (path === `/shares/${shareId(1)}`) return jsonResponse(200, { share: ownShare(1) });
      return null;
    });
    seedSession();
    await renderApp(`/aciklama/${shareId(1)}`);
    await waitFor(() => expect(screen.getByTestId('edit-caption')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('edit-caption'), 'Yeni');
    await fireEvent.press(screen.getByTestId('edit-save'));
    await waitFor(() => expect(screen.getByTestId('edit-hidden')).toBeTruthy());
    expect(screen.getByTestId('edit-save')).toBeDisabled();
  });

  it('P-02 404: "Bulunamadı." + "Akışa dön"', async () => {
    const server = startOutfitServer();
    addRoutes(server, (_request, path) =>
      path === `/shares/${shareId(9)}` ? apiError(404, 'NOT_FOUND', 'Bulunamadı.') : null,
    );
    seedSession();
    await renderApp(`/paylasim/${shareId(9)}`);
    await waitFor(() => expect(screen.getByTestId('share-not-found')).toBeTruthy());
    expect(screen.getByTestId('share-back-to-feed')).toBeTruthy();
  });

  it('P-02 kendi gizli paylaşımı: üstte "İncelemede…" kutusu', async () => {
    const server = startOutfitServer();
    addRoutes(server, (_request, path) =>
      path === `/shares/${shareId(1)}`
        ? jsonResponse(200, {
            share: ownShare(1, {
              own: { visibility: 'AUTO_HIDDEN', canEditCaption: false, wearLogId: null },
            }),
          })
        : null,
    );
    seedSession();
    await renderApp(`/paylasim/${shareId(1)}`);
    await waitFor(() => expect(screen.getByTestId('share-hidden-AUTO_HIDDEN')).toBeTruthy());
    expect(screen.getByText(FEED_TEXTS.hiddenAutoTitle)).toBeTruthy();
  });
});

describe('P-30 Paylaşımlarım', () => {
  it('ızgara + gizli paylaşım rozeti; dokununca P-02', async () => {
    const server = startOutfitServer();
    addRoutes(server, (_request, path) => {
      if (path === `/users/${USER_ID}/shares`) {
        return jsonResponse(200, {
          items: [
            ownShare(1),
            ownShare(2, {
              own: { visibility: 'AUTO_HIDDEN', canEditCaption: false, wearLogId: null },
            }),
          ],
          nextCursor: null,
        });
      }
      if (path === `/shares/${shareId(2)}`) {
        return jsonResponse(200, {
          share: ownShare(2, {
            own: { visibility: 'AUTO_HIDDEN', canEditCaption: false, wearLogId: null },
          }),
        });
      }
      return null;
    });
    seedSession();
    await renderApp('/profil');
    await waitFor(() => expect(screen.getByTestId(`share-tile-${shareId(1)}`)).toBeTruthy());
    expect(screen.queryByTestId(`share-tile-badge-${shareId(1)}`)).toBeNull();
    expect(screen.getByTestId(`share-tile-badge-${shareId(2)}`)).toHaveTextContent('İncelemede');
    expect(screen.getByTestId('profile-tab-shares')).toBeSelected();
    await fireEvent.press(screen.getByTestId(`share-tile-${shareId(2)}`));
    await waitFor(() => expect(screen.getByTestId('share-hidden-AUTO_HIDDEN')).toBeTruthy());
  });

  it('boş: "Henüz paylaşımın yok"', async () => {
    const server = startOutfitServer();
    addRoutes(server, (_request, path) =>
      path === `/users/${USER_ID}/shares`
        ? jsonResponse(200, { items: [], nextCursor: null })
        : null,
    );
    seedSession();
    await renderApp('/profil');
    await waitFor(() => expect(screen.getByTestId('shares-empty')).toBeTruthy());
    expect(screen.getByText('Henüz paylaşımın yok')).toBeTruthy();
  });
});

describe('Bekleyen paylaşım kartı', () => {
  // Y1j: metin `closedCode`'a göre seçilir; API iletisiyle karşılaştırma yok, kod yoksa genel metin.
  it.each<[string, Pick<ShareJob, 'closedCode' | 'closedMessage'>, string]>([
    [
      'BANNED_CONTENT kodu',
      { closedCode: 'BANNED_CONTENT' },
      'Açıklaman topluluk kurallarına aykırı bir ifade içerdiği için paylaşım yapılamadı. Bu kombin artık paylaşılamaz.',
    ],
    [
      'başka kalıcı ret kodu',
      { closedCode: 'INVALID_SHARE_ITEMS' },
      'Paylaşım yapılamadı. Bu kombin artık paylaşılamaz.',
    ],
    [
      'eski kayıt (yalnız closedMessage, BANNED_CONTENT iletisi olsa da)',
      { closedMessage: 'Bu metin topluluk kurallarına uygun değil. Düzenleyip tekrar dene.' },
      'Paylaşım yapılamadı. Bu kombin artık paylaşılamaz.',
    ],
    ['pencere kapandı (kod yok)', {}, 'Bu kombin artık paylaşılamaz.'],
  ])('K-2: kapanan satır, %s: onaylı metin, düğme yok', async (_label, closed, expected) => {
    const log = wearLog(1);
    await render(
      <PendingShareCard
        job={{
          id: 'eeeeeeee-0000-4000-8000-000000000001',
          wearLogId: log.id,
          wearLogCreatedAt: log.createdAt,
          conditions: log.conditions as never,
          activity: 'WORK_SCHOOL',
          caption: '',
          itemIds: [],
          fileUri: null,
          state: 'closed',
          shareId: null,
          acceptedAt: null,
          createdAt: Date.now(),
          ...closed,
        }}
        name="Ayşe K."
        username="Ayse_K"
        online
        retryable={false}
        onRetry={() => undefined}
      />,
    );
    const box = screen.getByTestId(`pending-share-${log.id}-closed`);
    expect(box).toHaveTextContent(expected);
    expect(box).not.toHaveTextContent(/Düzenleyip/);
    expect(screen.queryByTestId(`pending-share-${log.id}-retry`)).toBeNull();
  });

  it('K-2: BANNED_CONTENT ile kapanan satır diske closedCode ile yazılır; engine.load sonrası kod korunur, onaylı metin görünür', async () => {
    const log = wearLog(1);
    const store = new Map<string, string>();
    const files = new Set<string>();
    let online = false;
    const upload = jest.fn<Promise<never>, [ShareJob]>(() =>
      Promise.reject(
        new ApiError({
          status: 422,
          code: 'BANNED_CONTENT',
          message: 'Bu metin topluluk kurallarına uygun değil.',
        }),
      ),
    );
    const deps = (): ShareEngineDeps => ({
      storage: {
        getItem: (k) => Promise.resolve(store.get(k) ?? null),
        setItem: (k, v) => {
          store.set(k, v);
          return Promise.resolve();
        },
        removeItem: (k) => {
          store.delete(k);
          return Promise.resolve();
        },
      },
      now: () => Date.now(),
      isOnline: () => online,
      isActive: () => true,
      sessionOwner: () => USER_ID,
      upload,
      fetchShare: () => Promise.reject(new Error('çağrılmamalı')),
      locateFile: (name) => `file:///doc/kombin-shares/${name}`,
      fileExists: (uri) => files.has(uri),
      deleteFile: (uri) => files.delete(uri),
      deleteAllFiles: () => files.clear(),
      listFiles: () => [...files],
      onServerChange: () => undefined,
    });

    // 1. çalıştırma: bağlantısız kuyruğa girer, bağlantı gelince kalıcı ret (BANNED_CONTENT).
    const first = new ShareEngine(deps());
    await first.load(USER_ID);
    const fileUri = 'file:///doc/kombin-shares/eeeeeeee-0000-4000-8000-000000000001.jpg';
    files.add(fileUri);
    await first.submit({
      id: 'eeeeeeee-0000-4000-8000-000000000001',
      wearLogId: log.id,
      wearLogCreatedAt: log.createdAt,
      conditions: log.conditions as never,
      activity: 'WORK_SCHOOL',
      caption: 'Bugün',
      itemIds: [],
      fileUri,
    });
    online = true;
    first.resume();
    await waitFor(() => expect(first.localState(log.id)).toBe('closed'));
    await first.flushForTests();
    const stored = JSON.parse(store.get(SHARE_QUEUE_STORAGE_KEY) ?? '{}') as {
      data?: { jobs?: ShareJob[] };
    };
    expect(stored.data?.jobs?.[0]).toMatchObject({ state: 'closed', closedCode: 'BANNED_CONTENT' });
    // API iletisi diske yazılmaz (Y1j).
    expect(store.get(SHARE_QUEUE_STORAGE_KEY)).not.toContain('topluluk kurallarına uygun değil');

    // 2. çalıştırma (uygulama yeniden açıldı): aynı diskten yüklenir.
    const second = new ShareEngine(deps());
    await second.load(USER_ID);
    const reloaded = second.jobFor(log.id);
    expect(reloaded?.state).toBe('closed');
    expect(reloaded?.closedCode).toBe('BANNED_CONTENT');
    expect(second.retry(log.id)).toBe(false);
    expect(upload).toHaveBeenCalledTimes(1);

    await render(
      <PendingShareCard
        job={reloaded!}
        name="Ayşe K."
        username="Ayse_K"
        online
        retryable={false}
        onRetry={() => undefined}
      />,
    );
    const box = screen.getByTestId(`pending-share-${log.id}-closed`);
    expect(box).toHaveTextContent(
      'Açıklaman topluluk kurallarına aykırı bir ifade içerdiği için paylaşım yapılamadı. Bu kombin artık paylaşılamaz.',
    );
    expect(screen.queryByTestId(`pending-share-${log.id}-retry`)).toBeNull();
    await first.clear();
    await second.clear();
  });
});

// Bağlantısız açılış (son hâl önbellekten) sonraki testlerin sahte saatini bozuyor: dosyanın sonunda.
describe('P-01 bağlantısız', () => {
  it('bağlantısızken son hâl: arkadaşın fotoğrafı yerine yer tutucu, kendi fotoğrafım görünür', async () => {
    startOutfitServer();
    goOffline();
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId('feed-error')).toBeTruthy());
    // Kalıcı önbellekten gelen son hâl (bağlantısız açılış).
    await act(async () => {
      appQueryClient.setQueryData(SHARE_KEYS.feed, {
        pages: [{ items: [friendShare(1), ownShare(2)], nextCursor: null, emptyReason: null }],
        pageParams: [null],
      });
    });
    await waitFor(() => expect(screen.getByTestId(`share-${shareId(1)}`)).toBeTruthy());
    expect(
      within(screen.getByTestId(`share-${shareId(1)}`)).getByTestId('share-photo-offline'),
    ).toBeTruthy();
    expect(screen.getByText(FEED_TEXTS.photoOffline)).toBeTruthy();
    expect(
      within(screen.getByTestId(`share-${shareId(2)}`)).queryByTestId('share-photo-offline'),
    ).toBeNull();
  });
});
