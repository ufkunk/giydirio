// M5b: P-20 Arkadaşlar (7.4, 7.6, 7.10, 7.11), P-21 kullanıcı arama (7.1, 7.8, 7.9), P-22 kişi
// profili (7.2, 7.3, 7.5), P-40 bildirimler (14.1, 14.2), 6.8 rozet yoklaması ve P-30 arkadaş sayısı.
import { focusManager, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from 'expo-router/testing-library';
import { appQueryClient, isPersistedQueryKey } from '../src/query/queryClient';
import { SOCIAL_KEYS } from '../src/social/api';
import { BADGES_POLL_MS, badgesBlockedForTests } from '../src/social/badges';
import { getSearchLockForTests } from '../src/social/searchLock';
import { completeSignIn, signOutLocally } from '../src/session/userData';
import {
  FRIENDS_TEXTS,
  NOTIFICATION_TEXTS,
  PROFILE_TEXTS,
  SEARCH_TEXTS,
  badgeLabel,
} from '../src/social/texts';
import { USER_ID, renderApp, resetApp, seedSession, sessionBody } from './appHarness';
import { jsonResponse, type RecordedRequest } from './helpers';
import { apiError, bodyOf, startOutfitServer, type OutfitServer } from './outfitFixtures';
import { media } from './wardrobeFixtures';

beforeEach(async () => {
  await resetApp();
});

const realSetImmediate = (
  jest.requireActual('timers') as { setImmediate: (done: () => void) => unknown }
).setImmediate;

afterEach(async () => {
  appQueryClient.clear();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  await act(async () => {
    await jest.runOnlyPendingTimersAsync();
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  });
});

function uid(n: number): string {
  return `7a1b2c3d-0000-4a6b-8c7d-${String(n).padStart(12, '0')}`;
}

function rid(n: number): string {
  return `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function nid(n: number): string {
  return `abababab-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function sid(n: number): string {
  return `5a5a5a5a-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function user(n: number, displayName: string, username: string) {
  return { id: uid(n), username, displayName };
}

const ALI = user(1, 'Ali Koç', 'ali_k');
const BURAK = user(2, 'Burak Şahin', 'burak_s');
const ECE = user(3, 'Ece Tan', 'ece_tan');
const ALI_OZER = user(4, 'Ali Özer', 'ali_ozer');
const ALICAN = user(5, 'Alican Er', 'alican');
const ALIYE = user(6, 'Aliye Tunç', 'aliye_t');

type Route = (
  request: RecordedRequest,
  path: string,
  search: URLSearchParams,
) => Response | Promise<Response> | null;

function addRoutes(server: OutfitServer, route: Route) {
  const previous = server.handle;
  server.handle = (request, path) => {
    const [pathname = path, query = ''] = path.split('?');
    return (
      (route(request, pathname, new URLSearchParams(query)) as Response | null) ??
      previous(request, path)
    );
  };
}

function requestsTo(server: OutfitServer, path: string, method?: string) {
  return server.requests.filter(
    (request) =>
      request.url.split('/api/v1')[1]?.split('?')[0] === path &&
      (method === undefined || request.method === method),
  );
}

function queryOf(request: RecordedRequest | undefined): URLSearchParams {
  return new URLSearchParams(request?.url.split('?')[1] ?? '');
}

function page(items: unknown[], nextCursor: string | null = null) {
  return jsonResponse(200, { items, nextCursor });
}

function badges(pendingFriendRequests = 0, unreadNotifications = 0) {
  return jsonResponse(200, {
    pendingFriendRequests,
    unreadNotifications,
    openModerationCases: null,
  });
}

function deferred() {
  let resolve: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const networkFailure = () => Promise.reject(new TypeError('Network request failed'));

const HIDDEN = { includeHiddenElements: true } as const;

async function setFocused(focused: boolean) {
  await act(async () => {
    focusManager.setFocused(focused);
    await Promise.resolve();
  });
}

async function setOnline(online: boolean) {
  await act(async () => {
    onlineManager.setOnline(online);
    await Promise.resolve();
  });
}

// ---------- 6.8 Rozetler ----------

describe('6.8 rozet yoklaması', () => {
  it("açılışta, 60 sn'de bir ve öne gelince; arka planda yoklamaz", async () => {
    const server = startOutfitServer();
    addRoutes(server, (_r, path) => (path === '/badges' ? badges(2, 3) : null));
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(requestsTo(server, '/badges')).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId('tab-arkadaslar-badge', HIDDEN)).toBeTruthy());
    expect(screen.getByLabelText('Arkadaşlar, 2 bekleyen istek')).toBeTruthy();
    expect(screen.getByLabelText('Bildirimler, 3 okunmamış')).toBeTruthy();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(BADGES_POLL_MS - 1000);
    });
    expect(requestsTo(server, '/badges')).toHaveLength(1);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    await waitFor(() => expect(requestsTo(server, '/badges')).toHaveLength(2));

    // Arka plan: yoklama durur.
    await setFocused(false);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(BADGES_POLL_MS * 3);
    });
    expect(requestsTo(server, '/badges')).toHaveLength(2);

    // Öne gelince hemen.
    await setFocused(true);
    await waitFor(() => expect(requestsTo(server, '/badges')).toHaveLength(3));
  });

  it('429: Retry-After dolana kadar (öne gelme dahil) istek yok, son sayılar kalır', async () => {
    const server = startOutfitServer();
    let calls = 0;
    addRoutes(server, (_r, path) => {
      if (path !== '/badges') return null;
      calls += 1;
      if (calls === 2) {
        return jsonResponse(
          429,
          { error: { code: 'RATE_LIMITED', message: 'Çok fazla istek gönderdin.' } },
          { 'Retry-After': '150' },
        );
      }
      return badges(1, 0);
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(requestsTo(server, '/badges')).toHaveLength(1));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(BADGES_POLL_MS);
    });
    await waitFor(() => expect(requestsTo(server, '/badges')).toHaveLength(2));
    // Son bilinen sayı ekranda.
    expect(screen.getByTestId('tab-arkadaslar-badge', HIDDEN)).toBeTruthy();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(BADGES_POLL_MS);
    });
    await setFocused(false);
    await setFocused(true);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(BADGES_POLL_MS);
    });
    expect(requestsTo(server, '/badges')).toHaveLength(2);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(BADGES_POLL_MS);
    });
    await waitFor(() => expect(requestsTo(server, '/badges')).toHaveLength(3));
  });

  it('100 ve üstü "99+"; 0\'da rozet yok', async () => {
    expect(badgeLabel(100)).toBe('99+');
    expect(badgeLabel(99)).toBe('99');
    const server = startOutfitServer();
    addRoutes(server, (_r, path) => (path === '/badges' ? badges(0, 100) : null));
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByLabelText('Bildirimler, 99+ okunmamış')).toBeTruthy());
    expect(
      within(screen.getByTestId('feed-bell-badge', HIDDEN)).getByText('99+', HIDDEN),
    ).toBeTruthy();
    expect(screen.queryByTestId('tab-arkadaslar-badge', HIDDEN)).toBeNull();
  });

  it('rozet, bildirim ve arama kalıcı önbelleğe yazılmaz; arkadaş listesi yazılır', () => {
    expect(isPersistedQueryKey(['badges', USER_ID])).toBe(false);
    expect(isPersistedQueryKey(['notifications'])).toBe(false);
    expect(isPersistedQueryKey(['social', 'search', 'ali'])).toBe(false);
    expect(isPersistedQueryKey(['social', 'friends'])).toBe(true);
    expect(isPersistedQueryKey(['social', 'incoming'])).toBe(true);
  });
});

// ---------- P-20 ----------

function friendsServer(
  options: {
    friends?: (cursor: string | null) => Response | Promise<Response>;
    incoming?: (cursor: string | null) => Response | Promise<Response>;
    pending?: number;
  } = {},
) {
  const server = startOutfitServer({ friendCount: 2 } as never);
  addRoutes(server, (request, path, search) => {
    if (path === '/badges') return badges(options.pending ?? 0, 0);
    if (path === '/friends') {
      return options.friends
        ? options.friends(search.get('cursor'))
        : page([
            { user: ALI, since: '2026-12-01T10:00:00.000Z' },
            { user: BURAK, since: '2026-12-02T10:00:00.000Z' },
          ]);
    }
    if (path === '/friend-requests/incoming') {
      return options.incoming
        ? options.incoming(search.get('cursor'))
        : page([{ id: rid(1), sender: ECE, createdAt: new Date().toISOString() }]);
    }
    if (path === '/feed')
      return jsonResponse(200, { items: [], nextCursor: null, emptyReason: null });
    void request;
    return null;
  });
  return server;
}

describe('P-20 Arkadaşlar', () => {
  it('Arkadaşlarım: sunucu sırasıyla satırlar, satır → P-22; İstekler bölümünde sayı rozeti', async () => {
    const server = friendsServer({ pending: 2 });
    seedSession();
    await renderApp('/arkadaslar');
    await waitFor(() => expect(screen.getByTestId(`friend-${ALI.id}`)).toBeTruthy());
    expect(screen.getByText('Burak Şahin')).toBeTruthy();
    expect(screen.getByText('@ali_k')).toBeTruthy();
    expect(screen.getByLabelText(`${FRIENDS_TEXTS.requestsTab}, 2 bekleyen istek`)).toBeTruthy();
    expect(queryOf(requestsTo(server, '/friends')[0]).get('limit')).toBe('20');
    // Açılış yoklaması + ekrana odaklanma; her çizimde yeniden istenmez.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(5000);
    });
    expect(requestsTo(server, '/badges').length).toBeLessThanOrEqual(2);

    addRoutes(server, (_r, path) =>
      path === `/users/${ALI.id}`
        ? jsonResponse(200, {
            user: ALI,
            relationship: { status: 'FRIEND', requestId: null },
            isMe: false,
          })
        : path === `/users/${ALI.id}/shares`
          ? page([])
          : null,
    );
    // Y1j: satırın adı "{ad}, @{kullanıcı adı}"; ipucu adı tekrar etmez.
    const open = screen.getByTestId(`friend-${ALI.id}-open`);
    expect(open.props.accessibilityLabel).toBe(`${ALI.displayName}, @${ALI.username}`);
    expect(open.props.accessibilityHint).toBe('Profili açar');
    await fireEvent.press(open);
    await waitFor(() => expect(screen.getByTestId('person-shares-empty')).toBeTruthy());
  });

  it('boş: "Henüz arkadaşın yok" + "Arkadaş ara" → P-21', async () => {
    friendsServer({ friends: () => page([]) });
    seedSession();
    await renderApp('/arkadaslar');
    await waitFor(() => expect(screen.getByTestId('friends-empty')).toBeTruthy());
    expect(screen.getByText(FRIENDS_TEXTS.emptyTitle)).toBeTruthy();
    expect(screen.getByText(FRIENDS_TEXTS.emptyBody)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('friends-empty-search'));
    await waitFor(() => expect(screen.getByTestId('search-hint')).toBeTruthy());
  });

  it('yükleniyor: iskelet satırlar', async () => {
    const pending = deferred();
    friendsServer({ friends: () => pending.promise });
    seedSession();
    await renderApp('/arkadaslar');
    await waitFor(() => expect(screen.getByTestId('friends-loading')).toBeTruthy());
    pending.resolve(page([{ user: ALI, since: '2026-12-01T10:00:00.000Z' }]));
    await waitFor(() => expect(screen.getByTestId(`friend-${ALI.id}`)).toBeTruthy());
  });

  it('hata: kutu + "Tekrar dene" yeniden ister', async () => {
    let fail = true;
    const server = friendsServer({
      friends: () =>
        fail
          ? apiError(500, 'INTERNAL_ERROR', 'Sunucu hatası.')
          : page([{ user: ALI, since: '2026-12-01T10:00:00.000Z' }]),
    });
    seedSession();
    await renderApp('/arkadaslar');
    await waitFor(() => expect(screen.getByTestId('friends-error')).toBeTruthy(), {
      timeout: 10_000,
    });
    expect(screen.getByText(FRIENDS_TEXTS.error)).toBeTruthy();
    fail = false;
    const before = requestsTo(server, '/friends').length;
    await fireEvent.press(screen.getByTestId('friends-error-retry'));
    await waitFor(() => expect(screen.getByTestId(`friend-${ALI.id}`)).toBeTruthy());
    expect(requestsTo(server, '/friends').length).toBe(before + 1);
  });

  it('429: API metni, "Tekrar dene" Retry-After dolana kadar pasif', async () => {
    friendsServer({
      friends: () =>
        jsonResponse(
          429,
          {
            error: {
              code: 'RATE_LIMITED',
              message: 'Çok fazla istek gönderdin, biraz sonra tekrar dene.',
            },
          },
          { 'Retry-After': '30' },
        ),
    });
    seedSession();
    await renderApp('/arkadaslar');
    await waitFor(() => expect(screen.getByTestId('friends-error')).toBeTruthy());
    expect(screen.getByText('Çok fazla istek gönderdin, biraz sonra tekrar dene.')).toBeTruthy();
    expect(screen.getByTestId('friends-error-retry')).toBeDisabled();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(31_000);
    });
    await waitFor(() => expect(screen.getByTestId('friends-error-retry')).toBeEnabled());
  });

  it('sayfalama: liste sonuna gelince nextCursor ile sonraki sayfa; sonraki sayfa hatası + Tekrar dene', async () => {
    let failNext = true;
    const server = friendsServer({
      friends: (cursor) => {
        if (cursor === null) return page([{ user: ALI, since: '2026-12-01T10:00:00.000Z' }], 'c2');
        if (failNext) return networkFailure() as unknown as Response;
        return page([{ user: BURAK, since: '2026-12-02T10:00:00.000Z' }]);
      },
    });
    seedSession();
    await renderApp('/arkadaslar');
    await waitFor(() => expect(screen.getByTestId(`friend-${ALI.id}`)).toBeTruthy());
    await fireEvent(screen.getByTestId('friends-list'), 'onEndReached');
    await waitFor(() => expect(screen.getByTestId('friends-next-error')).toBeTruthy(), {
      timeout: 10_000,
    });
    failNext = false;
    await fireEvent.press(screen.getByTestId('friends-next-retry'));
    await waitFor(() => expect(screen.getByTestId(`friend-${BURAK.id}`)).toBeTruthy());
    const cursors = requestsTo(server, '/friends').map((r) => queryOf(r).get('cursor'));
    expect(cursors[0]).toBeNull();
    expect(cursors).toContain('c2');
  });

  it('sonraki sayfa INVALID_CURSOR: liste baştan yüklenir, hata görünmez', async () => {
    let expired = false;
    const since = '2026-12-01T10:00:00.000Z';
    const server = friendsServer({
      friends: (cursor) => {
        if (cursor !== null) {
          expired = true;
          return apiError(400, 'INVALID_CURSOR', 'Liste yenilenmeli.');
        }
        return expired ? page([{ user: BURAK, since }]) : page([{ user: ALI, since }], 'c2');
      },
    });
    seedSession();
    await renderApp('/arkadaslar');
    await waitFor(() => expect(screen.getByTestId(`friend-${ALI.id}`)).toBeTruthy());
    await fireEvent(screen.getByTestId('friends-list'), 'onEndReached');
    await waitFor(() => expect(screen.getByTestId(`friend-${BURAK.id}`)).toBeTruthy());
    expect(screen.queryByTestId(`friend-${ALI.id}`)).toBeNull();
    expect(screen.queryByTestId('friends-next-error')).toBeNull();
    const cursors = requestsTo(server, '/friends').map((r) => queryOf(r).get('cursor'));
    expect(cursors).toEqual([null, 'c2', null]);
  });

  it('aşağı çekip yenileme `me`yi (arkadaş sayısı) da yeniler', async () => {
    const server = friendsServer();
    seedSession();
    await renderApp('/arkadaslar');
    await waitFor(() => expect(screen.getByTestId(`friend-${ALI.id}`)).toBeTruthy());
    const meBefore = requestsTo(server, '/me').length;
    const { refreshControl } = screen.getByTestId('friends-list').props as {
      refreshControl: { props: { onRefresh: () => void } };
    };
    await act(async () => {
      refreshControl.props.onRefresh();
    });
    await waitFor(() => expect(requestsTo(server, '/me').length).toBeGreaterThan(meBefore));
  });
});

describe('P-20 İstekler (iyimser kabul / ret)', () => {
  it('Kabul et: yanıt gelmeden "Arkadaşsınız" + rozet 1 azalır; başarıda arkadaş listesi ve me yenilenir', async () => {
    const accept = deferred();
    let pending = 2;
    const server = friendsServer();
    addRoutes(server, (_r, path) => {
      if (path === '/badges') return badges(pending, 0);
      if (path === `/friend-requests/${rid(1)}/accept`) return accept.promise;
      return null;
    });
    seedSession();
    await renderApp('/arkadaslar');
    await waitFor(() => expect(screen.getByLabelText('Arkadaşlar, 2 bekleyen istek')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('friends-tab-requests'));
    await waitFor(() => expect(screen.getByTestId(`request-${rid(1)}-accept`)).toBeTruthy());
    expect(screen.getByText(/@ece_tan · /)).toBeTruthy();

    await fireEvent.press(screen.getByTestId(`request-${rid(1)}-accept`));
    expect(screen.getByTestId(`request-${rid(1)}-friends`)).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText('Arkadaşlar, 1 bekleyen istek')).toBeTruthy());
    expect(requestsTo(server, `/friend-requests/${rid(1)}/accept`, 'POST')).toHaveLength(1);

    const friendsBefore = requestsTo(server, '/friends').length;
    const meBefore = requestsTo(server, '/me').length;
    pending = 1;
    accept.resolve(jsonResponse(200, { friend: ECE }));
    await waitFor(() => expect(requestsTo(server, '/me').length).toBeGreaterThan(meBefore));
    expect(requestsTo(server, '/friends').length).toBeGreaterThanOrEqual(friendsBefore);
    expect(screen.getByTestId(`request-${rid(1)}-friends`)).toBeTruthy();
  });

  it('Reddet: satır hemen kalkar (onaysız); 409 REQUEST_NOT_PENDING → satır geri + kutu, rozet geri', async () => {
    const reject = deferred();
    const server = friendsServer({ pending: 1 });
    addRoutes(server, (_r, path) =>
      path === `/friend-requests/${rid(1)}/reject` ? reject.promise : null,
    );
    seedSession();
    await renderApp('/arkadaslar');
    await waitFor(() => expect(screen.getByLabelText('Arkadaşlar, 1 bekleyen istek')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('friends-tab-requests'));
    await waitFor(() => expect(screen.getByTestId(`request-${rid(1)}-reject`)).toBeTruthy());

    await fireEvent.press(screen.getByTestId(`request-${rid(1)}-reject`));
    await waitFor(() => expect(screen.queryByTestId(`request-${rid(1)}`)).toBeNull());
    await waitFor(() => expect(screen.queryByTestId('tab-arkadaslar-badge', HIDDEN)).toBeNull());

    reject.resolve(apiError(409, 'REQUEST_NOT_PENDING', 'Bu istek artık geçerli değil.'));
    await waitFor(() => expect(screen.getByTestId(`request-${rid(1)}-problem`)).toBeTruthy());
    expect(screen.getByText(FRIENDS_TEXTS.notPending)).toBeTruthy();
    expect(screen.getByTestId(`request-${rid(1)}`)).toBeTruthy();
    expect(screen.getByLabelText('Arkadaşlar, 1 bekleyen istek')).toBeTruthy();
  });

  it('Reddet başarılı: satır kalkar, "Bekleyen istek yok"', async () => {
    const server = friendsServer({ pending: 1 });
    addRoutes(server, (_r, path) =>
      path === `/friend-requests/${rid(1)}/reject` ? new Response(null, { status: 204 }) : null,
    );
    seedSession();
    await renderApp('/arkadaslar');
    await fireEvent.press(await screen.findByTestId('friends-tab-requests'));
    await fireEvent.press(await screen.findByTestId(`request-${rid(1)}-reject`));
    await waitFor(() => expect(screen.getByTestId('requests-empty')).toBeTruthy());
    expect(screen.getByText(FRIENDS_TEXTS.noRequests)).toBeTruthy();
    expect(requestsTo(server, `/friend-requests/${rid(1)}/reject`, 'POST')).toHaveLength(1);
  });

  it('bağlantı yok: istek gitmez, satır değişmez, "Bağlantı yok." + "Tekrar dene"', async () => {
    const server = friendsServer({ pending: 1 });
    addRoutes(server, (_r, path) =>
      path === `/friend-requests/${rid(1)}/accept` ? jsonResponse(200, { friend: ECE }) : null,
    );
    seedSession();
    await renderApp('/arkadaslar');
    await fireEvent.press(await screen.findByTestId('friends-tab-requests'));
    await screen.findByTestId(`request-${rid(1)}-accept`);
    await setOnline(false);
    await fireEvent.press(screen.getByTestId(`request-${rid(1)}-accept`));
    expect(screen.getByTestId(`request-${rid(1)}-problem`)).toBeTruthy();
    expect(screen.getByTestId(`request-${rid(1)}-accept`)).toBeTruthy();
    expect(requestsTo(server, `/friend-requests/${rid(1)}/accept`)).toHaveLength(0);

    await setOnline(true);
    await fireEvent.press(screen.getByTestId(`request-${rid(1)}-problem-retry`));
    await waitFor(() => expect(screen.getByTestId(`request-${rid(1)}-friends`)).toBeTruthy());
    expect(requestsTo(server, `/friend-requests/${rid(1)}/accept`)).toHaveLength(1);
  });

  it('istek yok: "Bekleyen istek yok"', async () => {
    friendsServer({ incoming: () => page([]) });
    seedSession();
    await renderApp('/arkadaslar');
    await fireEvent.press(await screen.findByTestId('friends-tab-requests'));
    await waitFor(() => expect(screen.getByTestId('requests-empty')).toBeTruthy());
  });

  it('Kabul et → Arkadaşlarım → İstekler: satır düğmesiz ("Arkadaşsınız"), liste yenilenince kalkar', async () => {
    let accepted = false;
    const refetch = deferred();
    const server = friendsServer({
      pending: 1,
      incoming: () =>
        accepted
          ? refetch.promise
          : page([{ id: rid(1), sender: ECE, createdAt: new Date().toISOString() }]),
    });
    addRoutes(server, (_r, path) => {
      if (path !== `/friend-requests/${rid(1)}/accept`) return null;
      accepted = true;
      return jsonResponse(200, { friend: ECE });
    });
    seedSession();
    await renderApp('/arkadaslar');
    await fireEvent.press(await screen.findByTestId('friends-tab-requests'));
    await fireEvent.press(await screen.findByTestId(`request-${rid(1)}-accept`));
    await waitFor(() =>
      expect(requestsTo(server, `/friend-requests/${rid(1)}/accept`)).toHaveLength(1),
    );
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10);
    });

    await fireEvent.press(screen.getByTestId('friends-tab-list'));
    await waitFor(() => expect(screen.getByTestId(`friend-${ALI.id}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId('friends-tab-requests'));
    await waitFor(() => expect(screen.getByTestId(`request-${rid(1)}-friends`)).toBeTruthy());
    expect(screen.queryByTestId(`request-${rid(1)}-accept`)).toBeNull();
    expect(screen.queryByTestId(`request-${rid(1)}-reject`)).toBeNull();

    // Sunucu isteği artık döndürmez: yenilenince satır kalkar.
    refetch.resolve(page([]));
    await waitFor(() => expect(screen.getByTestId('requests-empty')).toBeTruthy());
  });

  it("iki ret: A 409, B 204 → yalnız A geri gelir, B gelmez; rozet 0'ın altına inip 1 olmaz", async () => {
    const rejectA = deferred();
    const rejectB = deferred();
    const server = friendsServer({
      pending: 1,
      incoming: () =>
        page([
          { id: rid(1), sender: ECE, createdAt: new Date().toISOString() },
          { id: rid(2), sender: BURAK, createdAt: new Date().toISOString() },
        ]),
    });
    addRoutes(server, (_r, path) => {
      if (path === `/friend-requests/${rid(1)}/reject`) return rejectA.promise;
      if (path === `/friend-requests/${rid(2)}/reject`) return rejectB.promise;
      return null;
    });
    seedSession();
    await renderApp('/arkadaslar');
    await waitFor(() => expect(screen.getByLabelText('Arkadaşlar, 1 bekleyen istek')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('friends-tab-requests'));
    await fireEvent.press(await screen.findByTestId(`request-${rid(1)}-reject`));
    await fireEvent.press(screen.getByTestId(`request-${rid(2)}-reject`));
    await waitFor(() =>
      expect(requestsTo(server, `/friend-requests/${rid(2)}/reject`)).toHaveLength(1),
    );
    await waitFor(() => expect(screen.queryByTestId(`request-${rid(1)}`)).toBeNull());
    expect(screen.queryByTestId(`request-${rid(2)}`)).toBeNull();
    // Rozet 1'di: ilk ret 0'a indirdi, ikincisi değiştiremedi.
    await waitFor(() => expect(screen.queryByTestId('tab-arkadaslar-badge', HIDDEN)).toBeNull());

    rejectB.resolve(new Response(null, { status: 204 }));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10);
    });
    rejectA.resolve(apiError(409, 'REQUEST_NOT_PENDING', 'Bu istek artık geçerli değil.'));
    await waitFor(() => expect(screen.getByTestId(`request-${rid(1)}-problem`)).toBeTruthy());
    expect(screen.getByTestId(`request-${rid(1)}`)).toBeTruthy();
    expect(screen.queryByTestId(`request-${rid(2)}`)).toBeNull();
  });

  it('Reddet, sayfa isteği yenilemeyi beklerken: yeniden başlayan yenileme satırı geri getirmez', async () => {
    const reject = deferred();
    const answers: (() => void)[] = [];
    let opened = false;
    let rejected = false;
    const rows = () =>
      page(
        [ECE, BURAK]
          .map((sender, n) => ({
            id: rid(n + 1),
            sender,
            createdAt: new Date().toISOString(),
          }))
          .filter((row) => !rejected || row.id !== rid(1)),
        'c2',
      );
    const server = friendsServer({
      pending: 2,
      incoming: () => {
        if (!opened) return rows();
        // Sunucu yanıtı istek geldiği andaki hâldir; telefona sonra ulaşır.
        const snapshot = rows();
        return new Promise<Response>((resolve) => {
          answers.push(() => resolve(snapshot));
        });
      },
    });
    addRoutes(server, (_r, path) =>
      path === `/friend-requests/${rid(1)}/reject` ? reject.promise : null,
    );
    const settle = () =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(10);
      });
    seedSession();
    await renderApp('/arkadaslar');
    await fireEvent.press(await screen.findByTestId('friends-tab-requests'));
    await screen.findByTestId(`request-${rid(1)}-reject`);
    opened = true;
    await act(async () =>
      appQueryClient.invalidateQueries({ queryKey: SOCIAL_KEYS.incoming, refetchType: 'none' }),
    );
    await fireEvent(screen.getByTestId('requests-list'), 'onEndReached');
    await waitFor(() => expect(answers).toHaveLength(1));

    await fireEvent.press(screen.getByTestId(`request-${rid(1)}-reject`));
    await settle();
    // Ret sunucuya işlenmeden okunan (yeniden başlatılan) liste gelir.
    for (const answer of answers.splice(0)) answer();
    await settle();
    expect(screen.queryByTestId(`request-${rid(1)}`)).toBeNull();
    expect(screen.getByTestId(`request-${rid(2)}`)).toBeTruthy();

    rejected = true;
    reject.resolve(new Response(null, { status: 204 }));
    await settle();
    expect(screen.queryByTestId(`request-${rid(1)}`)).toBeNull();
    for (const answer of answers.splice(0)) answer();
    await settle();
    expect(screen.queryByTestId(`request-${rid(1)}`)).toBeNull();
    expect(screen.getByTestId(`request-${rid(2)}`)).toBeTruthy();
  });

  const settle = () =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(10);
    });
  const requestRow = (n: number, sender: typeof ALI) => ({
    id: rid(n),
    sender,
    createdAt: new Date().toISOString(),
  });
  const incomingCursors = (server: OutfitServer) =>
    requestsTo(server, '/friend-requests/incoming').map((r) => queryOf(r).get('cursor'));

  it('Reddet başarısız, sonraki sayfa yoldayken: geri konan satır sayfa gelince kaybolmaz', async () => {
    const reject = deferred();
    const next = deferred();
    const server = friendsServer({
      pending: 2,
      incoming: (cursor) =>
        cursor === null ? page([requestRow(1, ECE), requestRow(2, BURAK)], 'c2') : next.promise,
    });
    addRoutes(server, (_r, path) =>
      path === `/friend-requests/${rid(1)}/reject` ? reject.promise : null,
    );
    seedSession();
    await renderApp('/arkadaslar');
    await fireEvent.press(await screen.findByTestId('friends-tab-requests'));
    await fireEvent.press(await screen.findByTestId(`request-${rid(1)}-reject`));
    await settle();
    expect(screen.queryByTestId(`request-${rid(1)}`)).toBeNull();
    await fireEvent(screen.getByTestId('requests-list'), 'onEndReached');
    await waitFor(() => expect(incomingCursors(server)).toContain('c2'));

    reject.resolve(apiError(409, 'REQUEST_NOT_PENDING', 'Bu istek artık geçerli değil.'));
    await settle();
    expect(screen.getByTestId(`request-${rid(1)}`)).toBeTruthy();
    next.resolve(page([requestRow(3, ALICAN)]));
    await waitFor(() => expect(screen.getByTestId(`request-${rid(3)}`)).toBeTruthy());
    expect(screen.getByTestId(`request-${rid(1)}`)).toBeTruthy();
    expect(screen.getByTestId(`request-${rid(1)}-problem`)).toBeTruthy();
  });

  it('kişi profilinden Reddet, sonraki sayfa yoldayken: satır geri gelmez, liste yeniden okunur', async () => {
    let rejected = false;
    const next = deferred();
    const server = friendsServer({
      pending: 2,
      incoming: (cursor) => {
        if (cursor !== null) return next.promise;
        const rows = [requestRow(1, ALI), requestRow(2, BURAK)];
        return page(rejected ? rows.slice(1) : rows, 'c2');
      },
    });
    addRoutes(server, (_r, path) => {
      if (path === `/users/${ALI.id}`) {
        return jsonResponse(200, {
          user: ALI,
          relationship: rejected
            ? { status: 'NONE', requestId: null }
            : { status: 'REQUEST_RECEIVED', requestId: rid(1) },
          isMe: false,
        });
      }
      if (path !== `/friend-requests/${rid(1)}/reject`) return null;
      rejected = true;
      return new Response(null, { status: 204 });
    });
    const firstPages = () => incomingCursors(server).filter((cursor) => cursor === null).length;
    seedSession();
    await renderApp('/arkadaslar');
    await fireEvent.press(await screen.findByTestId('friends-tab-requests'));
    const open = await screen.findByTestId(`request-${rid(1)}-open`);
    await fireEvent(screen.getByTestId('requests-list'), 'onEndReached');
    await waitFor(() => expect(incomingCursors(server)).toContain('c2'));
    const before = firstPages();
    await fireEvent.press(open);
    await fireEvent.press(await screen.findByTestId('person-reject'));
    await waitFor(() => expect(screen.getByTestId('person-add')).toBeTruthy());
    next.resolve(page([requestRow(3, ALICAN)]));
    await settle();
    expect(JSON.stringify(appQueryClient.getQueryData(SOCIAL_KEYS.incoming))).not.toContain(rid(1));
    expect(firstPages()).toBe(before + 1);
  });

  it('kabul sürerken aşağı çekilirse "Arkadaşsınız" kalır, düğmeler geri gelmez', async () => {
    const accept = deferred();
    const server = friendsServer({ pending: 1 });
    addRoutes(server, (_r, path) =>
      path === `/friend-requests/${rid(1)}/accept` ? accept.promise : null,
    );
    seedSession();
    await renderApp('/arkadaslar');
    await fireEvent.press(await screen.findByTestId('friends-tab-requests'));
    await fireEvent.press(await screen.findByTestId(`request-${rid(1)}-accept`));
    await settle();
    const before = incomingCursors(server).length;
    const { refreshControl } = screen.getByTestId('requests-list').props as {
      refreshControl: { props: { onRefresh: () => void } };
    };
    await act(async () => refreshControl.props.onRefresh());
    await settle();
    expect(incomingCursors(server)).toHaveLength(before + 1);
    expect(screen.getByTestId(`request-${rid(1)}-friends`)).toBeTruthy();
    expect(screen.queryByTestId(`request-${rid(1)}-accept`)).toBeNull();
    accept.resolve(jsonResponse(200, { friend: ECE }));
    await settle();
    expect(screen.getByTestId(`request-${rid(1)}-friends`)).toBeTruthy();
  });

  it("rozet geri alma: 0'dayken başarısız kabul (bağlantı koptu) rozeti 1 yapmaz", async () => {
    const server = friendsServer({ pending: 0 });
    addRoutes(server, (_r, path) =>
      path === `/friend-requests/${rid(1)}/accept` ? (networkFailure() as never) : null,
    );
    seedSession();
    await renderApp('/arkadaslar');
    await fireEvent.press(await screen.findByTestId('friends-tab-requests'));
    await fireEvent.press(await screen.findByTestId(`request-${rid(1)}-accept`));
    await waitFor(() => expect(screen.getByTestId(`request-${rid(1)}-problem`)).toBeTruthy());
    expect(
      appQueryClient.getQueryData<{ pendingFriendRequests: number }>(['badges', USER_ID])
        ?.pendingFriendRequests,
    ).toBe(0);
    expect(screen.queryByTestId('tab-arkadaslar-badge', HIDDEN)).toBeNull();
  });
});

// ---------- P-21 ----------

function searchServer(onSearch?: (q: string) => Response | Promise<Response>) {
  const server = startOutfitServer();
  const relationships = new Map<string, { status: string; requestId: string | null }>([
    [ALI.id, { status: 'FRIEND', requestId: null }],
    [ALI_OZER.id, { status: 'REQUEST_RECEIVED', requestId: rid(4) }],
    [ALICAN.id, { status: 'NONE', requestId: null }],
    [ALIYE.id, { status: 'REQUEST_SENT', requestId: rid(6) }],
  ]);
  addRoutes(server, (request, path, search) => {
    if (path === '/badges') return badges(0, 0);
    if (path === '/users/search') {
      const q = search.get('q') ?? '';
      if (onSearch) return onSearch(q);
      return page(
        [ALI, ALI_OZER, ALICAN, ALIYE]
          .filter((u) => u.username.startsWith(q.toLowerCase()))
          .map((u) => ({ user: u, relationship: relationships.get(u.id) })),
      );
    }
    if (path === '/friend-requests' && request.method === 'POST') {
      return jsonResponse(201, {
        result: 'REQUEST_SENT',
        request: { id: rid(5), createdAt: new Date().toISOString() },
      });
    }
    if (path.startsWith('/friend-requests/') && request.method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    return null;
  });
  return server;
}

async function typeSearch(text: string) {
  await fireEvent.changeText(screen.getByTestId('search-input'), text);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(300);
  });
}

describe('P-21 Kullanıcı arama', () => {
  it('3 harften önce istek yok (ipucu); "ali" → sonuçlar ve ilişkiye göre düğmeler', async () => {
    const server = searchServer();
    seedSession();
    await renderApp('/arkadas-ara');
    await waitFor(() => expect(screen.getByTestId('search-input')).toBeTruthy());
    await typeSearch('al');
    expect(screen.getByText(SEARCH_TEXTS.hint)).toBeTruthy();
    expect(requestsTo(server, '/users/search')).toHaveLength(0);

    await typeSearch('ali');
    await waitFor(() => expect(screen.getByTestId(`search-row-${ALICAN.id}`)).toBeTruthy());
    expect(requestsTo(server, '/users/search')).toHaveLength(1);
    expect(queryOf(requestsTo(server, '/users/search')[0]).get('q')).toBe('ali');
    expect(screen.getByTestId(`search-${ALI.id}-friends`)).toBeTruthy();
    expect(screen.getByTestId(`search-${ALI_OZER.id}-accept`)).toBeTruthy();
    expect(screen.getByTestId(`search-${ALICAN.id}-add`)).toBeTruthy();
    expect(screen.getByLabelText(FRIENDS_TEXTS.requestSentLabel)).toBeTruthy();
  });

  it('"Arkadaş ekle" → "İstek gönderildi"; dokununca onaysız geri çekilir', async () => {
    const server = searchServer();
    seedSession();
    await renderApp('/arkadas-ara');
    await waitFor(() => expect(screen.getByTestId('search-input')).toBeTruthy());
    await typeSearch('alican');
    await fireEvent.press(await screen.findByTestId(`search-${ALICAN.id}-add`));
    await waitFor(() => expect(screen.getByTestId(`search-${ALICAN.id}-withdraw`)).toBeTruthy());
    expect(bodyOf(requestsTo(server, '/friend-requests', 'POST')[0])).toEqual({
      userId: ALICAN.id,
    });

    await fireEvent.press(screen.getByTestId(`search-${ALICAN.id}-withdraw`));
    await waitFor(() => expect(screen.getByTestId(`search-${ALICAN.id}-add`)).toBeTruthy());
    expect(requestsTo(server, `/friend-requests/${rid(5)}`, 'DELETE')).toHaveLength(1);
  });

  it('BECAME_FRIENDS → "Arkadaşsınız"', async () => {
    const server = searchServer();
    addRoutes(server, (request, path) =>
      path === '/friend-requests' && request.method === 'POST'
        ? jsonResponse(200, { result: 'BECAME_FRIENDS', friend: ALICAN })
        : null,
    );
    seedSession();
    await renderApp('/arkadas-ara');
    await waitFor(() => expect(screen.getByTestId('search-input')).toBeTruthy());
    await typeSearch('alican');
    await fireEvent.press(await screen.findByTestId(`search-${ALICAN.id}-add`));
    await waitFor(() => expect(screen.getByTestId(`search-${ALICAN.id}-friends`)).toBeTruthy());
  });

  it('429 FRIEND_REQUEST_LIMIT: kutu listenin üstünde, düğme eski hâlinde', async () => {
    const server = searchServer();
    addRoutes(server, (request, path) =>
      path === '/friend-requests' && request.method === 'POST'
        ? apiError(
            429,
            'FRIEND_REQUEST_LIMIT',
            'Şimdilik istek sınırına ulaştın, daha sonra tekrar dene.',
          )
        : null,
    );
    seedSession();
    await renderApp('/arkadas-ara');
    await waitFor(() => expect(screen.getByTestId('search-input')).toBeTruthy());
    await typeSearch('alican');
    await fireEvent.press(await screen.findByTestId(`search-${ALICAN.id}-add`));
    await waitFor(() => expect(screen.getByTestId('search-action-problem')).toBeTruthy());
    expect(screen.getByText(FRIENDS_TEXTS.requestLimit)).toBeTruthy();
    expect(screen.getByTestId(`search-${ALICAN.id}-add`)).toBeTruthy();
  });

  it('sonuç yok: "Kullanıcı bulunamadı"', async () => {
    searchServer(() => page([]));
    seedSession();
    await renderApp('/arkadas-ara');
    await waitFor(() => expect(screen.getByTestId('search-input')).toBeTruthy());
    await typeSearch('alizade');
    await waitFor(() => expect(screen.getByTestId('search-empty')).toBeTruthy());
    expect(screen.getByText(SEARCH_TEXTS.noResultBody)).toBeTruthy();
  });

  it('arama 429: API metni; Retry-After dolana kadar yeni arama gönderilmez', async () => {
    let limited = true;
    const server = searchServer(() =>
      limited
        ? jsonResponse(
            429,
            {
              error: {
                code: 'RATE_LIMITED',
                message: 'Çok fazla istek gönderdin, biraz sonra tekrar dene.',
              },
            },
            { 'Retry-After': '20' },
          )
        : page([]),
    );
    seedSession();
    await renderApp('/arkadas-ara');
    await waitFor(() => expect(screen.getByTestId('search-input')).toBeTruthy());
    await typeSearch('ali');
    await waitFor(() => expect(screen.getByTestId('search-error')).toBeTruthy());
    expect(screen.getByText('Çok fazla istek gönderdin, biraz sonra tekrar dene.')).toBeTruthy();
    await typeSearch('alic');
    expect(requestsTo(server, '/users/search')).toHaveLength(1);
    limited = false;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(21_000);
    });
    await waitFor(() => expect(requestsTo(server, '/users/search')).toHaveLength(2));
    expect(queryOf(requestsTo(server, '/users/search')[1]).get('q')).toBe('alic');
  });

  it('arama 429 kilidi ekran kapanıp açılınca sürer', async () => {
    const server = searchServer(() =>
      jsonResponse(
        429,
        { error: { code: 'RATE_LIMITED', message: 'Çok fazla istek gönderdin.' } },
        { 'Retry-After': '60' },
      ),
    );
    seedSession();
    await renderApp('/arkadas-ara');
    await waitFor(() => expect(screen.getByTestId('search-input')).toBeTruthy());
    await typeSearch('ali');
    await waitFor(() => expect(screen.getByTestId('search-error')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('search-cancel'));
    await fireEvent.press(await screen.findByTestId('friends-search'));
    await waitFor(() => expect(screen.getByTestId('search-input')).toBeTruthy());
    await typeSearch('alic');
    expect(screen.getByTestId('search-error')).toBeTruthy();
    expect(requestsTo(server, '/users/search')).toHaveLength(1);
    expect(getSearchLockForTests()?.userId).toBe(USER_ID);
  });

  it('çift dokunuş tek istek gönderir', async () => {
    const send = deferred();
    const server = searchServer();
    addRoutes(server, (request, path) =>
      path === '/friend-requests' && request.method === 'POST' ? send.promise : null,
    );
    seedSession();
    await renderApp('/arkadas-ara');
    await waitFor(() => expect(screen.getByTestId('search-input')).toBeTruthy());
    await typeSearch('alican');
    const add = await screen.findByTestId(`search-${ALICAN.id}-add`);
    await act(async () => {
      void fireEvent.press(add);
      void fireEvent.press(add);
      await Promise.resolve();
    });
    send.resolve(
      jsonResponse(201, {
        result: 'REQUEST_SENT',
        request: { id: rid(5), createdAt: new Date().toISOString() },
      }),
    );
    await waitFor(() => expect(screen.getByTestId(`search-${ALICAN.id}-withdraw`)).toBeTruthy());
    expect(requestsTo(server, '/friend-requests', 'POST')).toHaveLength(1);
  });

  it('istek kimliği gelmezse (requestId null) düğme sessiz kalmaz: genel hata kutusu', async () => {
    const server = searchServer(() =>
      page([{ user: ALIYE, relationship: { status: 'REQUEST_SENT', requestId: null } }]),
    );
    seedSession();
    await renderApp('/arkadas-ara');
    await waitFor(() => expect(screen.getByTestId('search-input')).toBeTruthy());
    await typeSearch('aliye');
    await fireEvent.press(await screen.findByTestId(`search-${ALIYE.id}-withdraw`));
    await waitFor(() => expect(screen.getByTestId('search-action-problem')).toBeTruthy());
    expect(screen.getByText(FRIENDS_TEXTS.error)).toBeTruthy();
    expect(server.requests.filter((r) => r.method === 'DELETE')).toHaveLength(0);
  });

  it('BECAME_FRIENDS sonrası gelen istekler de yeniden okunur', async () => {
    const server = searchServer();
    addRoutes(server, (request, path) =>
      path === '/friend-requests' && request.method === 'POST'
        ? jsonResponse(200, { result: 'BECAME_FRIENDS', friend: ALICAN })
        : null,
    );
    seedSession();
    await renderApp('/arkadas-ara');
    await waitFor(() => expect(screen.getByTestId('search-input')).toBeTruthy());
    appQueryClient.setQueryData(SOCIAL_KEYS.incoming, {
      pages: [{ items: [], nextCursor: null }],
      pageParams: [null],
    });
    await typeSearch('alican');
    await fireEvent.press(await screen.findByTestId(`search-${ALICAN.id}-add`));
    await waitFor(() => expect(screen.getByTestId(`search-${ALICAN.id}-friends`)).toBeTruthy());
    expect(appQueryClient.getQueryState(SOCIAL_KEYS.incoming)?.isInvalidated).toBe(true);
  });
});

// ---------- P-22 ----------

function friendShare(n: number) {
  return {
    id: sid(n),
    author: ALI,
    caption: '',
    activity: 'WORK_SCHOOL',
    conditions: { type: 'WEATHER', tempMaxC: 11, precipitation: true },
    status: 'READY',
    photo: media(50 + n),
    items: [],
    likeCount: 0,
    likedByMe: false,
    createdAt: new Date().toISOString(),
    own: null,
  };
}

function profileServer(status: string, requestId: string | null = null) {
  const server = startOutfitServer();
  let relationship = { status, requestId };
  addRoutes(server, (request, path) => {
    if (path === '/badges') return badges(0, 0);
    if (path === `/users/${ALI.id}`) {
      return jsonResponse(200, { user: ALI, relationship, isMe: false });
    }
    if (path === `/users/${ALI.id}/shares`) {
      return relationship.status === 'FRIEND'
        ? page([friendShare(1), friendShare(2)])
        : apiError(403, 'NOT_FRIENDS', 'Paylaşımları yalnız arkadaşları görebilir.');
    }
    if (path === `/friends/${ALI.id}` && request.method === 'DELETE') {
      relationship = { status: 'NONE', requestId: null };
      return new Response(null, { status: 204 });
    }
    if (path === `/friend-requests/${rid(9)}/reject`) {
      relationship = { status: 'NONE', requestId: null };
      return new Response(null, { status: 204 });
    }
    return null;
  });
  return server;
}

describe('P-22 Kişi profili', () => {
  it('arkadaş: ızgara, arkadaş sayısı yok; ⋯ → Arkadaşlıktan çıkar (onay) → arkadaş değil hâli', async () => {
    const server = profileServer('FRIEND');
    seedSession();
    await renderApp(`/kisi/${ALI.id}`);
    await waitFor(() => expect(screen.getByTestId(`person-tile-${sid(2)}`)).toBeTruthy());
    expect(screen.getByText('Ali Koç')).toBeTruthy();
    expect(screen.queryByText(/arkadaş$/)).toBeNull();

    await fireEvent.press(screen.getByTestId('person-menu'));
    // M6b: arkadaşken üç satır (g5-paylasim-10).
    expect(screen.getByTestId('person-menu-report')).toBeTruthy();
    expect(screen.getByTestId('person-menu-block')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('person-menu-unfriend'));
    expect(screen.getByText(PROFILE_TEXTS.unfriendTitle)).toBeTruthy();
    expect(screen.getByText(PROFILE_TEXTS.unfriendBody('Ali Koç'))).toBeTruthy();
    await fireEvent.press(screen.getByTestId('person-unfriend-confirm'));
    await waitFor(() => expect(screen.getByTestId('person-add')).toBeTruthy());
    expect(requestsTo(server, `/friends/${ALI.id}`, 'DELETE')).toHaveLength(1);
    expect(screen.getByText(PROFILE_TEXTS.friendsOnly)).toBeTruthy();
    expect(screen.queryByTestId(`person-tile-${sid(1)}`)).toBeNull();
    // Arkadaş değil hâlinde ⋯ kalır, "Arkadaşlıktan çıkar" yok.
    await fireEvent.press(screen.getByTestId('person-menu'));
    expect(screen.queryByTestId('person-menu-unfriend')).toBeNull();
  });

  it('arkadaş değil: fotoğraf yok, ızgara isteği yapılmaz; ⋯ yalnız Şikayet et / Engelle', async () => {
    const server = profileServer('NONE');
    seedSession();
    await renderApp(`/kisi/${ALI.id}`);
    await waitFor(() => expect(screen.getByTestId('person-friends-only')).toBeTruthy());
    expect(screen.getByTestId('person-add')).toBeTruthy();
    expect(requestsTo(server, `/users/${ALI.id}/shares`)).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('person-menu'));
    expect(screen.queryByTestId('person-menu-unfriend')).toBeNull();
    expect(screen.getByTestId('person-menu-report')).toBeTruthy();
    expect(screen.getByTestId('person-menu-block')).toBeTruthy();
  });

  it('önbellekte eski "arkadaş" profili: ızgara isteği taze profili bekler, artık arkadaş değilse gitmez', async () => {
    const server = profileServer('NONE');
    seedSession();
    appQueryClient.setQueryData(SOCIAL_KEYS.user(ALI.id), {
      user: ALI,
      relationship: { status: 'FRIEND', requestId: null },
      isMe: false,
    });
    await renderApp(`/kisi/${ALI.id}`);
    await waitFor(() => expect(screen.getByTestId('person-friends-only')).toBeTruthy());
    expect(requestsTo(server, `/users/${ALI.id}`).length).toBeGreaterThanOrEqual(1);
    expect(requestsTo(server, `/users/${ALI.id}/shares`)).toHaveLength(0);
  });

  it('çift dokunuşla "Çıkar" tek istek gönderir', async () => {
    const remove = deferred();
    const server = profileServer('FRIEND');
    addRoutes(server, (request, path) =>
      path === `/friends/${ALI.id}` && request.method === 'DELETE' ? remove.promise : null,
    );
    seedSession();
    await renderApp(`/kisi/${ALI.id}`);
    await waitFor(() => expect(screen.getByTestId(`person-tile-${sid(2)}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId('person-menu'));
    await fireEvent.press(screen.getByTestId('person-menu-unfriend'));
    const confirm = screen.getByTestId('person-unfriend-confirm');
    await act(async () => {
      void fireEvent.press(confirm);
      void fireEvent.press(confirm);
      await Promise.resolve();
    });
    remove.resolve(new Response(null, { status: 204 }));
    await waitFor(() => expect(screen.getByTestId('person-add')).toBeTruthy());
    expect(requestsTo(server, `/friends/${ALI.id}`, 'DELETE')).toHaveLength(1);
  });

  it('sana istek göndermiş: Reddet + Kabul et; Reddet → "Arkadaş ekle"', async () => {
    profileServer('REQUEST_RECEIVED', rid(9));
    seedSession();
    await renderApp(`/kisi/${ALI.id}`);
    await fireEvent.press(await screen.findByTestId('person-reject'));
    await waitFor(() => expect(screen.getByTestId('person-add')).toBeTruthy());
  });

  it('404: "Bulunamadı." + "Bu hesap artık görüntülenemiyor."', async () => {
    const server = startOutfitServer();
    addRoutes(server, (_r, path) =>
      path === `/users/${ALI.id}` ? apiError(404, 'NOT_FOUND', 'Bulunamadı.') : null,
    );
    seedSession();
    await renderApp(`/kisi/${ALI.id}`);
    await waitFor(() => expect(screen.getByTestId('person-not-found')).toBeTruthy());
    expect(screen.getByText(PROFILE_TEXTS.notFoundBody)).toBeTruthy();
    expect(screen.queryByTestId('person-menu')).toBeNull();
  });
});

// ---------- P-40 ----------

function notification(n: number, type: string, read: boolean, extra: Record<string, unknown> = {}) {
  return {
    id: nid(n),
    type,
    sortAt: new Date(Date.now() - n * 60_000).toISOString(),
    read,
    ...extra,
  };
}

const THUMB = {
  mediaId: 'f0f0f0f0-0000-4000-8000-000000000001',
  width: 1080,
  height: 1350,
  sizes: ['small', 'large'],
};

describe('P-40 Bildirimler', () => {
  it('satır metinleri, bilinmeyen tür atlanır, "Yeni"; yalnız yüklenen sayfanın okunmamışları okundu yapılır', async () => {
    const server = startOutfitServer();
    let unread = 4;
    addRoutes(server, (request, path, search) => {
      if (path === '/badges') return badges(0, unread);
      if (path === '/notifications/read') {
        unread -= (bodyOf(request).ids as unknown[]).length;
        return new Response(null, { status: 204 });
      }
      if (path === '/notifications') {
        if (search.get('cursor') === 'p2') {
          return page([notification(9, 'FRIEND_REQUEST_ACCEPTED', false, { actor: BURAK })]);
        }
        return page(
          [
            notification(1, 'SHARE_LIKE', false, {
              share: { id: sid(1), thumbnail: THUMB },
              likers: { count: 3, recent: [ALI, BURAK] },
            }),
            notification(2, 'FRIEND_NEW_SHARE', false, {
              actor: ECE,
              share: { id: sid(2), thumbnail: THUMB },
            }),
            notification(3, 'FRIEND_REQUEST_ACCEPTED', false, { actor: ALICAN }),
            notification(4, 'SHARE_LIKE', true, {
              share: { id: sid(3), thumbnail: THUMB },
              likers: { count: 2, recent: [ALI, BURAK] },
            }),
            notification(5, 'SHARE_LIKE', true, {
              share: { id: sid(4), thumbnail: THUMB },
              likers: { count: 1, recent: [ECE] },
            }),
            notification(6, 'SHARE_REMOVED', true),
            notification(7, 'GELECEKTEKI_TUR', false),
          ],
          'p2',
        );
      }
      return null;
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByLabelText('Bildirimler, 4 okunmamış')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('feed-bell'));
    await waitFor(() => expect(screen.getByTestId(`notification-${nid(1)}`)).toBeTruthy());

    expect(screen.getByLabelText(/^Ali Koç ve 2 kişi kombinini beğendi, /)).toBeTruthy();
    expect(screen.getByLabelText(/^Arkadaşın Ece Tan yeni bir kombin paylaştı, /)).toBeTruthy();
    expect(
      screen.getByLabelText(/^Alican Er arkadaşlık isteğini kabul etti, artık arkadaşsınız, /),
    ).toBeTruthy();
    expect(screen.getByLabelText(/^Ali Koç ve Burak Şahin kombinini beğendi, /)).toBeTruthy();
    expect(screen.getByLabelText(/^Ece Tan kombinini beğendi, /)).toBeTruthy();
    expect(screen.getByText(NOTIFICATION_TEXTS.removed)).toBeTruthy();
    expect(screen.queryByTestId(`notification-${nid(7)}`)).toBeNull();
    expect(screen.getByTestId(`notification-${nid(1)}-new`)).toBeTruthy();
    expect(screen.queryByTestId(`notification-${nid(4)}-new`)).toBeNull();

    await waitFor(() => expect(requestsTo(server, '/notifications/read')).toHaveLength(1));
    expect(bodyOf(requestsTo(server, '/notifications/read')[0])).toEqual({
      ids: [nid(1), nid(2), nid(3)],
    });
    // Zil rozeti okunanlar kadar azalır (6.8 yenilenir); "Yeni" ekrandan çıkana kadar durur.
    await waitFor(() => expect(requestsTo(server, '/badges').length).toBeGreaterThanOrEqual(2));
    expect(screen.getByTestId(`notification-${nid(1)}-new`)).toBeTruthy();

    await fireEvent(screen.getByTestId('notifications-list'), 'onEndReached');
    await waitFor(() => expect(screen.getByTestId(`notification-${nid(9)}`)).toBeTruthy());
    await waitFor(() => expect(requestsTo(server, '/notifications/read')).toHaveLength(2));
    expect(bodyOf(requestsTo(server, '/notifications/read')[1])).toEqual({ ids: [nid(9)] });
    expect(queryOf(requestsTo(server, '/notifications')[1]).get('cursor')).toBe('p2');
  });

  it('satıra dokununca: beğeni → P-02, istek kabulü → P-22; "kaldırıldı" dokunulamaz', async () => {
    const server = startOutfitServer();
    addRoutes(server, (_r, path) => {
      if (path === '/badges') return badges(0, 0);
      if (path === '/notifications/read') return new Response(null, { status: 204 });
      if (path === '/notifications') {
        return page([
          notification(3, 'FRIEND_REQUEST_ACCEPTED', true, { actor: ALICAN }),
          notification(6, 'SHARE_REMOVED', true),
        ]);
      }
      if (path === `/users/${ALICAN.id}`) {
        return jsonResponse(200, {
          user: ALICAN,
          relationship: { status: 'FRIEND', requestId: null },
          isMe: false,
        });
      }
      if (path === `/users/${ALICAN.id}/shares`) return page([]);
      return null;
    });
    seedSession();
    await renderApp('/bildirimler');
    await waitFor(() => expect(screen.getByTestId(`notification-${nid(6)}`)).toBeTruthy());
    expect(screen.getByTestId(`notification-${nid(6)}`).props.accessibilityRole).toBeUndefined();
    await fireEvent.press(screen.getByTestId(`notification-${nid(3)}`));
    await waitFor(() => expect(screen.getByTestId('person-shares-empty')).toBeTruthy());
    expect(requestsTo(server, '/notifications/read')).toHaveLength(0);
  });

  it('boş: "Bildirimin yok"', async () => {
    const server = startOutfitServer();
    addRoutes(server, (_r, path) => (path === '/notifications' ? page([]) : null));
    seedSession();
    await renderApp('/bildirimler');
    await waitFor(() => expect(screen.getByTestId('notifications-empty')).toBeTruthy());
    expect(screen.getByText(NOTIFICATION_TEXTS.emptyBody)).toBeTruthy();
  });

  it('yükleniyor (iskelet) ve hata (kutu + Tekrar dene)', async () => {
    const server = startOutfitServer();
    const first = deferred();
    let calls = 0;
    addRoutes(server, (_r, path) => {
      if (path !== '/notifications') return null;
      calls += 1;
      return calls === 1 ? first.promise : page([]);
    });
    seedSession();
    await renderApp('/bildirimler');
    await waitFor(() => expect(screen.getByTestId('notifications-loading')).toBeTruthy());
    first.resolve(apiError(422, 'VALIDATION_ERROR', 'Gönderilen bilgiler geçersiz.'));
    await waitFor(() => expect(screen.getByTestId('notifications-error')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('notifications-error-retry'));
    await waitFor(() => expect(screen.getByTestId('notifications-empty')).toBeTruthy());
  });
});

// ---------- P-30 ----------

describe('P-30 Profil: arkadaş sayısı', () => {
  it('"12 arkadaş"; sekmeye her dönüşte me yeniden çekilir', async () => {
    const server = startOutfitServer({ friendCount: 12 } as never);
    addRoutes(server, (_r, path) => {
      if (path === `/users/${USER_ID}/shares`) return page([]);
      if (path === '/feed')
        return jsonResponse(200, { items: [], nextCursor: null, emptyReason: 'NO_FRIENDS' });
      return null;
    });
    seedSession();
    await renderApp('/profil');
    await waitFor(() => expect(screen.getByText('12 arkadaş')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('tab-index'));
    server.me = { ...server.me, friendCount: 13 };
    const before = requestsTo(server, '/me').length;
    await fireEvent.press(screen.getByTestId('tab-profil'));
    await waitFor(() => expect(requestsTo(server, '/me').length).toBeGreaterThan(before));
    await waitFor(() => expect(screen.getByText('13 arkadaş')).toBeTruthy());
  });
});

// ---------- Kullanıcıya bağlılık ----------

const OTHER_ID = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';

function rateLimited(seconds: number) {
  return jsonResponse(
    429,
    { error: { code: 'RATE_LIMITED', message: 'Çok fazla istek gönderdin.' } },
    { 'Retry-After': String(seconds) },
  );
}

describe('Rozet ve arkadaşlık verisi kullanıcıya bağlı', () => {
  it('başka hesapla giriş: badges ve social önbelleği, rozet ve arama 429 kilitleri silinir', async () => {
    const server = friendsServer({ pending: 2 });
    let limit = false;
    addRoutes(server, (_r, path) => {
      if (path === '/badges' && limit) return rateLimited(600);
      if (path === '/users/search') return rateLimited(600);
      return null;
    });
    seedSession();
    await renderApp('/arkadaslar');
    await waitFor(() =>
      expect(appQueryClient.getQueryData(SOCIAL_KEYS.badges(USER_ID))).toBeDefined(),
    );
    // Rozet 429 kilidi.
    limit = true;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(BADGES_POLL_MS);
    });
    await waitFor(() => expect(badgesBlockedForTests()).toBe(true));
    // Arama 429 kilidi.
    await fireEvent.press(screen.getByTestId('friends-search'));
    await waitFor(() => expect(screen.getByTestId('search-input')).toBeTruthy());
    await typeSearch('ali');
    await waitFor(() => expect(getSearchLockForTests()).not.toBeNull());
    // Arama ekranı kapanır (giriş ekranında arama ekranı açık olmaz).
    await fireEvent.press(screen.getByTestId('search-cancel'));
    await waitFor(() => expect(screen.queryByTestId('search-input')).toBeNull());
    appQueryClient.setQueryData(SOCIAL_KEYS.friends, {
      pages: [{ items: [{ id: ALIYE.id, user: ALIYE }], nextCursor: null }],
      pageParams: [null],
    });
    appQueryClient.setQueryData(SOCIAL_KEYS.user(ALI.id), {
      user: ALI,
      relationship: { status: 'FRIEND', requestId: null },
      isMe: false,
    });

    limit = false;
    await act(async () => {
      await completeSignIn(appQueryClient, sessionBody(OTHER_ID) as never);
    });
    // Ekranda takılı sorgular yeni kullanıcı için yeniden okunabilir; eski kullanıcının verisi yok.
    expect(appQueryClient.getQueryData(SOCIAL_KEYS.badges(USER_ID))).toBeUndefined();
    expect(appQueryClient.getQueryData(SOCIAL_KEYS.user(ALI.id))).toBeUndefined();
    expect(appQueryClient.getQueryData(SOCIAL_KEYS.search('ali'))).toBeUndefined();
    const friends = appQueryClient.getQueryData<{ pages: { items: unknown[] }[] }>(
      SOCIAL_KEYS.friends,
    );
    expect(JSON.stringify(friends ?? null)).not.toContain(ALIYE.id);
    expect(badgesBlockedForTests()).toBe(false);
    expect(getSearchLockForTests()).toBeNull();
  });

  it('aynı hesap yeniden girerse de önceki oturumun verisi kalmaz (S-300)', async () => {
    const server = friendsServer({ pending: 1 });
    seedSession();
    await renderApp('/arkadaslar');
    await waitFor(() => expect(screen.getByTestId(`friend-${ALI.id}`)).toBeTruthy());
    void server;
    appQueryClient.setQueryData(SOCIAL_KEYS.user(ALI.id), { user: ALI });
    await act(async () => {
      await completeSignIn(appQueryClient, sessionBody(USER_ID) as never);
    });
    expect(appQueryClient.getQueryData(SOCIAL_KEYS.user(ALI.id))).toBeUndefined();
  });

  it('çıkışta yoklama durur, rozet önbelleği ve kilit silinir', async () => {
    const server = friendsServer({ pending: 1 });
    let calls = 0;
    addRoutes(server, (_r, path) => {
      if (path !== '/badges') return null;
      calls += 1;
      return calls === 2 ? rateLimited(600) : badges(1, 0);
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(requestsTo(server, '/badges')).toHaveLength(1));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(BADGES_POLL_MS);
    });
    await waitFor(() => expect(badgesBlockedForTests()).toBe(true));

    await act(async () => {
      await signOutLocally(appQueryClient);
    });
    expect(badgesBlockedForTests()).toBe(false);
    expect(
      appQueryClient.getQueryCache().findAll({ queryKey: SOCIAL_KEYS.badgesRoot }),
    ).toHaveLength(0);
    const after = requestsTo(server, '/badges').length;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(BADGES_POLL_MS * 3);
    });
    expect(requestsTo(server, '/badges')).toHaveLength(after);
  });
});
