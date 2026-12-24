// Kalıcı önbelleğin sahibine bağlılığı, gerçek TanStack kalıcılık akışıyla
// (persistQueryClientSubscribe / persistQueryClientRestore / PersistQueryClientProvider) ve
// uygulamanın gerçek persister'ı (queryPersister, AsyncStorage) ile. Kugisaki M1 bulgu 1:
// gecikmeli (throttle'lı) yazma, temizlikten sonra önceki kullanıcının verisini diske yazmamalı.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { dehydrate, useIsRestoring, useQuery, type QueryClient } from '@tanstack/react-query';
import {
  PersistQueryClientProvider,
  persistQueryClientRestore,
  persistQueryClientSubscribe,
} from '@tanstack/react-query-persist-client';
import { render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import type { Me } from '@kombin/contract';
import { signOut } from '../src/api/auth';
import { MODERATION_KEYS } from '../src/moderation/moderatorApi';
import { setCasesFlash, takeCasesFlash } from '../src/moderation/moderatorState';
import { createOwnedPersister } from '../src/query/persister';
import {
  PERSIST_BUSTER,
  PERSIST_DEHYDRATE_OPTIONS,
  PERSIST_MAX_AGE_MS,
  QUERY_CACHE_STORAGE_KEY,
  createQueryClient,
  queryPersister,
} from '../src/query/queryClient';
import { SECURE_KEYS } from '../src/session/secureStorage';
import { resetSessionForTests } from '../src/session/session';
import { ME_QUERY_KEY, completeSignIn, initCacheOwner } from '../src/session/userData';
import { secureStoreMap } from './helpers';

const USER_A = '0b9c1c3e-4f6a-4c55-9a33-1d2e3f4a5b6c';
const USER_B = '7d1e2f3a-4b5c-4d6e-8f70-8192a3b4c5d6';
const me = (id: string) => ({ id, username: `u_${id.slice(0, 4)}` }) as unknown as Me;

const clients: QueryClient[] = [];
function newClient(): QueryClient {
  const client = createQueryClient();
  clients.push(client);
  return client;
}

async function restoreInto(client: QueryClient): Promise<void> {
  await persistQueryClientRestore({
    queryClient: client,
    persister: queryPersister,
    buster: PERSIST_BUSTER,
    maxAge: PERSIST_MAX_AGE_MS,
  });
}

beforeEach(async () => {
  resetSessionForTests({ status: 'signedOut', token: null });
  secureStoreMap().clear();
  await queryPersister.removeClient();
  queryPersister.setOwner(null);
  await AsyncStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
  for (const client of clients.splice(0)) client.clear();
});

describe('sahibine bağlı kalıcı önbellek', () => {
  it('A bekleyen yazmadayken B girer ve uygulama hemen kapanırsa B, A verisini görmez', async () => {
    jest.useFakeTimers();
    const client = newClient();
    const unsubscribe = persistQueryClientSubscribe({
      queryClient: client,
      persister: queryPersister,
      buster: PERSIST_BUSTER,
    });

    await completeSignIn(client, { token: 'A'.repeat(43), me: me(USER_A) });
    await jest.advanceTimersByTimeAsync(2000); // A'nın Me'si diske yazıldı
    client.setQueryData(['wardrobe'], ['A-parça']); // gecikmeli yazma sırada (throttle)

    // 401 sonrası farklı kullanıcı girer; A'nın yazması henüz yapılmadı.
    await completeSignIn(client, { token: 'B'.repeat(43), me: me(USER_B) });

    // Uygulama B'nin yazması yapılmadan kapanır: diskte A verisi olmamalı.
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();

    // Zamanlayıcılar çalışır (eski A yazması düşürülmüş olmalı), sonra yeniden açılış.
    await jest.advanceTimersByTimeAsync(5000);
    unsubscribe();
    const raw = (await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)) ?? '';
    expect(raw).not.toContain('A-parça');
    expect(raw).not.toContain(USER_A);

    jest.useRealTimers();
    await initCacheOwner();
    const reopened = newClient();
    await restoreInto(reopened);
    expect(reopened.getQueryData(['wardrobe'])).toBeUndefined();
    expect(reopened.getQueryData<Me>(ME_QUERY_KEY)?.id).toBe(USER_B);
  });

  it('diske geç düşmüş başka sahipli kayıt geri yüklenmez ve silinir', async () => {
    // A'nın kaydı (ör. yarıda kalmış yazmadan) diskte; güvenli depodaki sahip B.
    const stale = createOwnedPersister({ storage: AsyncStorage, key: QUERY_CACHE_STORAGE_KEY });
    stale.setOwner(USER_A);
    const source = newClient();
    source.setQueryData(['wardrobe'], ['A-parça']);
    void stale.persistClient({
      buster: PERSIST_BUSTER,
      timestamp: Date.now(),
      clientState: dehydrate(source),
    });
    await stale.flush();
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toContain(USER_A);

    secureStoreMap().set(SECURE_KEYS.cacheOwner, USER_B);
    await initCacheOwner();
    const client = newClient();
    await restoreInto(client);
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
  });

  it('sahip yokken diske hiçbir şey yazılmaz', async () => {
    const client = newClient();
    const unsubscribe = persistQueryClientSubscribe({
      queryClient: client,
      persister: queryPersister,
      buster: PERSIST_BUSTER,
    });
    client.setQueryData(['meta'], { minAppVersion: '0.0.0' });
    await queryPersister.flush();
    unsubscribe();
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
  });

  it('moderasyon verisi (M6c) diske yazılmaz; çıkışta ve A çıkıp B girince bellekte de kalmaz', async () => {
    const SECRET = 'şikayet-açıklaması-gizli';
    const client = newClient();
    const unsubscribe = persistQueryClientSubscribe({
      queryClient: client,
      persister: queryPersister,
      buster: PERSIST_BUSTER,
      dehydrateOptions: PERSIST_DEHYDRATE_OPTIONS,
    });
    const seedModeration = () => {
      client.setQueryData(MODERATION_KEYS.cases, {
        pages: [{ items: [{ id: 'case-1', reasons: [{ reason: SECRET }] }], nextCursor: null }],
        pageParams: [null],
      });
      client.setQueryData(MODERATION_KEYS.case('case-1'), { reports: [{ description: SECRET }] });
      client.setQueryData(MODERATION_KEYS.suspended, {
        pages: [{ items: [{ username: SECRET }], nextCursor: null }],
        pageParams: [null],
      });
      setCasesFlash('Paylaşım kaldırıldı.');
    };

    // A (moderatör) girer; moderasyon verisi ve kalıcı bir sorgu bellekte.
    await completeSignIn(client, { token: 'A'.repeat(43), me: me(USER_A) });
    seedModeration();
    client.setQueryData(['wardrobe'], ['A-parça']);
    await queryPersister.flush();
    const raw = (await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)) ?? '';
    expect(raw).toContain('A-parça'); // yazma gerçekten oldu
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain('"moderation"');

    // A çıkıp B girer: A'nın moderasyon verisi ve bekleyen kısa bildirimi gider.
    await completeSignIn(client, { token: 'B'.repeat(43), me: me(USER_B) });
    expect(client.getQueryCache().findAll({ queryKey: ['moderation'] })).toHaveLength(0);
    expect(takeCasesFlash()).toBeNull();

    // B de moderatör; çıkışta hepsi silinir, diskte iz yok.
    seedModeration();
    const realFetch = global.fetch;
    global.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed'))) as never;
    try {
      await signOut(client);
    } finally {
      global.fetch = realFetch;
    }
    unsubscribe();
    expect(client.getQueryCache().findAll({ queryKey: ['moderation'] })).toHaveLength(0);
    expect(takeCasesFlash()).toBeNull();
    expect((await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)) ?? '').not.toContain(SECRET);
  });

  it('aynı sahip: PersistQueryClientProvider önbelleği geri yükler', async () => {
    secureStoreMap().set(SECURE_KEYS.cacheOwner, USER_A);
    await initCacheOwner();
    const writer = newClient();
    const unsubscribe = persistQueryClientSubscribe({
      queryClient: writer,
      persister: queryPersister,
      buster: PERSIST_BUSTER,
    });
    writer.setQueryData(['wardrobe'], ['A-parça']);
    await queryPersister.flush();
    unsubscribe();

    function Probe() {
      const restoring = useIsRestoring();
      const { data } = useQuery<string[]>({
        queryKey: ['wardrobe'],
        queryFn: () => Promise.resolve([]),
        staleTime: Infinity,
      });
      return <Text>{restoring ? 'yükleniyor' : (data?.join(',') ?? 'boş')}</Text>;
    }

    const reader = newClient();
    await render(
      <PersistQueryClientProvider
        client={reader}
        persistOptions={{
          persister: queryPersister,
          buster: PERSIST_BUSTER,
          maxAge: PERSIST_MAX_AGE_MS,
        }}
      >
        <Probe />
      </PersistQueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByText('A-parça')).toBeTruthy());
  });
});
