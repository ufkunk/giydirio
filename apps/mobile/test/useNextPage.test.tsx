// Sonraki sayfa süren yenilemeyi iptal etmez, eski sayfaların zamanını yenilemez (A18 Ö-1).
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
  useInfiniteQuery,
  type InfiniteData,
} from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { ApiError } from '../src/api/errors';
import { cancelRefresh, patchQueryData } from '../src/query/patchCache';
import { LIST_FRESH_MS } from '../src/query/pagedRefresh';
import { useNextPage } from '../src/query/useNextPage';
import { resetSessionForTests } from '../src/session/session';

interface Page {
  items: string[];
  next: string | null;
}
interface Call {
  key: string;
  cursor: string | null;
  signal: AbortSignal;
  ok: (page: Page) => Promise<void>;
  fail: (error?: Error) => Promise<void>;
}

const KEY = 'liste';
const DAY = 24 * 60 * 60 * 1000;
let client: QueryClient;
let calls: Call[];

beforeEach(() => {
  calls = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  resetSessionForTests({ status: 'signedIn', token: 'A'.repeat(43) });
});
afterEach(() => {
  jest.restoreAllMocks();
  onlineManager.setOnline(true);
  focusManager.setFocused(undefined);
  client.clear();
  resetSessionForTests({ status: 'signedOut', token: null });
});

const tick = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 5)));
const page = (name: string, next: string | null): Page => ({ items: [name], next });

function useList({ name, enabled }: { name: string; enabled: boolean }) {
  const query = useInfiniteQuery({
    queryKey: [name],
    queryFn: ({ pageParam, signal }) =>
      new Promise<Page>((resolve, reject) => {
        calls.push({
          key: name,
          cursor: pageParam,
          signal,
          ok: async (value) => {
            resolve(value);
            await tick();
          },
          fail: async (error = new Error('hata')) => {
            reject(error);
            await tick();
          },
        });
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    enabled,
  });
  return { query, more: useNextPage([name], query) };
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

/** Önbellekte (diskten gelmiş gibi) tek sayfalık liste; açılış yenilemesi `calls[0]`'dır. */
async function openCached(age: number, enabled = true) {
  const updatedAt = Date.now() - age;
  client.setQueryData(
    [KEY],
    { pages: [page('eski', 'c2')], pageParams: [null] },
    {
      updatedAt,
    },
  );
  const view = await renderHook(useList, { wrapper, initialProps: { name: KEY, enabled } });
  await tick();
  return { view, updatedAt };
}

/** Sunucudan yeni gelmiş liste. */
async function openFresh() {
  const opened = await openCached(DAY);
  await calls[0]!.ok(page('yeni', 'c2'));
  return opened.view;
}

const state = () => client.getQueryState<InfiniteData<Page>>([KEY])!;
const names = () => state().data?.pages.flatMap((p) => p.items);
const cursors = () => calls.map((call) => call.cursor);

it('normal sayfalama: yenileme yapılmaz, yalnız sonraki sayfa istenir', async () => {
  const view = await openFresh();
  await act(async () => view.result.current.more.onEndReached());
  expect(cursors()).toEqual([null, 'c2']);
  expect(view.result.current.more.loading).toBe(true);
  await calls[1]!.ok(page('iki', null));
  expect(names()).toEqual(['yeni', 'iki']);
  expect(view.result.current.more).toMatchObject({ loading: false, error: null });
  await act(async () => view.result.current.more.onEndReached());
  expect(calls).toHaveLength(2);
});

it('çift tetikleme tek istek olur (sayfa ve yenileme beklenirken)', async () => {
  const { view } = await openCached(DAY);
  await act(async () => {
    view.result.current.more.onEndReached();
    view.result.current.more.onEndReached();
  });
  await act(async () => view.result.current.more.onEndReached());
  expect(cursors()).toEqual([null]);
  await calls[0]!.ok(page('yeni', 'c2'));
  await act(async () => view.result.current.more.onEndReached());
  expect(cursors()).toEqual([null, 'c2']);
});

it('soğuk açılış: süren yenileme iptal edilmez, bitince sonraki sayfa kendiliğinden istenir', async () => {
  const { view, updatedAt } = await openCached(6 * DAY);
  await act(async () => view.result.current.more.onEndReached());
  expect(cursors()).toEqual([null]);
  expect(calls[0]!.signal.aborted).toBe(false);
  expect(view.result.current.more.loading).toBe(true);
  expect(state().dataUpdatedAt).toBe(updatedAt);
  await calls[0]!.ok(page('yeni', 'c2'));
  expect(cursors()).toEqual([null, 'c2']);
  await calls[1]!.ok(page('iki', null));
  expect(names()).toEqual(['yeni', 'iki']);
});

it('beklenen yenileme hata verirse sayfa istenmez, zaman değişmez; "Tekrar dene" önce yeniler', async () => {
  const { view, updatedAt } = await openCached(6 * DAY);
  await act(async () => view.result.current.more.onEndReached());
  await calls[0]!.fail();
  expect(cursors()).toEqual([null]);
  expect(view.result.current.more.loading).toBe(false);
  expect(view.result.current.more.error).toBeInstanceOf(Error);
  // Hata görünürken liste sonu kendiliğinden yinelemez.
  await act(async () => view.result.current.more.onEndReached());
  expect(calls).toHaveLength(1);
  expect(state()).toMatchObject({ dataUpdatedAt: updatedAt, isInvalidated: true });

  await act(async () => view.result.current.more.retry());
  expect(cursors()).toEqual([null, null]);
  await calls[1]!.ok(page('yeni', 'c2'));
  expect(cursors()).toEqual([null, null, 'c2']);
  await calls[2]!.ok(page('iki', null));
  expect(names()).toEqual(['yeni', 'iki']);
  expect(view.result.current.more.error).toBeNull();
});

it('daha önce başarısız olmuş yenileme: sona inince önce yenilenir, yine olmazsa sayfa istenmez', async () => {
  const { view, updatedAt } = await openCached(1000);
  await calls[0]!.fail();
  expect(view.result.current.more.error).toBeNull();
  await act(async () => view.result.current.more.onEndReached());
  expect(cursors()).toEqual([null, null]);
  await calls[1]!.fail();
  expect(cursors()).toEqual([null, null]);
  expect(state().dataUpdatedAt).toBe(updatedAt);
  expect(view.result.current.more.error).toBeInstanceOf(Error);
});

it('hatadan sonra liste kendiliğinden yenilenirse yarım kalan sayfa istenir', async () => {
  const { view } = await openCached(DAY);
  await act(async () => view.result.current.more.onEndReached());
  await calls[0]!.fail();
  await act(async () => void view.result.current.query.refetch());
  await calls[1]!.ok(page('yeni', 'c2'));
  expect(cursors()).toEqual([null, null, 'c2']);
});

it('bayat liste (işaretli ya da süresi geçmiş) sayfadan önce yenilenir', async () => {
  const view = await openFresh();
  await act(async () => client.invalidateQueries({ queryKey: [KEY], refetchType: 'none' }));
  await act(async () => view.result.current.more.onEndReached());
  expect(cursors()).toEqual([null, null]);
  await calls[1]!.ok(page('daha yeni', 'c2'));
  await calls[2]!.ok(page('iki', 'c3'));
  expect(names()).toEqual(['daha yeni', 'iki']);

  await act(
    async () =>
      void client.setQueryData([KEY], state().data, { updatedAt: Date.now() - LIST_FRESH_MS - 1 }),
  );
  await act(async () => view.result.current.more.onEndReached());
  expect(cursors().slice(3)).toEqual([null]);
});

it('sonraki sayfa hatası: "Tekrar dene" yalnız o sayfayı ister', async () => {
  const view = await openFresh();
  await act(async () => view.result.current.more.onEndReached());
  await calls[1]!.fail();
  expect(view.result.current.more.error).toBeInstanceOf(Error);
  await act(async () => view.result.current.more.onEndReached());
  expect(calls).toHaveLength(2);
  await act(async () => view.result.current.more.retry());
  expect(cursors()).toEqual([null, 'c2', 'c2']);
});

it('yenileme sayfa isteğini iptal ederse sayfa yenilemeden sonra yeniden istenir', async () => {
  const view = await openFresh();
  await act(async () => view.result.current.more.onEndReached());
  await act(async () => void client.invalidateQueries({ queryKey: [KEY] }));
  await tick();
  expect(calls[1]!.signal.aborted).toBe(true);
  expect(cursors()).toEqual([null, 'c2', null]);
  await calls[2]!.ok(page('daha yeni', 'c2'));
  expect(cursors()).toEqual([null, 'c2', null, 'c2']);
  await calls[3]!.ok(page('iki', null));
  expect(names()).toEqual(['daha yeni', 'iki']);
});

it('kapalı sorgu (enabled: false) açılıp yenilenene kadar sayfa istenmez', async () => {
  const { view } = await openCached(1000, false);
  await act(async () => view.result.current.more.onEndReached());
  expect(calls).toHaveLength(0);
  await view.rerender({ name: KEY, enabled: true });
  await tick();
  expect(cursors()).toEqual([null]);
  await calls[0]!.ok(page('yeni', 'c2'));
  expect(cursors()).toEqual([null, 'c2']);
});

it('ekran kapanınca ve anahtar değişince bekleyen sayfa istenmez', async () => {
  const { view } = await openCached(DAY);
  await act(async () => view.result.current.more.onEndReached());
  await view.rerender({ name: 'baska', enabled: true });
  await tick();
  expect(calls.map((call) => [call.key, call.cursor])).toEqual([
    [KEY, null],
    ['baska', null],
  ]);
  await calls[1]!.ok(page('b', 'b2'));
  expect(calls).toHaveLength(2);

  await act(async () => void client.invalidateQueries({ queryKey: ['baska'] }));
  await act(async () => view.result.current.more.onEndReached());
  await view.unmount();
  await tick();
  expect(calls).toHaveLength(3);
});

it('kullanıcı değişince (ekran hâlâ açıkken) bekleyen istek yürümez', async () => {
  const { view } = await openCached(DAY);
  await act(async () => view.result.current.more.onEndReached());
  resetSessionForTests({ status: 'signedIn', token: 'B'.repeat(43) });
  await act(async () => client.cancelQueries());
  await tick();
  expect(cursors()).toEqual([null]);
  await waitFor(() => expect(view.result.current.more.loading).toBe(false));
});

// ---------- Bağlantı / arka plan ----------

const MINUTE = 60 * 1000;

async function setOnline(online: boolean) {
  await act(async () => onlineManager.setOnline(online));
  await tick();
}

/** Saati ileri alır (telefon bu arada uyudu). */
function skip(ms: number) {
  const now = Date.now.bind(Date);
  jest.spyOn(Date, 'now').mockImplementation(() => now() + ms);
}

/** 4 dakika önce alınmış, sonraki sayfası olan liste. */
async function openAged() {
  const view = await openFresh();
  const updatedAt = Date.now() - 4 * MINUTE;
  await act(async () => void client.setQueryData([KEY], state().data, { updatedAt }));
  calls.length = 0;
  return { view, updatedAt };
}

it('bağlantı yokken sayfa istenmez; 2 gün sonra bağlantı gelince önce liste yenilenir', async () => {
  const { view, updatedAt } = await openAged();
  await setOnline(false);
  await act(async () => view.result.current.more.onEndReached());
  await tick();
  expect(state().fetchStatus).toBe('idle');
  expect(view.result.current.more).toMatchObject({ loading: false, error: null });
  skip(2 * DAY);
  await setOnline(true);
  expect(cursors()).toEqual([null]);
  expect(state().dataUpdatedAt).toBe(updatedAt);
  await calls[0]!.ok(page('daha yeni', 'c2'));
  expect(cursors()).toEqual([null, 'c2']);
  await calls[1]!.ok(page('iki', null));
  expect(names()).toEqual(['daha yeni', 'iki']);
});

it('bağlantı beklerken ekran kapanırsa bağlantı gelince istek yapılmaz', async () => {
  const { view, updatedAt } = await openAged();
  await setOnline(false);
  await act(async () => view.result.current.more.onEndReached());
  await view.unmount();
  skip(2 * DAY);
  await setOnline(true);
  expect(calls).toHaveLength(0);
  expect(state()).toMatchObject({ dataUpdatedAt: updatedAt, fetchStatus: 'idle' });
});

describe('yeniden denemeler arasında duraklama', () => {
  beforeEach(() => {
    client.setDefaultOptions({ queries: { retry: 2, retryDelay: 0, gcTime: Infinity } });
  });

  it.each([
    ['bağlantı kesilince', (on: boolean) => onlineManager.setOnline(on)],
    ['uygulama arka plana geçince', (on: boolean) => focusManager.setFocused(on)],
  ])('%s sayfa isteği bırakılır, dönünce önce liste yenilenir', async (_name, setActive) => {
    const { view, updatedAt } = await openAged();
    await act(async () => view.result.current.more.onEndReached());
    expect(cursors()).toEqual(['c2']);
    await act(async () => setActive(false));
    await calls[0]!.fail();
    await tick();
    expect(calls).toHaveLength(1);
    expect(state()).toMatchObject({ fetchStatus: 'idle', dataUpdatedAt: updatedAt });
    skip(2 * DAY);
    await act(async () => setActive(true));
    await tick();
    expect(cursors()).toEqual(['c2', null]);
    await calls[1]!.ok(page('daha yeni', 'c3'));
    expect(cursors()).toEqual(['c2', null, 'c3']);
  });

  it('duraklamışken ekran kapanırsa istek sürmez', async () => {
    const { view, updatedAt } = await openAged();
    await act(async () => view.result.current.more.onEndReached());
    await setOnline(false);
    await calls[0]!.fail();
    await view.unmount();
    skip(2 * DAY);
    await setOnline(true);
    expect(calls).toHaveLength(1);
    expect(state().dataUpdatedAt).toBe(updatedAt);
  });
});

it('sayfa yanıtı çok geç gelirse liste yeni sayılmaz, hemen yenilenir', async () => {
  const { view, updatedAt } = await openAged();
  await act(async () => view.result.current.more.onEndReached());
  skip(2 * DAY);
  await calls[0]!.ok(page('iki', 'c3'));
  expect(state().dataUpdatedAt).toBe(updatedAt);
  expect(names()).toEqual(['yeni', 'iki']);
  expect(cursors()).toEqual(['c2', null]);
  await calls[1]!.ok(page('daha yeni', 'c2'));
  await calls[2]!.ok(page('daha yeni iki', 'c3'));
  // Sayfa zaten eklendi; bir sonraki kendiliğinden istenmez.
  expect(cursors()).toEqual(['c2', null, 'c2']);
  expect(names()).toEqual(['daha yeni', 'daha yeni iki']);
  expect(view.result.current.more).toMatchObject({ loading: false, error: null });
});

// ---------- Geçersiz imleç, yarıda kesilen istekler ----------

const invalidCursor = () =>
  new ApiError({ status: 400, code: 'INVALID_CURSOR', message: 'Liste yenilenmeli.' });

it('INVALID_CURSOR: "Tekrar dene" aynı imleci istemez, liste baştan yenilenir', async () => {
  const view = await openFresh();
  await act(async () => view.result.current.more.onEndReached());
  await calls[1]!.fail(invalidCursor());
  expect(view.result.current.more.error).toBeInstanceOf(ApiError);
  expect(calls).toHaveLength(2);
  await act(async () => view.result.current.more.retry());
  expect(cursors()).toEqual([null, 'c2', null]);
  // Yenileme de geçersiz imleç alırsa hata ve düğme yine görünür.
  await calls[2]!.fail(invalidCursor());
  expect(view.result.current.more.error).toBeInstanceOf(ApiError);
  await act(async () => view.result.current.more.retry());
  await calls[3]!.ok(page('daha yeni', 'd2'));
  expect(cursors()).toEqual([null, 'c2', null, null, 'd2']);
  await calls[4]!.ok(page('iki', null));
  expect(names()).toEqual(['daha yeni', 'iki']);
  expect(view.result.current.more.error).toBeNull();
});

it('sayfa isteğini iptal edip satır kaldıran yazma, yeniden istenen sayfayla geri alınmaz', async () => {
  const view = await openFresh();
  await act(async () => view.result.current.more.onEndReached());
  await act(async () => {
    await cancelRefresh(client, { queryKey: [KEY] });
    patchQueryData<InfiniteData<Page>>(client, [KEY], (data) =>
      data ? { ...data, pages: data.pages.map((p) => ({ ...p, items: [] })) } : data,
    );
  });
  await tick();
  expect(cursors()).toEqual([null, 'c2', 'c2']);
  await calls[2]!.ok(page('iki', null));
  expect(names()).toEqual(['iki']);
});

it('sayfa yoldayken eldeki satırlara yazılan değişiklik sayfa gelince geri dönmez', async () => {
  const view = await openFresh();
  await act(async () => view.result.current.more.onEndReached());
  await act(async () =>
    patchQueryData<InfiniteData<Page>>(client, [KEY], (data) =>
      data
        ? {
            ...data,
            pages: data.pages.map((p) => ({ ...p, items: p.items.map((name) => `${name}*`) })),
          }
        : data,
    ),
  );
  await calls[1]!.ok(page('iki', 'c3'));
  expect(names()).toEqual(['yeni*', 'iki']);
  expect(state().data?.pageParams).toEqual([null, 'c2']);
  expect(view.result.current.more).toMatchObject({ loading: false, error: null });
  await act(async () => view.result.current.more.onEndReached());
  expect(cursors()).toEqual([null, 'c2', 'c3']);
  await calls[2]!.ok(page('üç', null));
  expect(names()).toEqual(['yeni*', 'iki', 'üç']);
});

it('yarıda kesilme hatası liste yenilenince kalkar, yarım kalan sayfa istenir', async () => {
  const view = await openFresh();
  await act(async () => view.result.current.more.onEndReached());
  for (let n = 0; n < 4; n += 1) {
    await act(async () => cancelRefresh(client, { queryKey: [KEY] }));
    await tick();
  }
  calls.length = 0;
  // Yerel yazma yenileme değildir: hata kalır.
  await act(async () =>
    patchQueryData<InfiniteData<Page>>(client, [KEY], (data) => (data ? { ...data } : data)),
  );
  await tick();
  expect(view.result.current.more.error).toBeInstanceOf(Error);
  expect(calls).toHaveLength(0);

  await act(async () => void view.result.current.query.refetch());
  await calls[0]!.ok(page('daha yeni', 'c2'));
  expect(view.result.current.more).toMatchObject({ loading: true, error: null });
  expect(cursors()).toEqual([null, 'c2']);
  await calls[1]!.ok(page('iki', null));
  expect(names()).toEqual(['daha yeni', 'iki']);
});

it('istekler hep yarıda kesilirse liste takılmaz: hata + "Tekrar dene"', async () => {
  const view = await openFresh();
  calls.length = 0;
  await act(async () => view.result.current.more.onEndReached());
  for (let n = 0; n < 4; n += 1) {
    expect(calls).toHaveLength(n + 1);
    await act(async () => cancelRefresh(client, { queryKey: [KEY] }));
    await tick();
  }
  expect(calls).toHaveLength(4);
  expect(view.result.current.more.loading).toBe(false);
  expect(view.result.current.more.error).toBeInstanceOf(Error);
  await act(async () => view.result.current.more.retry());
  expect(view.result.current.more).toMatchObject({ loading: true, error: null });
  await calls[4]!.ok(page('iki', null));
  expect(names()).toEqual(['yeni', 'iki']);
});
