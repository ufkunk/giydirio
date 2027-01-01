// Kalıcı önbelleğin sahibine bağlılığı, gerçek TanStack kalıcılık akışıyla
// (persistQueryClientSubscribe / persistQueryClientRestore / PersistQueryClientProvider) ve
// uygulamanın gerçek persister'ı (queryPersister, AsyncStorage) ile. Kugisaki M1 bulgu 1:
// gecikmeli (throttle'lı) yazma, temizlikten sonra önceki kullanıcının verisini diske yazmamalı.
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  QueryClientProvider,
  dehydrate,
  onlineManager,
  useIsRestoring,
  useQuery,
  type QueryClient,
} from '@tanstack/react-query';
import {
  PersistQueryClientProvider,
  persistQueryClientRestore,
  persistQueryClientSubscribe,
} from '@tanstack/react-query-persist-client';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { Text } from 'react-native';
import type { Me, Share } from '@kombin/contract';
import { signOut } from '../src/api/auth';
import { ApiError, NetworkError } from '../src/api/errors';
import { MODERATION_KEYS } from '../src/moderation/moderatorApi';
import { setCasesFlash, takeCasesFlash } from '../src/moderation/moderatorState';
import { FUTURE_TOLERANCE_MS, createOwnedPersister } from '../src/query/persister';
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
import { SHARE_KEYS } from '../src/share/api';
import { useLikeActions } from '../src/share/hooks';
import { WARDROBE_KEYS } from '../src/wardrobe/api';
import { useWardrobeItem } from '../src/wardrobe/hooks';
import { jsonResponse, mockFetch, secureStoreMap } from './helpers';
import { makeItem } from './wardrobeFixtures';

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
    const stale = createOwnedPersister({
      storage: AsyncStorage,
      key: QUERY_CACHE_STORAGE_KEY,
      maxAgeMs: PERSIST_MAX_AGE_MS,
    });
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

  describe('en çok 7 gün, sorgu başına (A18 K2)', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const START = Date.parse('2026-12-01T09:00:00.000Z');
    const onDisk = async () => (await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)) ?? '';

    /** Uygulamanın bir açılışı: geri yükle, `session` çalışsın, bekleyen yazmayı yap, kapan. */
    async function openApp(session: (client: QueryClient) => void | Promise<void>): Promise<void> {
      const client = newClient();
      await restoreInto(client);
      const unsubscribe = persistQueryClientSubscribe({
        queryClient: client,
        persister: queryPersister,
        buster: PERSIST_BUSTER,
        dehydrateOptions: PERSIST_DEHYDRATE_OPTIONS,
      });
      await session(client);
      await queryPersister.flush();
      unsubscribe();
      client.clear();
    }

    beforeEach(() => {
      jest.useFakeTimers({ now: START });
      queryPersister.setOwner(USER_A);
    });

    it('6 günde bir açılıp yenilenmeyen sorgu 7 günden sonra diskte kalmaz, taze sorgu kalır', async () => {
      await openApp((client) => {
        client.setQueryData(['wardrobe'], ['eski-parça']);
      });

      // 6. gün: hâlâ kullanılabilir (çevrimdışı); başka bir sorgu yazmayı tetikler.
      jest.setSystemTime(START + 6 * DAY);
      await openApp((client) => {
        expect(client.getQueryData(['wardrobe'])).toEqual(['eski-parça']);
        client.setQueryData(['meta'], 'taze-meta');
      });
      expect(await onDisk()).toContain('eski-parça');

      // 12. gün: son yazma 6 gün önce ama veri 12 günlük. Hiç yazma olmasa da diskten silinir.
      jest.setSystemTime(START + 12 * DAY);
      await openApp((client) => {
        expect(client.getQueryData(['wardrobe'])).toBeUndefined();
        expect(client.getQueryData(['meta'])).toBe('taze-meta');
      });
      expect(await onDisk()).not.toContain('eski-parça');
      expect(await onDisk()).toContain('taze-meta');
    });

    it('uygulama açıkken süresi geçen sorgu diske yazılmaz, bellekte kalır', async () => {
      await openApp((client) => {
        client.setQueryData(['wardrobe'], ['eski-parça'], { updatedAt: START - 7 * DAY - 1 });
        client.setQueryData(['profile'], 'sınırdaki', { updatedAt: START - 7 * DAY });
        client.setQueryData(['meta'], 'taze-meta');
        expect(client.getQueryData(['wardrobe'])).toEqual(['eski-parça']);
      });
      expect(await onDisk()).not.toContain('eski-parça');
      expect(await onDisk()).toContain('sınırdaki');
      expect(await onDisk()).toContain('taze-meta');
    });

    describe('yenilemesi hata veren sorgu', () => {
      const failRefresh = async (client: QueryClient, error: Error) => {
        await client
          .fetchQuery({
            queryKey: ['wardrobe'],
            queryFn: () => Promise.reject(error),
            retry: false,
          })
          .catch(() => undefined);
        expect(client.getQueryState(['wardrobe'])?.status).toBe('error');
      };
      const apiError = (status: number) =>
        new ApiError({ status, code: 'X', message: 'sunucu-hata-metni' });

      it.each([
        ['bağlantı hatası', new NetworkError()],
        ['5xx', apiError(503)],
        ['429', apiError(429)],
      ])('%s: son veri diskte kalır, hatasız ve bayat açılır, ömrü uzamaz', async (_, error) => {
        await openApp((client) => {
          client.setQueryData(['wardrobe'], ['son-hâl']);
        });
        jest.setSystemTime(START + 6 * DAY);
        await openApp((client) => failRefresh(client, error));
        expect(await onDisk()).toContain('son-hâl');
        expect(await onDisk()).not.toContain('sunucu-hata-metni');
        await openApp((client) => {
          expect(client.getQueryState(['wardrobe'])).toMatchObject({
            data: ['son-hâl'],
            status: 'success',
            error: null,
            isInvalidated: true,
            dataUpdatedAt: START,
          });
        });
        jest.setSystemTime(START + 7 * DAY + 1);
        await openApp((client) => {
          expect(client.getQueryData(['wardrobe'])).toBeUndefined();
        });
        expect(await onDisk()).not.toContain('son-hâl');
      });

      it('sunucu "yok / yetkin yok" derse (403, 404) veri diskte kalmaz', async () => {
        for (const status of [403, 404]) {
          await openApp(async (client) => {
            client.setQueryData(['wardrobe'], ['son-hâl']);
            await queryPersister.flush();
            expect(await onDisk()).toContain('son-hâl');
            await failRefresh(client, apiError(status));
          });
          expect(await onDisk()).not.toContain('son-hâl');
        }
      });
    });

    it('eleme sonrası yeniden yazma başarısızsa kayıt silinir', async () => {
      await openApp((client) => {
        client.setQueryData(['wardrobe'], ['eski-parça']);
      });
      jest.setSystemTime(START + 6 * DAY);
      await openApp((client) => {
        client.setQueryData(['meta'], 'taze-meta');
      });
      jest.setSystemTime(START + 12 * DAY);
      jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('disk dolu'));
      const client = newClient();
      await restoreInto(client);
      expect(client.getQueryData(['meta'])).toBe('taze-meta');
      expect(await onDisk()).toBe('');
    });

    it.each([
      ['bağlantısız', () => Promise.reject(new TypeError('Network request failed')), false],
      ['başarılı', () => jsonResponse(200, { liked: true, likeCount: 4 }), true],
    ])(
      '6. günde %s beğeni akışın ömrünü uzatmaz: 12. günde diskte yok',
      async (_, reply, liked) => {
        const share = {
          id: 'share-1',
          author: { id: USER_B },
          caption: 'eski-paylaşım',
          likeCount: 3,
          likedByMe: false,
        } as unknown as Share;
        type Feed = { pages: { items: Share[] }[] };
        resetSessionForTests({ status: 'signedIn', token: 'A'.repeat(43) });
        await openApp((client) => {
          client.setQueryData(SHARE_KEYS.feed, {
            pages: [{ items: [share], nextCursor: null, emptyReason: null }],
            pageParams: [null],
          });
        });

        jest.setSystemTime(START + 6 * DAY);
        const realFetch = global.fetch;
        const { requests } = mockFetch(reply);
        try {
          await openApp(async (client) => {
            const hook = await renderHook(() => useLikeActions(), {
              wrapper: ({ children }: { children: ReactNode }) => (
                <QueryClientProvider client={client}>{children}</QueryClientProvider>
              ),
            });
            await act(async () => {
              hook.result.current.toggle(share);
              await jest.advanceTimersByTimeAsync(0);
            });
            expect(requests).toHaveLength(1);
            const row = client.getQueryData<Feed>(SHARE_KEYS.feed)?.pages[0]?.items[0];
            expect(row).toMatchObject({ likedByMe: liked, likeCount: liked ? 4 : 3 });
            expect(hook.result.current.errors.get(share.id)?.kind).toBe(
              liked ? undefined : 'offline',
            );
            await hook.unmount();
          });
        } finally {
          global.fetch = realFetch;
        }
        expect(await onDisk()).toContain('eski-paylaşım');

        jest.setSystemTime(START + 12 * DAY);
        await openApp((client) => {
          expect(client.getQueryData(SHARE_KEYS.feed)).toBeUndefined();
        });
        expect(await onDisk()).not.toContain('eski-paylaşım');
      },
    );

    it('geleceğe tarihli veri yazarken ve geri yüklerken elenir; küçük saat farkı kalır', async () => {
      // Telefonun saati 30 gün ileriyken alınmış veri.
      jest.setSystemTime(START + 30 * DAY);
      await openApp((client) => {
        client.setQueryData(['wardrobe'], ['ileri-tarihli']);
      });
      expect(await onDisk()).toContain('ileri-tarihli');

      // Saat düzeltildi.
      jest.setSystemTime(START);
      await openApp((client) => {
        expect(client.getQueryData(['wardrobe'])).toBeUndefined();
      });
      expect(await onDisk()).not.toContain('ileri-tarihli');

      await openApp((client) => {
        client.setQueryData(['a'], 'payda', { updatedAt: START + FUTURE_TOLERANCE_MS });
        client.setQueryData(['b'], 'pay-dışı', { updatedAt: START + FUTURE_TOLERANCE_MS + 1 });
      });
      expect(await onDisk()).toContain('payda');
      expect(await onDisk()).not.toContain('pay-dışı');
    });

    it('listeden açılan ayrıntı diske yazılmaz, yeniden açılışta çevrimdışı listeden dolar', async () => {
      const item = makeItem(1);
      const list = WARDROBE_KEYS.list({} as never);
      function Detail() {
        const { data } = useWardrobeItem(item.id);
        return <Text>{data ? `parça ${data.id}` : 'boş'}</Text>;
      }
      const openDetail = async (client: QueryClient) => {
        const view = await render(
          <QueryClientProvider client={client}>
            <Detail />
          </QueryClientProvider>,
        );
        expect(screen.getByText(`parça ${item.id}`)).toBeTruthy();
        expect(client.getQueryState(WARDROBE_KEYS.item(item.id))?.dataUpdatedAt).toBe(0);
        await view.unmount();
      };
      const diskKeys = async () => {
        const record = JSON.parse(await onDisk()) as {
          client: { clientState: { queries: { queryKey: unknown[] }[] } };
        };
        return record.client.clientState.queries.map((query) => query.queryKey);
      };

      onlineManager.setOnline(false);
      try {
        await openApp(async (client) => {
          client.setQueryData(list, {
            pages: [{ items: [item], nextCursor: null }],
            pageParams: [null],
          });
          await openDetail(client);
        });
        expect(await diskKeys()).toEqual([list]);

        jest.setSystemTime(START + 6 * DAY);
        await openApp(async (client) => {
          expect(client.getQueryData(WARDROBE_KEYS.item(item.id))).toBeUndefined();
          await openDetail(client);
        });
        expect(await diskKeys()).toEqual([list]);
      } finally {
        onlineManager.setOnline(true);
      }
    });
  });

  describe('geri yükleme sürerken temizlik (kuşak değişti)', () => {
    const DAY = 24 * 60 * 60 * 1000;

    /** Biri süresi geçmiş iki sorguluk kayıt; okuma ve yazma istenirse `gate` açılana dek bekler. */
    function setup(slow: 'getItem' | 'setItem') {
      const source = newClient();
      source.setQueryData(['wardrobe'], ['eski'], { updatedAt: Date.now() - 8 * DAY });
      source.setQueryData(['meta'], 'taze');
      let disk: string | null = JSON.stringify({
        owner: USER_A,
        client: { buster: PERSIST_BUSTER, timestamp: Date.now(), clientState: dehydrate(source) },
      });
      let open: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (open = resolve));
      const storage = {
        getItem: jest.fn(async () => {
          const value = disk;
          if (slow === 'getItem') await gate;
          return value;
        }),
        setItem: jest.fn(async (_key: string, value: string) => {
          disk = value;
          if (slow === 'setItem') await gate;
        }),
        removeItem: jest.fn(() => {
          disk = null;
          return Promise.resolve();
        }),
      };
      const persister = createOwnedPersister({ storage, key: 'k', maxAgeMs: 7 * DAY });
      persister.setOwner(USER_A);
      return {
        persister,
        storage,
        open,
        read: () => disk,
        write: (value: string) => {
          disk = value;
        },
      };
    }

    it('eleme sonrası yazma beklenirken temizlenirse eski veri dönmez', async () => {
      const { persister, storage, open, read } = setup('setItem');
      const restoring = persister.restoreClient();
      while (storage.setItem.mock.calls.length === 0) await Promise.resolve();
      await persister.removeClient();
      persister.setOwner(USER_A); // aynı kişi yeniden girse bile
      open();
      expect(await restoring).toBeUndefined();
      expect(read()).toBeNull();
    });

    it('okuma beklenirken temizlenirse veri dönmez, yeni kayda dokunulmaz', async () => {
      const { persister, storage, open, read, write } = setup('getItem');
      const restoring = persister.restoreClient();
      await persister.removeClient();
      persister.setOwner(USER_B);
      write('B-kaydı');
      open();
      expect(await restoring).toBeUndefined();
      expect(read()).toBe('B-kaydı');
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(storage.removeItem).toHaveBeenCalledTimes(1);
    });

    it('temizlik yoksa kalan sorgu döner', async () => {
      const { persister, open } = setup('setItem');
      open();
      const restored = await persister.restoreClient();
      expect(restored?.clientState.queries.map((query) => query.queryKey)).toEqual([['meta']]);
    });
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
