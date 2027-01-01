// A19 (2): liste yüklenirken yapılan beğeni ve parça düzenlemesi, yanıt gelince geri dönmez.
// Uygulamanın gerçek kancalarıyla (useFeed / useLikeActions, useWardrobeList / applyItemUpdate).
import type { Share } from '@kombin/contract';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { createQueryClient } from '../src/query/queryClient';
import { useNextPage } from '../src/query/useNextPage';
import { resetSessionForTests } from '../src/session/session';
import { SHARE_KEYS } from '../src/share/api';
import { uniqueItems, useFeed, useLikeActions } from '../src/share/hooks';
import { EMPTY_FILTER, WARDROBE_KEYS } from '../src/wardrobe/api';
import { applyItemUpdate, useWardrobeList } from '../src/wardrobe/hooks';
import { jsonResponse, mockFetch } from './helpers';
import { makeItem } from './wardrobeFixtures';

let client: QueryClient;
/** Yanıt bekleyen liste istekleri, geliş sırasıyla. */
let waiting: ((body: unknown) => Promise<void>)[];

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
/** Süre değil tur sayılır: makine doluyken tek kısa bekleme yanıt işlenmeden doluyordu. */
const tick = () =>
  act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise<void>((resolve) => setTimeout(resolve, 1));
  });

beforeEach(() => {
  resetSessionForTests({ status: 'signedIn', token: 'A'.repeat(43) });
  client = createQueryClient();
  waiting = [];
  mockFetch((request) => {
    if (request.url.endsWith('/like')) return jsonResponse(200, { liked: true, likeCount: 4 });
    return new Promise<Response>((resolve) => {
      waiting.push(async (body) => {
        resolve(jsonResponse(200, body));
        await tick();
      });
    });
  });
});

afterEach(() => {
  client.clear();
  resetSessionForTests({ status: 'signedOut', token: null });
});

describe('beğeni', () => {
  const share = (id: string, likedByMe = false) =>
    ({
      id,
      status: 'READY',
      createdAt: '2026-12-26T09:00:00.000Z',
      conditions: {},
      author: { id: 'arkadas', username: 'a', displayName: 'A' },
      items: [],
      likedByMe,
      likeCount: likedByMe ? 4 : 3,
    }) as unknown as Share;
  const page = (items: Share[], nextCursor: string | null) => ({
    items,
    nextCursor,
    emptyReason: null,
  });

  async function openFeed() {
    const view = await renderHook(
      () => {
        const feed = useFeed();
        return { feed, more: useNextPage(SHARE_KEYS.feed, feed), likes: useLikeActions() };
      },
      { wrapper },
    );
    await tick();
    await waiting.shift()!(page([share('s1')], 'c2'));
    const rows = () => uniqueItems(view.result.current.feed.data?.pages);
    const like = async () => {
      await act(async () => view.result.current.likes.toggle(rows()[0]!));
      await tick();
      expect(rows()[0]).toMatchObject({ likedByMe: true, likeCount: 4 });
    };
    return { view, rows, like };
  }

  it('sonraki sayfa yoldayken', async () => {
    const { view, rows, like } = await openFeed();
    await act(async () => view.result.current.more.onEndReached());
    await tick();
    await like();
    await waiting.shift()!(page([share('s2')], null));
    expect(rows().map((row) => row.id)).toEqual(['s1', 's2']);
    expect(rows()[0]).toMatchObject({ likedByMe: true, likeCount: 4 });
    expect(waiting).toHaveLength(0);
  });

  it('yenileme yoldayken: beğeniden önce okunmuş olabilecek yanıt kullanılmaz, liste yeniden istenir', async () => {
    const { view, rows, like } = await openFeed();
    await act(async () => void view.result.current.feed.refetch());
    await tick();
    await like();
    expect(waiting).toHaveLength(2);
    await waiting.shift()!(page([share('s1')], null));
    expect(rows()[0]).toMatchObject({ likedByMe: true, likeCount: 4 });
    await waiting.shift()!(page([share('s1', true)], null));
    expect(rows()[0]).toMatchObject({ likedByMe: true, likeCount: 4 });
    expect(waiting).toHaveLength(0);
  });

  it.each([true, false])(
    'beğeni isteği sürerken biten yenileme kalbi geri çevirmez (beğeni başarılı: %p)',
    async (ok) => {
      const { view, rows } = await openFeed();
      await act(async () => void view.result.current.feed.refetch());
      await tick();
      let answer!: (response: Response) => void;
      mockFetch(() => new Promise<Response>((resolve) => (answer = resolve)));
      // Ekrana çizilen her hâl: bir an bile eski kalp görünmemeli.
      const drawn: (boolean | undefined)[] = [];
      const stop = client.getQueryCache().subscribe(() => {
        void Promise.resolve().then(() => drawn.push(rows()[0]?.likedByMe));
      });
      await act(async () => view.result.current.likes.toggle(rows()[0]!));
      await tick();
      drawn.length = 0;
      await waiting.shift()!(page([share('s1'), share('s9')], null));
      expect(rows().map((row) => row.id)).toEqual(['s1', 's9']);
      expect(rows()[0]).toMatchObject({ likedByMe: true, likeCount: 4 });
      expect(drawn).not.toContain(false);
      stop();
      answer(
        ok
          ? jsonResponse(200, { liked: true, likeCount: 4 })
          : jsonResponse(429, { error: { code: 'RATE_LIMITED', message: 'x' } }),
      );
      await tick();
      expect(rows()[0]).toMatchObject({ likedByMe: ok, likeCount: ok ? 4 : 3 });
    },
  );

  it('yükleme yokken fazladan istek yapılmaz', async () => {
    const { like } = await openFeed();
    await like();
    expect(waiting).toHaveLength(0);
  });
});

describe('parça düzenlemesi', () => {
  const before = makeItem(1);
  const after = { ...before, note: 'düzenlendi' } as typeof before;

  async function openWardrobe(filter = EMPTY_FILTER) {
    const view = await renderHook(
      () => {
        const list = useWardrobeList(filter);
        // Ekran gibi çizim sırasında okunur; yoksa kütüphane veri değişince yeniden çizmez.
        const rows = list.data?.pages.flatMap((p) => p.items);
        return { list, rows, more: useNextPage(WARDROBE_KEYS.list(filter), list) };
      },
      { wrapper },
    );
    await tick();
    await waiting.shift()!({ items: [before], nextCursor: 'c2' });
    return { view, rows: () => view.result.current.rows };
  }

  it('sonraki sayfa yoldayken', async () => {
    const { view, rows } = await openWardrobe();
    await act(async () => view.result.current.more.onEndReached());
    await tick();
    await act(async () => applyItemUpdate(client, after));
    await waiting.shift()!({ items: [makeItem(2)], nextCursor: null });
    expect(rows()).toEqual([after, makeItem(2)]);
  });

  it('süzgeçli liste yenilenir: süzgece artık uymayan parça listeden çıkar', async () => {
    const { rows } = await openWardrobe({ ...EMPTY_FILTER, dirty: false });
    await act(async () => applyItemUpdate(client, { ...before, isDirty: true }));
    await tick();
    expect(waiting).toHaveLength(1);
    await waiting.shift()!({ items: [], nextCursor: null });
    expect(rows()).toEqual([]);
  });

  it('süzgeçsiz listede yenileme sürmüyorsa istek yapılmaz', async () => {
    const { rows } = await openWardrobe();
    await act(async () => applyItemUpdate(client, after));
    await tick();
    expect(rows()).toEqual([after]);
    expect(waiting).toHaveLength(0);
  });

  it('yenileme yoldayken', async () => {
    const { view, rows } = await openWardrobe();
    await act(async () => void view.result.current.list.refetch());
    await tick();
    await act(async () => applyItemUpdate(client, after));
    await tick();
    expect(rows()).toEqual([after]);
    expect(waiting).toHaveLength(2);
    await waiting.shift()!({ items: [before], nextCursor: null });
    expect(rows()).toEqual([after]);
    await waiting.shift()!({ items: [after], nextCursor: null });
    expect(rows()).toEqual([after]);
  });
});
