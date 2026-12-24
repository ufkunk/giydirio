// Önbelleğin kullanıcıya bağlılığı (mimari 8.5 "Kullanıcıya bağlılık"; akis.md bölüm 2).
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Me } from '@kombin/contract';
import { LOGOUT_TIMEOUT_MS, signOut } from '../src/api/auth';
import { apiRequest } from '../src/api/client';
import {
  QUERY_CACHE_STORAGE_KEY,
  createQueryClient,
  queryPersister,
} from '../src/query/queryClient';
import { SECURE_KEYS } from '../src/session/secureStorage';
import { getSessionState, resetSessionForTests } from '../src/session/session';
import {
  ME_QUERY_KEY,
  clearUserData,
  completeSignIn,
  initCacheOwner,
  readCacheOwner,
  registerUserDataCleaner,
} from '../src/session/userData';
import { jsonResponse, mockFetch, secureStoreMap } from './helpers';

const USER_A = '0b9c1c3e-4f6a-4c55-9a33-1d2e3f4a5b6c';
const USER_B = '7d1e2f3a-4b5c-4d6e-8f70-8192a3b4c5d6';
const TOKEN_A = 'A'.repeat(43);
const TOKEN_B = 'B'.repeat(43);

function makeMe(id: string): Me {
  return {
    id,
    username: `u_${id.slice(0, 4)}`,
    displayName: 'Deneme',
    email: 'deneme@ornek.com',
    role: 'USER',
    createdAt: '2026-12-15T08:00:00.000Z',
    legal: { pendingDocuments: [], firstAcceptance: false },
    preferences: { avatarId: null, cityId: null, timeZone: 'Europe/Istanbul' },
    locationConsent: { status: 'NONE', textVersion: null, updatedAt: null },
    pendingAlerts: [],
    friendCount: 0,
  } as unknown as Me;
}

const clients: ReturnType<typeof createQueryClient>[] = [];

function createQueryClientForTest() {
  const client = createQueryClient();
  clients.push(client);
  return client;
}

beforeEach(async () => {
  resetSessionForTests({ status: 'signedOut', token: null });
  secureStoreMap().clear();
  queryPersister.setOwner(null);
  await AsyncStorage.clear();
});

afterEach(() => {
  // 7 günlük gcTime zamanlayıcıları Jest işçisini açık tutmasın.
  for (const client of clients.splice(0)) client.clear();
});

async function seedCachedUser(
  client: ReturnType<typeof createQueryClient>,
  id: string,
  token: string,
) {
  await completeSignIn(client, { token, me: makeMe(id) });
  client.setQueryData(['wardrobe'], ['parça-1']);
  await AsyncStorage.setItem(QUERY_CACHE_STORAGE_KEY, '{"persisted":true}');
}

async function expire401(): Promise<void> {
  mockFetch(() =>
    jsonResponse(401, {
      error: { code: 'UNAUTHORIZED', message: 'Oturumun sona erdi, yeniden giriş yap.' },
    }),
  );
  await apiRequest('/me').catch(() => undefined);
}

describe('kullanıcıya bağlı önbellek', () => {
  it('girişte sahip etiketi, jeton ve Me yazılır', async () => {
    const client = createQueryClientForTest();
    await completeSignIn(client, { token: TOKEN_A, me: makeMe(USER_A) });
    expect(await readCacheOwner()).toBe(USER_A);
    expect(secureStoreMap().get(SECURE_KEYS.sessionToken)).toBe(TOKEN_A);
    expect(client.getQueryData<Me>(ME_QUERY_KEY)?.id).toBe(USER_A);
    expect(getSessionState()).toEqual({ status: 'signedIn', token: TOKEN_A });
  });

  it('401 önbelleği ve etiketi silmez, yalnız jetonu siler', async () => {
    const client = createQueryClientForTest();
    await seedCachedUser(client, USER_A, TOKEN_A);
    await expire401();
    expect(getSessionState().status).toBe('expired');
    expect(secureStoreMap().has(SECURE_KEYS.sessionToken)).toBe(false);
    expect(await readCacheOwner()).toBe(USER_A);
    expect(client.getQueryData(['wardrobe'])).toEqual(['parça-1']);
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).not.toBeNull();
  });

  it('401 sonrası AYNI kullanıcı girerse önbellek korunur', async () => {
    const client = createQueryClientForTest();
    const cleaner = jest.fn();
    registerUserDataCleaner(cleaner);
    await seedCachedUser(client, USER_A, TOKEN_A);
    cleaner.mockClear();
    await expire401();

    const result = await completeSignIn(client, { token: TOKEN_A, me: makeMe(USER_A) });
    expect(result.previousDataCleared).toBe(false);
    expect(client.getQueryData(['wardrobe'])).toEqual(['parça-1']);
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).not.toBeNull();
    expect(cleaner).not.toHaveBeenCalled();
  });

  it('401 sonrası FARKLI kullanıcı girerse önceki veri yeni veri yazılmadan önce silinir', async () => {
    const client = createQueryClientForTest();
    const order: string[] = [];
    const unregister = registerUserDataCleaner(() => {
      // Temizleyici çalışırken yeni kullanıcının jetonu ve Me'si henüz yazılmamış olmalı.
      order.push(`cleaner:${getSessionState().token === TOKEN_B ? 'yeni-jeton' : 'eski'}`);
      order.push(`me:${client.getQueryData<Me>(ME_QUERY_KEY)?.id ?? 'yok'}`);
    });
    await seedCachedUser(client, USER_A, TOKEN_A);
    order.length = 0;
    await expire401();

    const result = await completeSignIn(client, { token: TOKEN_B, me: makeMe(USER_B) });
    unregister();
    expect(result.previousDataCleared).toBe(true);
    expect(order).toEqual(['cleaner:eski', 'me:yok']);
    expect(client.getQueryData(['wardrobe'])).toBeUndefined();
    expect(client.getQueryData<Me>(ME_QUERY_KEY)?.id).toBe(USER_B);
    expect(await readCacheOwner()).toBe(USER_B);
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
  });

  it('etiketsiz önbellek "farklı kullanıcı" sayılır', async () => {
    const client = createQueryClientForTest();
    client.setQueryData(['wardrobe'], ['sahipsiz']);
    const result = await completeSignIn(client, { token: TOKEN_A, me: makeMe(USER_A) });
    expect(result.previousDataCleared).toBe(true);
    expect(client.getQueryData(['wardrobe'])).toBeUndefined();
  });

  it('açılışta etiketsiz kalıcı önbellek atılır, etiketli kalır', async () => {
    await AsyncStorage.setItem(QUERY_CACHE_STORAGE_KEY, '{"persisted":true}');
    await initCacheOwner();
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();

    secureStoreMap().set(SECURE_KEYS.cacheOwner, USER_A);
    await AsyncStorage.setItem(QUERY_CACHE_STORAGE_KEY, '{"persisted":true}');
    await initCacheOwner();
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).not.toBeNull();
  });

  it('bir temizlik adımı hata verse de sonrakiler ve etiket silme çalışır', async () => {
    const client = createQueryClientForTest();
    await seedCachedUser(client, USER_A, TOKEN_A);
    const removeSpy = jest
      .spyOn(queryPersister, 'removeClient')
      .mockRejectedValueOnce(new Error('disk hatası'));
    const failing = jest.fn(() => {
      throw new Error('temizleyici hatası');
    });
    const after = jest.fn();
    const unregisterFailing = registerUserDataCleaner(failing);
    const unregisterAfter = registerUserDataCleaner(after);

    await expect(clearUserData(client)).resolves.toBeUndefined();
    unregisterFailing();
    unregisterAfter();
    removeSpy.mockRestore();
    expect(failing).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
    expect(await readCacheOwner()).toBeNull();
    expect(client.getQueryData(['wardrobe'])).toBeUndefined();
  });

  it('çıkış her şeyi siler (bağlantı olmasa da)', async () => {
    const client = createQueryClientForTest();
    const cleaner = jest.fn();
    const unregister = registerUserDataCleaner(cleaner);
    await seedCachedUser(client, USER_A, TOKEN_A);
    cleaner.mockClear();
    global.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed'))) as never;

    await signOut(client);
    unregister();
    expect(getSessionState()).toEqual({ status: 'signedOut', token: null });
    expect(secureStoreMap().size).toBe(0);
    expect(client.getQueryData(['wardrobe'])).toBeUndefined();
    expect(client.getQueryData(ME_QUERY_KEY)).toBeUndefined();
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
    expect(cleaner).toHaveBeenCalledTimes(1);
  });

  it('çıkış sunucuya jetonla POST /auth/logout gönderir', async () => {
    const client = createQueryClientForTest();
    await seedCachedUser(client, USER_A, TOKEN_A);
    const { requests } = mockFetch(() => new Response(null, { status: 204 }));
    const { serverLogout } = await signOut(client);
    await serverLogout;
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toMatch(/\/api\/v1\/auth\/logout$/);
    expect(requests[0]?.method).toBe('POST');
    expect(requests[0]?.headers.Authorization).toBe(`Bearer ${TOKEN_A}`);
  });

  it('sunucu yanıt vermese de çıkış hemen tamamlanır; istek süre sınırıyla biter', async () => {
    jest.useFakeTimers();
    try {
      const client = createQueryClientForTest();
      await seedCachedUser(client, USER_A, TOKEN_A);
      let aborted = false;
      mockFetch(
        (request) =>
          new Promise<Response>((_resolve, reject) => {
            request.signal?.addEventListener('abort', () => {
              aborted = true;
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }),
      );
      const { serverLogout } = await signOut(client);
      // Yerel temizlik sunucuyu beklemeden bitti.
      expect(getSessionState()).toEqual({ status: 'signedOut', token: null });
      expect(await readCacheOwner()).toBeNull();
      await jest.advanceTimersByTimeAsync(LOGOUT_TIMEOUT_MS);
      await expect(serverLogout).resolves.toBeUndefined();
      expect(aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});
