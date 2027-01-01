// M6a Kugisaki bulguları: hesap silme (6.7) yanıtı gelmezse / kesilirse yerel veri (Ö-1), silme
// sürerken kuyrukların duraklaması, pencere kipinin açılışta sabitlenmesi (K-4) ve 6.7 / 5.8
// başarısında kuyrukların ve medya önbelleğinin boşalması (K-7).
import { onlineManager } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { act, fireEvent, screen, waitFor } from 'expo-router/testing-library';
import { isDeletionPausingQueues, openAccountDeletion } from '../src/account/deletion';
import { apiRequest } from '../src/api/client';
import { appQueryClient } from '../src/query/queryClient';
import { SECURE_KEYS } from '../src/session/secureStorage';
import { shareQueue } from '../src/share/queue';
import { uploadQueue } from '../src/upload/queue';
import { META, TOKEN, USER_ID, renderApp, resetApp, seedSession } from './appHarness';
import { fileSet, jsonResponse, mockFetch, secureStoreMap } from './helpers';
import { apiError, bodyOf, startOutfitServer, type OutfitServer } from './outfitFixtures';

jest.mock('expo-web-browser', () => ({
  openBrowserAsync: jest.fn(() => Promise.resolve({ type: 'dismiss' })),
}));

const PASSWORD = 'uzun-bir-sifre-1';
const DELETED =
  'Hesabın ve verilerin silindi. Yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir.';
const UNAUTHORIZED = () => apiError(401, 'UNAUTHORIZED', 'Oturumun sona erdi, yeniden giriş yap.');
const networkFailure = () =>
  Promise.reject(new TypeError('Network request failed')) as unknown as Response;

beforeEach(async () => {
  await resetApp();
});

afterEach(() => {
  appQueryClient.clear();
  jest.restoreAllMocks();
});

function requestsTo(server: OutfitServer, path: string) {
  return server.requests.filter((request) => request.url.endsWith(`/api/v1${path}`));
}

async function setOnline(online: boolean) {
  await act(async () => {
    onlineManager.setOnline(online);
    await Promise.resolve();
  });
}

/** Y-01 → Y-08; şifre ve onay kutusu dolu. */
async function openDeletionForm(server: OutfitServer) {
  seedSession();
  await renderApp('/ayarlar');
  await waitFor(() => expect(screen.getByTestId('settings-delete-account')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('settings-delete-account'));
  await waitFor(() => expect(screen.getByTestId('screen-delete-account')).toBeTruthy());
  expect(server.requests.length).toBeGreaterThan(0);
  await fireEvent.changeText(screen.getByLabelText('Şifre'), PASSWORD);
  await fireEvent.press(screen.getByTestId('delete-confirm'));
}

/** Başka bir oturumlu istek (ör. rozet yoklaması) `401` alır. */
async function otherRequestGets401() {
  await act(async () => {
    await apiRequest('/badges').catch(() => undefined);
  });
}

function deferred() {
  let resolve!: (response: Response) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<Response>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Ö-1: 6.7 yanıtı gelmezse / kesilirse', () => {
  it('istek sürerken başka isteğe 401: 6.7 kesilmez, kuyruklar duraklı; 204 → bütün yerel veri silinir', async () => {
    const server = startOutfitServer();
    const pending = deferred();
    let sessionsGone = false;
    let deletionSignal: AbortSignal | undefined;
    server.handle = (request, path) => {
      if (path === '/me/account-deletion') {
        deletionSignal = request.signal;
        return pending.promise as unknown as Response;
      }
      if (sessionsGone && path === '/badges') return UNAUTHORIZED();
      return null;
    };
    await openDeletionForm(server);
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitFor(() => expect(requestsTo(server, '/me/account-deletion')).toHaveLength(1));
    expect(isDeletionPausingQueues()).toBe(true);

    sessionsGone = true;
    await otherRequestGets401();
    expect(deletionSignal?.aborted).toBe(false);
    // Jeton düştü ama karar 6.7'nin yanıtında: önbellek sahibi henüz duruyor.
    expect(secureStoreMap().has(SECURE_KEYS.sessionToken)).toBe(false);

    await act(async () => {
      pending.resolve(new Response(null, { status: 204 }));
    });
    await waitFor(() => expect(screen.getByText(DELETED)).toBeTruthy());
    expect(screen.queryByTestId('notice-expired')).toBeNull();
    expect(secureStoreMap().has(SECURE_KEYS.cacheOwner)).toBe(false);
    expect(appQueryClient.getQueryData(['me'])).toBeUndefined();
    expect(isDeletionPausingQueues()).toBe(false);
  });

  it('istek sürerken 401, sonra 6.7 yanıtı kopar: silindi sayılır', async () => {
    const server = startOutfitServer();
    const pending = deferred();
    let sessionsGone = false;
    server.handle = (_request, path) => {
      if (path === '/me/account-deletion') return pending.promise as unknown as Response;
      if (sessionsGone && path === '/badges') return UNAUTHORIZED();
      return null;
    };
    await openDeletionForm(server);
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitFor(() => expect(requestsTo(server, '/me/account-deletion')).toHaveLength(1));
    sessionsGone = true;
    await otherRequestGets401();
    await act(async () => {
      pending.reject(new TypeError('Network request failed'));
    });
    await waitFor(() => expect(screen.getByText(DELETED)).toBeTruthy());
    expect(secureStoreMap().has(SECURE_KEYS.cacheOwner)).toBe(false);
  });

  it('bağlantı koptu (belirsiz) → "Tekrar dene" 401 alır: silindi sayılır, yerel veri silinir', async () => {
    const server = startOutfitServer();
    let attempt = 0;
    server.handle = (_request, path) => {
      if (path !== '/me/account-deletion') return null;
      attempt += 1;
      return attempt === 1 ? networkFailure() : UNAUTHORIZED();
    };
    await openDeletionForm(server);
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitFor(() => expect(screen.getByTestId('delete-box')).toBeTruthy());
    // Sonuç belirsiz ve form açık: kuyruklar duraklı.
    expect(isDeletionPausingQueues()).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Tekrar dene' }));
    await waitFor(() => expect(screen.getByText(DELETED)).toBeTruthy());
    expect(screen.queryByTestId('notice-expired')).toBeNull();
    expect(secureStoreMap().has(SECURE_KEYS.cacheOwner)).toBe(false);
    expect(attempt).toBe(2);
  });

  it('belirsiz denemeden sonra form kapandı: kuyruklar sürer; sonraki 401 "silindi" sayılır', async () => {
    const server = startOutfitServer();
    let sessionsGone = false;
    server.handle = (_request, path) => {
      if (path === '/me/account-deletion') return networkFailure();
      if (sessionsGone && path === '/badges') return UNAUTHORIZED();
      return null;
    };
    await openDeletionForm(server);
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitFor(() => expect(screen.getByTestId('delete-box')).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Geri' }));
    await waitFor(() => expect(screen.queryByTestId('screen-delete-account')).toBeNull());
    expect(isDeletionPausingQueues()).toBe(false);

    sessionsGone = true;
    await otherRequestGets401();
    await waitFor(() => expect(screen.getByText(DELETED)).toBeTruthy());
    expect(secureStoreMap().has(SECURE_KEYS.cacheOwner)).toBe(false);
  });

  it('ilk denemede 6.7 401 (oturum zaten düşmüş): "silindi" denmez, olağan oturum sonu', async () => {
    const server = startOutfitServer();
    server.handle = (_request, path) => (path === '/me/account-deletion' ? UNAUTHORIZED() : null);
    await openDeletionForm(server);
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitFor(() => expect(screen.getByTestId('notice-expired')).toBeTruthy());
    expect(screen.queryByText(DELETED)).toBeNull();
    // 401'de kuyrukların sahibi silinmez (userData.ts); sonraki girişte karşılaştırılır.
    expect(secureStoreMap().get(SECURE_KEYS.cacheOwner)).toBe(USER_ID);
    expect(isDeletionPausingQueues()).toBe(false);
  });

  it('kesin hata (yanlış şifre): duraklatma kalkar, sonraki 401 olağan oturum sonudur', async () => {
    const server = startOutfitServer();
    let sessionsGone = false;
    server.handle = (_request, path) => {
      if (path === '/me/account-deletion') {
        return apiError(400, 'WRONG_PASSWORD', 'Şifren hatalı.');
      }
      if (sessionsGone && path === '/badges') return UNAUTHORIZED();
      return null;
    };
    await openDeletionForm(server);
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitFor(() => expect(screen.getByText('Şifren hatalı.')).toBeTruthy());
    expect(isDeletionPausingQueues()).toBe(false);
    sessionsGone = true;
    await otherRequestGets401();
    await waitFor(() => expect(screen.getByTestId('notice-expired')).toBeTruthy());
    expect(screen.queryByText(DELETED)).toBeNull();
  });
});

describe('K-7: silme başarısında kuyruklar ve medya önbelleği boşalır', () => {
  const UPLOAD_URI = 'file:///doc/kombin-uploads/aaaaaaaa-0000-4000-8000-000000000001.jpg';
  const SHARE_URI = 'file:///doc/kombin-shares/eeeeeeee-0000-4000-8000-000000000001.jpg';

  async function seedQueues() {
    // Bağlantısız: kuyruklar beklemede kalır (ağa çıkmaz).
    await setOnline(false);
    fileSet().add(UPLOAD_URI);
    fileSet().add(SHARE_URI);
    await act(async () => {
      uploadQueue.enqueue(
        [
          {
            id: 'aaaaaaaa-0000-4000-8000-000000000001',
            fileName: 'a.jpg',
            fileUri: UPLOAD_URI,
            sourceHash: 'a'.repeat(64),
          },
        ],
        { duplicateChecked: true },
      );
      await shareQueue.submit({
        id: 'eeeeeeee-0000-4000-8000-000000000001',
        wearLogId: 'dddddddd-0000-4000-8000-000000000001',
        // 24 saatlik pencere açık olmalı: süresi dolan paylaşım uyarıda sayılmaz (A23).
        wearLogCreatedAt: new Date().toISOString(),
        conditions: {} as never,
        activity: 'WORK_SCHOOL',
        caption: '',
        itemIds: [],
        fileUri: SHARE_URI,
      });
    });
    expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
    expect(shareQueue.getSnapshot().jobs).toHaveLength(1);
  }

  it('6.7 (Y-01): bekleyen iş uyarısı görünür; 204 → kuyruklar, yerel kopyalar ve medya önbelleği silinir', async () => {
    const clearDisk = jest.spyOn(Image, 'clearDiskCache').mockResolvedValue(true);
    const server = startOutfitServer();
    server.handle = (_request, path) =>
      path === '/me/account-deletion' ? new Response(null, { status: 204 }) : null;
    seedSession();
    await renderApp('/ayarlar');
    await waitFor(() => expect(screen.getByTestId('settings-delete-account')).toBeTruthy());
    await seedQueues();
    await fireEvent.press(screen.getByTestId('settings-delete-account'));
    await waitFor(() => expect(screen.getByTestId('delete-pending-warning')).toBeTruthy());
    expect(
      screen.getByText(
        'Yüklenmeyi bekleyen 1 fotoğrafın ve gönderilmeyi bekleyen 1 paylaşımın var. Çıkış yaparsan yüklenmeden silinir; paylaşım sonradan yapılamaz.',
      ),
    ).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Şifre'), PASSWORD);
    await fireEvent.press(screen.getByTestId('delete-confirm'));
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitFor(() => expect(screen.getByText(DELETED)).toBeTruthy());

    expect(uploadQueue.getSnapshot().entries).toHaveLength(0);
    expect(shareQueue.getSnapshot().jobs).toHaveLength(0);
    expect(fileSet().has(UPLOAD_URI)).toBe(false);
    expect(fileSet().has(SHARE_URI)).toBe(false);
    expect(clearDisk).toHaveBeenCalled();
    // Kuyruklar silme sırasında ağa çıkmadı.
    expect(requestsTo(server, '/wardrobe/items')).toHaveLength(0);
    expect(requestsTo(server, '/shares')).toHaveLength(0);
  });

  it('A23: fotoğrafı telefonda kalmamış yükleme Y-07 ve Y-08 uyarısında sayılmaz', async () => {
    const LOST_URI = 'file:///doc/kombin-uploads/aaaaaaaa-0000-4000-8000-000000000002.jpg';
    const ONE_PHOTO = 'Yüklenmeyi bekleyen 1 fotoğrafın var. Çıkış yaparsan yüklenmeden silinir.';
    startOutfitServer();
    seedSession();
    await renderApp('/ayarlar');
    await waitFor(() => expect(screen.getByTestId('settings-delete-account')).toBeTruthy());
    await setOnline(false);
    fileSet().add(UPLOAD_URI);
    fileSet().add(LOST_URI);
    await act(async () => {
      uploadQueue.enqueue(
        [UPLOAD_URI, LOST_URI].map((fileUri, i) => ({
          id: `aaaaaaaa-0000-4000-8000-00000000000${i + 1}`,
          fileName: `${i + 1}.jpg`,
          fileUri,
          sourceHash: String(i + 1).repeat(64),
        })),
        { duplicateChecked: true },
      );
    });
    fileSet().delete(LOST_URI);
    expect(uploadQueue.getSnapshot().entries).toHaveLength(2);

    // Biri telefonda: iki yerde de yalnız o sayılır.
    await fireEvent.press(screen.getByTestId('settings-sign-out'));
    await waitFor(() => expect(screen.getByText(ONE_PHOTO)).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Vazgeç' }));
    await waitFor(() => expect(screen.queryByTestId('sign-out-dialog')).toBeNull());
    await fireEvent.press(screen.getByTestId('settings-delete-account'));
    await waitFor(() => expect(screen.getByTestId('screen-delete-account')).toBeTruthy());
    expect(screen.getByText(ONE_PHOTO)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Geri' }));
    await waitFor(() => expect(screen.queryByTestId('screen-delete-account')).toBeNull());

    // Hiçbiri telefonda değil: uyarı yok.
    fileSet().delete(UPLOAD_URI);
    await fireEvent.press(screen.getByTestId('settings-sign-out'));
    await waitFor(() => expect(screen.getByTestId('sign-out-dialog')).toBeTruthy());
    expect(screen.queryByText(/Yüklenmeyi bekleyen/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Vazgeç' }));
    await waitFor(() => expect(screen.queryByTestId('sign-out-dialog')).toBeNull());
    await fireEvent.press(screen.getByTestId('settings-delete-account'));
    await waitFor(() => expect(screen.getByTestId('screen-delete-account')).toBeTruthy());
    expect(screen.queryByTestId('delete-pending-warning')).toBeNull();
  });

  it('5.8 (S-06 askı): 204 → kuyruk temizleyicileri ve medya önbelleği çalışır', async () => {
    const clearDisk = jest.spyOn(Image, 'clearDiskCache').mockResolvedValue(true);
    const clearUploads = jest.spyOn(uploadQueue, 'clear');
    const clearShares = jest.spyOn(shareQueue, 'clear');
    const { requests } = mockFetch((request) => {
      const path = request.url.replace(/^.*\/api\/v1/, '');
      if (path === '/meta') return jsonResponse(200, META);
      if (path === '/auth/login') {
        return jsonResponse(403, {
          error: {
            code: 'ACCOUNT_SUSPENDED',
            message: 'Hesabın kurallara aykırılık nedeniyle askıya alındı.',
          },
        });
      }
      if (path === '/auth/account-deletion') return new Response(null, { status: 204 });
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Bulunamadı.' } });
    });
    await renderApp();
    await waitFor(() => expect(screen.getByRole('header', { name: 'Giriş yap' })).toBeTruthy());
    await fireEvent.changeText(screen.getByLabelText('E-posta veya kullanıcı adı'), 'elif_y');
    await fireEvent.changeText(screen.getByLabelText('Şifre'), PASSWORD);
    await fireEvent.press(screen.getByRole('button', { name: 'Giriş yap' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Hesabımı sil' })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Hesabımı sil' }));
    await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
    await fireEvent.changeText(screen.getByLabelText('Şifre'), PASSWORD);
    await fireEvent.press(screen.getByTestId('delete-confirm'));
    clearUploads.mockClear();
    clearShares.mockClear();
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitFor(() => expect(screen.getByText(DELETED)).toBeTruthy());
    expect(clearUploads).toHaveBeenCalled();
    expect(clearShares).toHaveBeenCalled();
    expect(clearDisk).toHaveBeenCalled();
    const deletion = requests.find((r) => r.url.endsWith('/auth/account-deletion'));
    expect(bodyOf(deletion)).toEqual({ identifier: 'elif_y', password: PASSWORD, confirm: true });
  });
});

describe('K-4: pencere kipi açılışta sabit; oturum düşünce kapanır', () => {
  it('S-05 oturumlu pencere açıkken 401: pencere kapanır, oturumsuz kipe dönmez', async () => {
    seedSession();
    let gone = false;
    mockFetch((request) => {
      const path = request.url.replace(/^.*\/api\/v1/, '');
      if (path === '/meta') return jsonResponse(200, META);
      if (path === '/me') {
        return request.headers.Authorization === `Bearer ${TOKEN}` && !gone
          ? jsonResponse(200, {
              me: {
                id: USER_ID,
                username: 'Ayse_K',
                displayName: 'Ayşe K.',
                email: 'ayse@ornek.com',
                role: 'USER',
                createdAt: '2026-12-09T08:15:30.123Z',
                legal: { pendingDocuments: ['TERMS_OF_USE'], firstAcceptance: false },
                preferences: { cityId: null, lastActivity: null, avatarId: null },
                locationConsent: { status: 'NONE', textVersion: null, updatedAt: null },
                pendingAlerts: [],
                friendCount: 0,
              },
            })
          : UNAUTHORIZED();
      }
      return gone
        ? UNAUTHORIZED()
        : jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Bulunamadı.' } });
    });
    await renderApp();
    await waitFor(() =>
      expect(screen.getByRole('header', { name: 'Sözleşmeleri onayla' })).toBeTruthy(),
    );
    await act(async () => {
      openAccountDeletion();
    });
    await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
    expect(screen.queryByLabelText('E-posta veya kullanıcı adı')).toBeNull();
    gone = true;
    await otherRequestGets401();
    await waitFor(() => expect(screen.queryByTestId('delete-account-modal')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('notice-expired')).toBeTruthy());
  });
});
