// Çok sayfalı yenileme (aşağı çekme, odaklanma, bayat işaretleme) uzun süre yarıda kalıp sürerse eski
// 1. sayfa "şimdi alındı" sayılmaz (A19 Ö-2). TanStack, yeniden denemede önceki sayfaları saklar.
import {
  InfiniteQueryObserver,
  focusManager,
  onlineManager,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { NetworkError } from '../src/api/errors';
import { createQueryClient } from '../src/query/queryClient';

interface Page {
  name: string;
  next: string | null;
}
interface Call {
  cursor: string | null;
  ok: (name: string, next: string | null) => Promise<void>;
  fail: () => Promise<void>;
}

const KEY = ['liste'];
const START = Date.parse('2026-12-01T09:00:00.000Z');
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

let client: QueryClient;
let calls: Call[];
let unsubscribe: () => void;

const settle = () => jest.advanceTimersByTimeAsync(1);

beforeEach(() => {
  jest.useFakeTimers({ now: START });
  calls = [];
  client = createQueryClient();
  client.mount();
});
afterEach(() => {
  unsubscribe();
  client.unmount();
  client.clear();
  onlineManager.setOnline(true);
  focusManager.setFocused(undefined);
  jest.useRealTimers();
});

/** Ekranda açık, 1 saat önce alınmış liste. */
function open(pages: Page[]) {
  client.setQueryData<InfiniteData<Page>>(
    KEY,
    { pages, pageParams: [null, ...pages.slice(1).map((_, n) => `c${n + 2}`)] },
    { updatedAt: START - 60 * MINUTE },
  );
  const observer = new InfiniteQueryObserver(client, {
    queryKey: KEY,
    queryFn: ({ pageParam }) =>
      new Promise<Page>((resolve, reject) => {
        calls.push({
          cursor: pageParam,
          ok: async (name, next) => {
            resolve({ name, next });
            await settle();
          },
          fail: async () => {
            reject(new NetworkError());
            await settle();
          },
        });
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page) => last.next,
    refetchOnMount: false,
    retryDelay: 0,
  });
  unsubscribe = observer.subscribe(() => undefined);
  return observer;
}
const TWO: Page[] = [
  { name: 'eski-1', next: 'c2' },
  { name: 'eski-2', next: null },
];

const state = () => client.getQueryState<InfiniteData<Page>>(KEY)!;
const names = () => state().data?.pages.map((page) => page.name);
const cursors = () => calls.map((call) => call.cursor);

it.each([
  ['bağlantı kesilip', (on: boolean) => onlineManager.setOnline(on)],
  ['uygulama arka plana geçip', (on: boolean) => focusManager.setFocused(on)],
])('%s 2 gün sonra sürerse eski sayfanın zamanı kalır, liste yenilenir', async (_, setActive) => {
  const observer = open(TWO);
  void observer.refetch();
  await calls[0]!.ok('1. gün', 'c2');
  setActive(false);
  await calls[1]!.fail();
  await settle();
  expect(state().fetchStatus).toBe('paused');

  jest.setSystemTime(START + 2 * DAY);
  setActive(true);
  await settle();
  // Kütüphane 1. sayfayı yeniden istemez.
  expect(cursors()).toEqual([null, 'c2', 'c2']);
  await calls[2]!.ok('3. gün', null);
  expect(names()).toEqual(['1. gün', '3. gün']);
  expect(state().dataUpdatedAt).toBe(START);
  expect(cursors()).toEqual([null, 'c2', 'c2', null]);

  await calls[3]!.ok('yeni-1', 'c2');
  await calls[4]!.ok('yeni-2', null);
  expect(names()).toEqual(['yeni-1', 'yeni-2']);
  expect(state().dataUpdatedAt).toBeGreaterThan(START + 2 * DAY);
  expect(state().isInvalidated).toBe(false);
  expect(calls).toHaveLength(5);
});

it('duraklama olmadan (telefon uyudu) geç biten yenileme de yeni sayılmaz', async () => {
  void open(TWO).refetch();
  await calls[0]!.ok('1. gün', 'c2');
  jest.setSystemTime(START + 2 * DAY);
  await calls[1]!.ok('3. gün', null);
  expect(state()).toMatchObject({ dataUpdatedAt: START, isInvalidated: true });
  expect(cursors()).toEqual([null, 'c2', null]);
});

it('yeniden yenileme de yavaşsa sonsuz döngü olmaz: liste bayat kalır', async () => {
  void open(TWO).refetch();
  await calls[0]!.ok('a1', 'c2');
  jest.setSystemTime(START + 10 * MINUTE);
  await calls[1]!.ok('a2', null);
  await calls[2]!.ok('b1', 'c2');
  jest.setSystemTime(START + 20 * MINUTE);
  await calls[3]!.ok('b2', null);
  await settle();
  expect(calls).toHaveLength(4);
  expect(names()).toEqual(['b1', 'b2']);
  expect(state().isInvalidated).toBe(true);
  expect(state().dataUpdatedAt).toBeLessThan(START + 11 * MINUTE);
});

it('bağlantısızken başlatılan yenileme bağlantı gelince baştan okunur ve yeni sayılır', async () => {
  onlineManager.setOnline(false);
  void open(TWO).refetch();
  await settle();
  expect(calls).toHaveLength(0);
  jest.setSystemTime(START + 2 * DAY);
  onlineManager.setOnline(true);
  await settle();
  await calls[0]!.ok('yeni-1', 'c2');
  await calls[1]!.ok('yeni-2', null);
  expect(calls).toHaveLength(2);
  expect(state().dataUpdatedAt).toBeGreaterThanOrEqual(START + 2 * DAY);
  expect(state().isInvalidated).toBe(false);
});

it('kısa süren yenileme etkilenmez', async () => {
  const observer = open(TWO);
  void observer.refetch();
  await calls[0]!.ok('a1', 'c2');
  await calls[1]!.ok('a2', null);
  expect(calls).toHaveLength(2);
  expect(state().dataUpdatedAt).toBeGreaterThanOrEqual(START);
  expect(state().isInvalidated).toBe(false);
});
