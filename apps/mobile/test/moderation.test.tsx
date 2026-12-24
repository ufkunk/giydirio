// M6b: Y-05 Engellediklerim (15.3, 15.4), M-01 Şikayet et (15.1), M-02 Engelle onayı (15.2);
// girişler P-04 (akış ⋯), P-22 (kişi profili ⋯), Y-01 (Ayarlar > Gizlilik); engel / şikayet sonrası
// önbellek tutarlılığı ve kullanıcıya bağlılık.
import { ERROR_CODES } from '@kombin/contract';
import { router } from 'expo-router';
import { act, fireEvent, screen, waitFor, within } from 'expo-router/testing-library';
import { BLOCK_KEYS } from '../src/moderation/api';
import { noteUserBlocked } from '../src/moderation/events';
import { getReportLockForTests } from '../src/moderation/reportLock';
import { BLOCK_TEXTS, BLOCKED_TEXTS, REPORT_TEXTS, blockedDate } from '../src/moderation/texts';
import { appQueryClient, isPersistedQueryKey } from '../src/query/queryClient';
import { SHARE_KEYS } from '../src/share/api';
import { SOCIAL_KEYS } from '../src/social/api';
import { signOutLocally } from '../src/session/userData';
import { renderApp, resetApp, seedSession } from './appHarness';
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
  await act(async () => {
    await jest.runOnlyPendingTimersAsync();
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  });
});

function uid(n: number): string {
  return `7a1b2c3d-0000-4a6b-8c7d-${String(n).padStart(12, '0')}`;
}

function sid(n: number): string {
  return `5a5a5a5a-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

const CAN = { id: uid(1), username: 'can_d', displayName: 'Can Demir' };
const BURAK = { id: uid(2), username: 'burak_s', displayName: 'Burak Şahin' };
const MEHMET = { id: uid(3), username: 'mehmet', displayName: 'Mehmet' };
const ELIF = { id: uid(4), username: 'elif_y', displayName: 'Elif Yılmaz' };

const HIDDEN = { includeHiddenElements: true } as const;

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

function page(items: unknown[], nextCursor: string | null = null) {
  return jsonResponse(200, { items, nextCursor });
}

function deferred() {
  let resolve: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const networkFailure = () => Promise.reject(new TypeError('Network request failed'));

function rateLimited(code: string, message: string, seconds: number) {
  return jsonResponse(429, { error: { code, message } }, { 'Retry-After': String(seconds) });
}

function blockedAt(month: number, day: number): string {
  return new Date(new Date().getFullYear(), month, day, 12).toISOString();
}

function share(n: number, author = MEHMET) {
  return {
    id: sid(n),
    author,
    caption: '',
    activity: 'WORK_SCHOOL',
    conditions: { type: 'WEATHER', tempMaxC: 11, precipitation: true },
    status: 'READY',
    photo: media(50 + n),
    items: [],
    likeCount: 0,
    likedByMe: false,
    createdAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    own: null,
  };
}

function badges() {
  return jsonResponse(200, {
    pendingFriendRequests: 0,
    unreadNotifications: 0,
    openModerationCases: null,
  });
}

/** Ortak sahte sunucu: rozet, akış (Mehmet'in 2 paylaşımı + Elif'in 1), engeller, şikayet. */
function moderationServer(
  options: {
    blocks?: (cursor: string | null) => Response | Promise<Response>;
    report?: (request: RecordedRequest) => Response | Promise<Response>;
    block?: (request: RecordedRequest) => Response | Promise<Response>;
    unblock?: (request: RecordedRequest) => Response | Promise<Response>;
  } = {},
) {
  const server = startOutfitServer();
  addRoutes(server, (request, path, search) => {
    if (path === '/badges') return badges();
    if (path === '/feed') {
      // Sunucu gibi: engellenenlerin ve şikayet ettiğim paylaşımların kartları dönmez.
      return jsonResponse(200, {
        items: [share(1), share(2), share(3, ELIF)].filter(
          (item) => !state.blocked.has(item.author.id) && !state.hidden.has(item.id),
        ),
        nextCursor: null,
        emptyReason: null,
      });
    }
    if (path === '/blocks' && request.method === 'GET') {
      return options.blocks
        ? options.blocks(search.get('cursor'))
        : page([
            { user: CAN, blockedAt: blockedAt(11, 3) },
            { user: BURAK, blockedAt: blockedAt(10, 28) },
          ]);
    }
    if (path === '/blocks' && request.method === 'POST') {
      const respond = async () => {
        const response = await (options.block
          ? options.block(request)
          : jsonResponse(201, { blocked: bodyOf(request).userId === MEHMET.id ? MEHMET : CAN }));
        if (response.status < 300) state.blocked.add(String(bodyOf(request).userId));
        return response;
      };
      return respond();
    }
    if (path.startsWith('/blocks/') && request.method === 'DELETE') {
      return options.unblock ? options.unblock(request) : new Response(null, { status: 204 });
    }
    if (path === '/reports') {
      const respond = async () => {
        const response = await (options.report
          ? options.report(request)
          : jsonResponse(201, { status: 'RECEIVED', offerBlock: true }));
        const body = bodyOf(request);
        if (response.status === 201 && typeof body.shareId === 'string') {
          state.hidden.add(body.shareId);
        }
        return response;
      };
      return respond();
    }
    return null;
  });
  return server;
}

/** Sahte sunucunun engel ve gizleme durumu (her testte sıfırlanır). */
const state = { blocked: new Set<string>(), hidden: new Set<string>() };
beforeEach(() => {
  state.blocked.clear();
  state.hidden.clear();
});

function profileRoute(server: OutfitServer, user: typeof CAN, status: string) {
  addRoutes(server, (_r, path) => {
    if (path === `/users/${user.id}`) {
      return state.blocked.has(user.id)
        ? apiError(404, 'NOT_FOUND', 'Bulunamadı.')
        : jsonResponse(200, { user, relationship: { status, requestId: null }, isMe: false });
    }
    if (path === `/users/${user.id}/shares`) return page([]);
    if (path === '/friends') {
      return page(state.blocked.has(user.id) ? [] : [{ user, since: '2026-12-01T10:00:00.000Z' }]);
    }
    return null;
  });
}

async function openFeedMenu(n: number) {
  await waitFor(() => expect(screen.getByTestId(`share-${sid(n)}-menu`)).toBeTruthy());
  await fireEvent.press(screen.getByTestId(`share-${sid(n)}-menu`));
}

async function openShareReport(n = 1) {
  await openFeedMenu(n);
  await fireEvent.press(screen.getByTestId('share-menu-report'));
  await waitFor(() => expect(screen.getByTestId('screen-report')).toBeTruthy());
}

// ---------- Y-05 ----------

describe('Y-05 Engellediklerim', () => {
  it('Ayarlar > Engellediklerim: açıklama, satırlar (güncel ad, @ad · tarih), iki düğme', async () => {
    const server = moderationServer();
    seedSession();
    await renderApp('/ayarlar');
    await fireEvent.press(await screen.findByTestId('settings-blocked'));
    await waitFor(() => expect(screen.getByTestId(`blocked-${CAN.id}`)).toBeTruthy());
    expect(screen.getByText(BLOCKED_TEXTS.intro)).toBeTruthy();
    const row = within(screen.getByTestId(`blocked-${CAN.id}`));
    expect(row.getByText('Can Demir')).toBeTruthy();
    expect(row.getByText('@can_d · 3 Aralık tarihinde engellendi')).toBeTruthy();
    expect(row.getByText('Şikayet et')).toBeTruthy();
    expect(row.getByText('Engeli kaldır')).toBeTruthy();
    expect(screen.getByText('@burak_s · 28 Kasım tarihinde engellendi')).toBeTruthy();
    expect(requestsTo(server, '/blocks', 'GET')).toHaveLength(1);
  });

  it('başka yıldaki tarih yıl ekiyle; liste kalıcı önbelleğe yazılmaz, ekrandan çıkınca bellekten düşer', async () => {
    const lastYear = new Date().getFullYear() - 1;
    expect(blockedDate(new Date(lastYear, 0, 5, 12).toISOString())).toBe(`5 Ocak ${lastYear}`);
    expect(isPersistedQueryKey(['blocks'])).toBe(false);

    moderationServer();
    seedSession();
    await renderApp('/ayarlar');
    await fireEvent.press(await screen.findByTestId('settings-blocked'));
    await waitFor(() => expect(screen.getByTestId(`blocked-${CAN.id}`)).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Geri'));
    await waitFor(() => expect(screen.queryByTestId('screen-blocked')).toBeNull());
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10);
    });
    expect(appQueryClient.getQueryData(BLOCK_KEYS.blocks)).toBeUndefined();
  });

  it('boş: "Engellediğin kimse yok" + açıklama', async () => {
    moderationServer({ blocks: () => page([]) });
    seedSession();
    await renderApp('/engellediklerim');
    await waitFor(() => expect(screen.getByTestId('blocked-empty')).toBeTruthy());
    expect(screen.getByText(BLOCKED_TEXTS.emptyTitle)).toBeTruthy();
    expect(screen.getByText(BLOCKED_TEXTS.emptyBody)).toBeTruthy();
  });

  it('yükleniyor: iskelet; hata: kutu + "Tekrar dene" yeniden ister', async () => {
    const first = deferred();
    let calls = 0;
    let fail = true;
    moderationServer({
      blocks: () => {
        calls += 1;
        if (calls === 1) return first.promise;
        if (fail) return Promise.resolve(apiError(500, 'INTERNAL_ERROR', 'Hata'));
        return page([{ user: CAN, blockedAt: blockedAt(11, 3) }]);
      },
    });
    seedSession();
    await renderApp('/engellediklerim');
    await waitFor(() => expect(screen.getByTestId('blocked-loading')).toBeTruthy());
    first.resolve(apiError(500, 'INTERNAL_ERROR', 'Hata'));
    await waitFor(() => expect(screen.getByTestId('blocked-error')).toBeTruthy(), {
      timeout: 10_000,
    });
    fail = false;
    expect(screen.getByText(BLOCKED_TEXTS.error)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('blocked-error-retry'));
    await waitFor(() => expect(screen.getByTestId(`blocked-${CAN.id}`)).toBeTruthy());
  });

  it('bağlantı yok: "Bağlantı yok." + "Tekrar dene"', async () => {
    moderationServer({ blocks: networkFailure });
    seedSession();
    await renderApp('/engellediklerim');
    await waitFor(() => expect(screen.getByTestId('blocked-error')).toBeTruthy(), {
      timeout: 10_000,
    });
    expect(screen.getByText(BLOCKED_TEXTS.offline)).toBeTruthy();
  });

  it('429: API metni, "Tekrar dene" Retry-After dolana kadar pasif', async () => {
    moderationServer({
      blocks: () => rateLimited('RATE_LIMITED', 'Çok fazla istek gönderdin.', 30),
    });
    seedSession();
    await renderApp('/engellediklerim');
    await waitFor(() => expect(screen.getByTestId('blocked-error')).toBeTruthy());
    expect(screen.getByTestId('blocked-error-retry')).toBeDisabled();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(31_000);
    });
    expect(screen.getByTestId('blocked-error-retry')).not.toBeDisabled();
  });

  it('sayfalama: liste sonunda nextCursor ile sonraki sayfa', async () => {
    const server = moderationServer({
      blocks: (cursor) =>
        cursor === 'c2'
          ? page([{ user: BURAK, blockedAt: blockedAt(10, 28) }])
          : page([{ user: CAN, blockedAt: blockedAt(11, 3) }], 'c2'),
    });
    seedSession();
    await renderApp('/engellediklerim');
    await waitFor(() => expect(screen.getByTestId(`blocked-${CAN.id}`)).toBeTruthy());
    await fireEvent(screen.getByTestId('blocked-list'), 'endReached');
    await waitFor(() => expect(screen.getByTestId(`blocked-${BURAK.id}`)).toBeTruthy());
    expect(requestsTo(server, '/blocks', 'GET')).toHaveLength(2);
  });

  it('Engeli kaldır: onay metni → 204 → satır kalkar, "Engel kaldırıldı."', async () => {
    const server = moderationServer();
    seedSession();
    await renderApp('/engellediklerim');
    await fireEvent.press(await screen.findByTestId(`blocked-unblock-${CAN.id}`));
    expect(screen.getByText(BLOCKED_TEXTS.unblockTitle)).toBeTruthy();
    expect(screen.getByText(BLOCKED_TEXTS.unblockBody('Can Demir'))).toBeTruthy();
    await fireEvent.press(screen.getByTestId('unblock-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId(`blocked-${CAN.id}`)).toBeNull());
    expect(screen.getByText(BLOCKED_TEXTS.unblocked)).toBeTruthy();
    expect(screen.getByTestId(`blocked-${BURAK.id}`)).toBeTruthy();
    expect(requestsTo(server, `/blocks/${CAN.id}`, 'DELETE')).toHaveLength(1);
    expect(screen.queryByTestId('unblock-dialog')).toBeNull();
  });

  it('Engeli kaldır bağlantı yokken: pencere açık kalır, "Bağlantı yok." + "Tekrar dene" yineler', async () => {
    let calls = 0;
    const server = moderationServer({
      unblock: () => {
        calls += 1;
        return calls === 1
          ? networkFailure()
          : Promise.resolve(new Response(null, { status: 204 }));
      },
    });
    seedSession();
    await renderApp('/engellediklerim');
    await fireEvent.press(await screen.findByTestId(`blocked-unblock-${CAN.id}`));
    await fireEvent.press(screen.getByTestId('unblock-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('unblock-dialog-error')).toBeTruthy());
    expect(screen.getByText(BLOCKED_TEXTS.offline)).toBeTruthy();
    expect(screen.getByTestId(`blocked-${CAN.id}`)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('unblock-dialog-retry'));
    await waitFor(() => expect(screen.queryByTestId(`blocked-${CAN.id}`)).toBeNull());
    expect(requestsTo(server, `/blocks/${CAN.id}`, 'DELETE')).toHaveLength(2);
  });

  it('Engeli kaldır 429: metin, "Engeli kaldır" pasif; pencere kapanıp açılınca kilit sürer', async () => {
    const server = moderationServer({
      unblock: () => rateLimited('RATE_LIMITED', 'Çok fazla istek gönderdin.', 30),
    });
    seedSession();
    await renderApp('/engellediklerim');
    await fireEvent.press(await screen.findByTestId(`blocked-unblock-${CAN.id}`));
    await fireEvent.press(screen.getByTestId('unblock-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('unblock-dialog-error')).toBeTruthy());
    expect(screen.getByTestId('unblock-dialog-confirm')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('unblock-dialog-cancel'));
    await fireEvent.press(screen.getByTestId(`blocked-unblock-${BURAK.id}`));
    expect(screen.getByText(ERROR_CODES.RATE_LIMITED.message)).toBeTruthy();
    expect(screen.getByTestId('unblock-dialog-confirm')).toBeDisabled();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(31_000);
    });
    expect(screen.getByTestId('unblock-dialog-confirm')).not.toBeDisabled();
    expect(requestsTo(server, `/blocks/${CAN.id}`, 'DELETE')).toHaveLength(1);
  });

  it('Şikayet et → M-01 kullanıcı şikayeti; engelli kişide (offerBlock false) yalnız "Tamam"', async () => {
    const server = moderationServer({
      report: () => jsonResponse(201, { status: 'RECEIVED', offerBlock: false }),
    });
    seedSession();
    await renderApp('/engellediklerim');
    await fireEvent.press(await screen.findByTestId(`blocked-report-${CAN.id}`));
    await waitFor(() => expect(screen.getByTestId('screen-report')).toBeTruthy());
    const target = within(screen.getByTestId('report-target'));
    expect(target.getByText('Can Demir')).toBeTruthy();
    expect(target.getByText('@can_d · kullanıcı')).toBeTruthy();
    // Kullanıcı nedenleri (5), "Taciz" altında örnek; paylaşım cümlesi bilgi kutusunda yok.
    expect(screen.getByText('Uygunsuz kullanıcı adı veya görünen ad')).toBeTruthy();
    expect(screen.getByText('ör. ısrarlı arkadaşlık isteği')).toBeTruthy();
    expect(screen.queryByText('Çıplaklık veya cinsel içerik')).toBeNull();
    expect(screen.getByText(REPORT_TEXTS.infoUser)).toBeTruthy();

    await fireEvent.press(screen.getByTestId('report-reason-HARASSMENT'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(screen.getByTestId('report-done')).toBeTruthy());
    expect(bodyOf(requestsTo(server, '/reports')[0])).toEqual({
      targetType: 'USER',
      userId: CAN.id,
      reason: 'HARASSMENT',
    });
    expect(screen.getByText(REPORT_TEXTS.doneTitle)).toBeTruthy();
    expect(screen.queryByText(REPORT_TEXTS.doneShareBody)).toBeNull();
    expect(screen.queryByTestId('report-block')).toBeNull();
    // Sonuç ekranı kendiliğinden kapanmaz.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByTestId('report-done')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('report-ok'));
    await waitFor(() => expect(screen.getByTestId('screen-blocked')).toBeTruthy());
  });
});

// ---------- M-01 ----------

describe('M-01 Şikayet et', () => {
  it('P-04 başkasının paylaşımı: Şikayet et / Engelle; kendi paylaşımında yok', async () => {
    moderationServer();
    seedSession();
    await renderApp('/');
    await openFeedMenu(1);
    expect(screen.getByTestId('share-menu-report')).toBeTruthy();
    expect(screen.getByTestId('share-menu-block')).toBeTruthy();
    expect(screen.queryByTestId('share-menu-delete')).toBeNull();
    expect(screen.queryByTestId('share-menu-edit')).toBeNull();
  });

  it('paylaşım şikayeti: tek seçim, açıklama sayaçlı, gönderince sonuç ekranı ve kart akıştan kalkar', async () => {
    const server = moderationServer();
    seedSession();
    await renderApp('/');
    await openShareReport(1);
    const target = within(screen.getByTestId('report-target'));
    expect(target.getByText('Mehmet')).toBeTruthy();
    expect(target.getByText('@mehmet · paylaşım · 2 sa önce')).toBeTruthy();
    expect(screen.getByText(REPORT_TEXTS.reasonLabel)).toBeTruthy();
    expect(screen.getByText(REPORT_TEXTS.infoShare)).toBeTruthy();

    // Neden seçilmeden "Gönder" pasif + gereksinim metni.
    expect(screen.getByTestId('report-send')).toBeDisabled();
    expect(screen.getByText(REPORT_TEXTS.pickReason)).toBeTruthy();

    // Tek seçim: ikinci dokunuş öncekini kaldırır.
    await fireEvent.press(screen.getByTestId('report-reason-NUDITY_SEXUAL'));
    await fireEvent.press(screen.getByTestId('report-reason-HARASSMENT'));
    expect(screen.getByTestId('report-reason-HARASSMENT')).toBeChecked();
    expect(screen.getByTestId('report-reason-NUDITY_SEXUAL')).not.toBeChecked();
    expect(screen.queryByText(REPORT_TEXTS.pickReason)).toBeNull();

    // Sayaç, sınır denetimiyle aynı normalize metni sayar (baştaki / sondaki boşluk sayılmaz).
    await fireEvent.changeText(screen.getByTestId('report-description'), '  Alay ediyor.  ');
    expect(screen.getByText('12 / 500')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(screen.getByTestId('report-done')).toBeTruthy());
    expect(bodyOf(requestsTo(server, '/reports')[0])).toEqual({
      targetType: 'SHARE',
      shareId: sid(1),
      reason: 'HARASSMENT',
      description: 'Alay ediyor.',
    });
    expect(screen.getByText(REPORT_TEXTS.doneShareBody)).toBeTruthy();
    expect(screen.getByTestId('report-block')).toBeTruthy();
    expect(screen.getByText(REPORT_TEXTS.alsoBlock)).toBeTruthy();

    // Önbellekten hemen kalkar (yeniden okuma beklenmez).
    expect(JSON.stringify(appQueryClient.getQueryData(SHARE_KEYS.feed))).not.toContain(sid(1));
    await fireEvent.press(screen.getByTestId('report-ok'));
    await waitFor(() => expect(screen.getByTestId('feed-list')).toBeTruthy());
    await waitFor(() => expect(screen.queryByTestId(`share-${sid(1)}`)).toBeNull());
    expect(screen.getByTestId(`share-${sid(2)}`)).toBeTruthy();
  });

  it('409 ALREADY_REPORTED: kutu, "Gönder" pasif, seçim ve açıklama korunur', async () => {
    moderationServer({
      report: () => apiError(409, 'ALREADY_REPORTED', 'Bunu zaten şikayet ettin.'),
    });
    seedSession();
    await renderApp('/');
    await openShareReport(1);
    await fireEvent.press(screen.getByTestId('report-reason-SPAM'));
    await fireEvent.changeText(screen.getByTestId('report-description'), 'Tekrar tekrar.');
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(screen.getByTestId('report-already')).toBeTruthy());
    expect(screen.getByText(REPORT_TEXTS.alreadyReported)).toBeTruthy();
    expect(screen.getByTestId('report-send')).toBeDisabled();
    expect(screen.getByTestId('report-reason-SPAM')).toBeChecked();
    expect(screen.getByTestId('report-description')).toHaveDisplayValue('Tekrar tekrar.');
  });

  it('429 REPORT_LIMIT: saat kutusu, Retry-After dolana kadar pasif; kilit ekran kapanıp açılınca sürer', async () => {
    let calls = 0;
    const server = moderationServer({
      report: () => {
        calls += 1;
        return calls === 1
          ? rateLimited('REPORT_LIMIT', 'Şimdilik şikayet sınırına ulaştın.', 120)
          : jsonResponse(201, { status: 'RECEIVED', offerBlock: true });
      },
    });
    seedSession();
    await renderApp('/');
    await openShareReport(1);
    await fireEvent.press(screen.getByTestId('report-reason-SPAM'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(screen.getByTestId('report-limit')).toBeTruthy());
    expect(screen.getByText(REPORT_TEXTS.limit)).toBeTruthy();
    expect(screen.getByTestId('report-send')).toBeDisabled();
    expect(getReportLockForTests()).not.toBeNull();

    // Kapat → başka paylaşım için yeniden aç: kilit sürer, istek gitmez.
    await fireEvent.press(screen.getByLabelText('Kapat'));
    await openShareReport(2);
    await fireEvent.press(screen.getByTestId('report-reason-SPAM'));
    expect(screen.getByTestId('report-limit')).toBeTruthy();
    expect(screen.getByTestId('report-send')).toBeDisabled();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(121_000);
    });
    expect(screen.queryByTestId('report-limit')).toBeNull();
    expect(screen.getByTestId('report-send')).not.toBeDisabled();
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(screen.getByTestId('report-done')).toBeTruthy());
    expect(requestsTo(server, '/reports')).toHaveLength(2);
  });

  it('404: paylaşımda P-02 metni, kişide P-22 metni; "Gönder" pasif', async () => {
    const server = moderationServer({ report: () => apiError(404, 'NOT_FOUND', 'Bulunamadı.') });
    profileRoute(server, CAN, 'NONE');
    seedSession();
    await renderApp('/');
    await openShareReport(1);
    await fireEvent.press(screen.getByTestId('report-reason-SPAM'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(screen.getByTestId('report-not-found')).toBeTruthy());
    expect(screen.getByText(REPORT_TEXTS.shareNotFound)).toBeTruthy();
    expect(screen.getByTestId('report-send')).toBeDisabled();
  });

  it('404 kullanıcı şikayeti: "Bu hesap artık görüntülenemiyor."', async () => {
    const server = moderationServer({ report: () => apiError(404, 'NOT_FOUND', 'Bulunamadı.') });
    profileRoute(server, CAN, 'NONE');
    seedSession();
    await renderApp(`/kisi/${CAN.id}`);
    await fireEvent.press(await screen.findByTestId('person-menu'));
    await fireEvent.press(screen.getByTestId('person-menu-report'));
    await waitFor(() => expect(screen.getByTestId('screen-report')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('report-reason-OTHER'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(screen.getByText(REPORT_TEXTS.userNotFound)).toBeTruthy());
    expect(screen.getByTestId('report-send')).toBeDisabled();
  });

  it('bağlantı yok: kutu + "Tekrar dene" aynı şikayeti gönderir; form korunur', async () => {
    let calls = 0;
    const server = moderationServer({
      report: () => {
        calls += 1;
        return calls === 1
          ? networkFailure()
          : Promise.resolve(jsonResponse(201, { status: 'RECEIVED', offerBlock: true }));
      },
    });
    seedSession();
    await renderApp('/');
    await openShareReport(1);
    await fireEvent.press(screen.getByTestId('report-reason-VIOLENCE'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(screen.getByTestId('report-offline')).toBeTruthy(), {
      timeout: 10_000,
    });
    expect(screen.getByTestId('report-reason-VIOLENCE')).toBeChecked();
    await fireEvent.press(screen.getByTestId('report-retry'));
    await waitFor(() => expect(screen.getByTestId('report-done')).toBeTruthy());
    const bodies = requestsTo(server, '/reports').map(bodyOf);
    expect(bodies[bodies.length - 1]).toMatchObject({ reason: 'VIOLENCE', shareId: sid(1) });
  });

  it('500 karakteri aşan açıklama: alan hatası, "Gönder" pasif; 400 açıklama hatası alanın altında', async () => {
    moderationServer({
      report: () =>
        jsonResponse(400, {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Bilgileri kontrol et.',
            details: { fields: [{ path: 'description', issue: 'invalid' }] },
          },
        }),
    });
    seedSession();
    await renderApp('/');
    await openShareReport(1);
    await fireEvent.press(screen.getByTestId('report-reason-SPAM'));
    await fireEvent.changeText(screen.getByTestId('report-description'), 'a'.repeat(501));
    expect(screen.getByText(REPORT_TEXTS.descriptionTooLong)).toBeTruthy();
    expect(screen.getByTestId('report-send')).toBeDisabled();

    await fireEvent.changeText(screen.getByTestId('report-description'), 'Geçerli');
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() =>
      expect(screen.getByText(ERROR_CODES.VALIDATION_ERROR.message)).toBeTruthy(),
    );
    expect(screen.queryByTestId('report-error')).toBeNull();
    expect(screen.queryByTestId('report-done')).toBeNull();
    // Açıklama değişince alan hatası kalkar.
    await fireEvent.changeText(screen.getByTestId('report-description'), 'Düzeltildi');
    expect(screen.queryByText(ERROR_CODES.VALIDATION_ERROR.message)).toBeNull();
  });

  it('500: genel hata kutusu; "Gönder" açık kalır', async () => {
    moderationServer({ report: () => apiError(500, 'INTERNAL_ERROR', 'iç ayrıntı') });
    seedSession();
    await renderApp('/');
    await openShareReport(1);
    await fireEvent.press(screen.getByTestId('report-reason-SPAM'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(screen.getByTestId('report-error')).toBeTruthy(), {
      timeout: 10_000,
    });
    expect(screen.getByText(REPORT_TEXTS.error)).toBeTruthy();
    expect(screen.getByTestId('report-send')).not.toBeDisabled();
  });

  it('çift dokunuş tek istek gönderir ("Gönderiliyor")', async () => {
    const pending = deferred();
    const server = moderationServer({ report: () => pending.promise });
    seedSession();
    await renderApp('/');
    await openShareReport(1);
    await fireEvent.press(screen.getByTestId('report-reason-SPAM'));
    const send = screen.getByTestId('report-send');
    await act(async () => {
      void fireEvent.press(send);
      void fireEvent.press(send);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText(REPORT_TEXTS.sending)).toBeTruthy());
    pending.resolve(jsonResponse(201, { status: 'RECEIVED', offerBlock: true }));
    await waitFor(() => expect(screen.getByTestId('report-done')).toBeTruthy());
    expect(requestsTo(server, '/reports')).toHaveLength(1);
  });

  it('P-02 ayrıntıdan şikayet edilince ayrıntı ekranı da kapanır', async () => {
    const server = moderationServer();
    addRoutes(server, (_r, path) =>
      path === `/shares/${sid(1)}` ? jsonResponse(200, { share: share(1) }) : null,
    );
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${sid(1)}`)).toBeTruthy());
    await act(async () => {
      router.push(`/paylasim/${sid(1)}`);
    });
    await waitFor(() => expect(requestsTo(server, `/shares/${sid(1)}`)).toHaveLength(1));
    // Akıştaki kart altta durur; üstteki (son) kopya P-02'nin kartıdır.
    const menus = await screen.findAllByTestId(`share-${sid(1)}-menu`);
    await fireEvent.press(menus[menus.length - 1]!);
    await fireEvent.press(screen.getByTestId('share-menu-report'));
    await waitFor(() => expect(screen.getByTestId('screen-report')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('report-reason-SPAM'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await fireEvent.press(await screen.findByTestId('report-ok'));
    await waitFor(() => expect(screen.getByTestId('feed-list')).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId(`share-${sid(2)}`)).toBeTruthy());
    await waitFor(() => expect(screen.queryByTestId(`share-${sid(1)}`)).toBeNull());
  });

  it('bağlantı yokken şikayet edilen paylaşım önbellekten yeniden açılamaz (açık P-02 sorgusu da silinir)', async () => {
    let offline = false;
    const server = moderationServer();
    addRoutes(server, (_r, path) => {
      if (path !== `/shares/${sid(1)}`) return null;
      if (offline) return networkFailure();
      return state.hidden.has(sid(1))
        ? apiError(404, 'NOT_FOUND', 'Bulunamadı.')
        : jsonResponse(200, { share: share(1) });
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${sid(1)}`)).toBeTruthy());
    await act(async () => {
      router.push(`/paylasim/${sid(1)}`);
    });
    await waitFor(() => expect(requestsTo(server, `/shares/${sid(1)}`)).toHaveLength(1));
    const menus = await screen.findAllByTestId(`share-${sid(1)}-menu`);
    await fireEvent.press(menus[menus.length - 1]!);
    await fireEvent.press(screen.getByTestId('share-menu-report'));
    await waitFor(() => expect(screen.getByTestId('screen-report')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('report-reason-SPAM'));
    offline = true;
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(screen.getByTestId('report-done')).toBeTruthy());
    // P-02 açıkken (aktif) de ayrıntı kaydı silindi: kalıcı önbelleğe yazılacak veri kalmaz.
    expect(appQueryClient.getQueryData(SHARE_KEYS.share(sid(1)))).toBeUndefined();
    await fireEvent.press(screen.getByTestId('report-ok'));
    await waitFor(() => expect(screen.getByTestId('feed-list')).toBeTruthy());

    // Bağlantı yokken (ör. bildirimden) yeniden açılır: kart değil "Bulunamadı".
    await act(async () => {
      router.push(`/paylasim/${sid(1)}`);
    });
    await waitFor(() => expect(screen.getByTestId('share-not-found')).toBeTruthy());
    expect(screen.queryByTestId(`share-${sid(1)}`)).toBeNull();
    expect(appQueryClient.getQueryData(SHARE_KEYS.share(sid(1)))).toBeUndefined();
  });

  it('bağlantı yokken yazarı engellenen paylaşım da yeniden açılamaz', async () => {
    let offline = false;
    const server = moderationServer();
    addRoutes(server, (_r, path) => {
      if (path !== `/shares/${sid(1)}`) return null;
      return offline ? networkFailure() : jsonResponse(200, { share: share(1) });
    });
    seedSession();
    await renderApp('/');
    await waitFor(() => expect(screen.getByTestId(`share-${sid(1)}`)).toBeTruthy());
    await act(async () => {
      router.push(`/paylasim/${sid(1)}`);
    });
    await waitFor(() => expect(requestsTo(server, `/shares/${sid(1)}`)).toHaveLength(1));
    const menus = await screen.findAllByTestId(`share-${sid(1)}-menu`);
    await fireEvent.press(menus[menus.length - 1]!);
    await fireEvent.press(screen.getByTestId('share-menu-block'));
    offline = true;
    await fireEvent.press(screen.getByTestId('block-dialog-confirm'));
    await waitFor(() => expect(screen.getByText(BLOCK_TEXTS.done('Mehmet'))).toBeTruthy());
    expect(appQueryClient.getQueryData(SHARE_KEYS.share(sid(1)))).toBeUndefined();
    await waitFor(() => expect(screen.getByTestId('feed-list')).toBeTruthy());
    await act(async () => {
      router.push(`/paylasim/${sid(1)}`);
    });
    await waitFor(() => expect(screen.getByTestId('share-not-found')).toBeTruthy());
  });

  it('429 kilidi kurulamazsa (Retry-After: 0) API metni düz kutuda', async () => {
    moderationServer({
      report: () => rateLimited('REPORT_LIMIT', 'Şimdilik şikayet sınırına ulaştın.', 0),
    });
    seedSession();
    await renderApp('/');
    await openShareReport(1);
    await fireEvent.press(screen.getByTestId('report-reason-SPAM'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(screen.getByTestId('report-error')).toBeTruthy());
    expect(screen.getByText(REPORT_TEXTS.limit)).toBeTruthy();
    expect(getReportLockForTests()).toBeNull();
  });

  it('422 CANNOT_TARGET_SELF: kesin sonuç, "Gönder" pasif', async () => {
    moderationServer({
      report: () => apiError(422, 'CANNOT_TARGET_SELF', 'Bu işlemi kendine yapamazsın.'),
    });
    seedSession();
    await renderApp('/');
    await openShareReport(1);
    await fireEvent.press(screen.getByTestId('report-reason-SPAM'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(screen.getByTestId('report-error')).toBeTruthy());
    expect(screen.getByTestId('report-send')).toBeDisabled();
  });

  it('çift dokunuşta (⋯ > Şikayet et) tek M-01 açılır', async () => {
    moderationServer();
    seedSession();
    await renderApp('/');
    await openFeedMenu(1);
    const row = screen.getByTestId('share-menu-report');
    await act(async () => {
      void fireEvent.press(row);
      void fireEvent.press(row);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('screen-report')).toBeTruthy());
    expect(screen.getAllByTestId('screen-report', HIDDEN)).toHaveLength(1);
  });
});

// ---------- M-02 ----------

describe('M-02 Engelle', () => {
  it('akıştan (arkadaş): onay metni + alt satır; 201 → "Mehmet engellendi.", kartları akıştan kalkar', async () => {
    const server = moderationServer();
    seedSession();
    await renderApp('/');
    await openFeedMenu(1);
    await fireEvent.press(screen.getByTestId('share-menu-block'));
    expect(screen.getByText(BLOCK_TEXTS.title('Mehmet'))).toBeTruthy();
    expect(screen.getByText(BLOCK_TEXTS.bodyFriend)).toBeTruthy();
    expect(screen.getByText(BLOCK_TEXTS.hint)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('block-dialog-confirm'));
    await waitFor(() => expect(screen.getByText(BLOCK_TEXTS.done('Mehmet'))).toBeTruthy());
    expect(bodyOf(requestsTo(server, '/blocks', 'POST')[0])).toEqual({ userId: MEHMET.id });
    // Önbellek hemen düzelir (yeniden okuma beklenmez).
    const ids = JSON.stringify(appQueryClient.getQueryData(SHARE_KEYS.feed));
    expect(ids).not.toContain(sid(1));
    expect(ids).toContain(sid(3));
    await waitFor(() => expect(screen.queryByTestId(`share-${sid(1)}`)).toBeNull());
    expect(screen.queryByTestId(`share-${sid(2)}`)).toBeNull();
    expect(screen.getByTestId(`share-${sid(3)}`)).toBeTruthy();
    expect(screen.queryByTestId('block-dialog')).toBeNull();
  });

  it('200 (zaten engelli) aynı sonuç; çift dokunuş tek istek', async () => {
    const pending = deferred();
    const server = moderationServer({ block: () => pending.promise });
    seedSession();
    await renderApp('/');
    await openFeedMenu(1);
    await fireEvent.press(screen.getByTestId('share-menu-block'));
    const confirm = screen.getByTestId('block-dialog-confirm');
    await act(async () => {
      void fireEvent.press(confirm);
      void fireEvent.press(confirm);
      await Promise.resolve();
    });
    pending.resolve(jsonResponse(200, { blocked: MEHMET }));
    await waitFor(() => expect(screen.getByText(BLOCK_TEXTS.done('Mehmet'))).toBeTruthy());
    expect(requestsTo(server, '/blocks', 'POST')).toHaveLength(1);
  });

  it('P-22 arkadaş değil: metinde "Arkadaşlığınız kalkar," yok; engellenince profil kapanır', async () => {
    const server = moderationServer();
    profileRoute(server, CAN, 'NONE');
    seedSession();
    await renderApp('/arkadaslar');
    await fireEvent.press(await screen.findByTestId(`friend-${CAN.id}-open`));
    await fireEvent.press(await screen.findByTestId('person-menu'));
    await fireEvent.press(screen.getByTestId('person-menu-block'));
    expect(screen.getByText(BLOCK_TEXTS.title('Can Demir'))).toBeTruthy();
    expect(screen.getByText(BLOCK_TEXTS.bodyNotFriend)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('block-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId('person-header')).toBeNull());
    expect(screen.getByText(BLOCK_TEXTS.done('Can Demir'))).toBeTruthy();
    // Arkadaş listesi kopyasından da kalkar.
    await waitFor(() => expect(screen.queryByTestId(`friend-${CAN.id}`)).toBeNull());
  });

  it('P-22 arkadaş: metin arkadaş hâli; arkadaşlık, istekler ve aramadaki kopyalar düzelir', async () => {
    const server = moderationServer();
    profileRoute(server, CAN, 'FRIEND');
    seedSession();
    appQueryClient.setQueryData(SOCIAL_KEYS.search('can'), [
      { user: CAN, relationship: { status: 'FRIEND', requestId: null } },
      { user: BURAK, relationship: { status: 'NONE', requestId: null } },
    ]);
    await renderApp(`/kisi/${CAN.id}`);
    await fireEvent.press(await screen.findByTestId('person-menu'));
    await fireEvent.press(screen.getByTestId('person-menu-block'));
    expect(screen.getByText(BLOCK_TEXTS.bodyFriend)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('block-dialog-confirm'));
    await waitFor(() => expect(screen.getByText(BLOCK_TEXTS.done('Can Demir'))).toBeTruthy());
    const search = appQueryClient.getQueryData<{ user: { id: string } }[]>(
      SOCIAL_KEYS.search('can'),
    );
    expect(search?.map((row) => row.user.id)).toEqual([BURAK.id]);
    expect(appQueryClient.getQueryData(SOCIAL_KEYS.userShares(CAN.id))).toBeUndefined();
  });

  it('404: "Bu hesap artık görüntülenemiyor.", "Engelle" pasif; bağlantı yok: "Tekrar dene"', async () => {
    let calls = 0;
    const server = moderationServer({
      block: () => {
        calls += 1;
        if (calls === 1) return networkFailure();
        return Promise.resolve(apiError(404, 'NOT_FOUND', 'Bulunamadı.'));
      },
    });
    seedSession();
    await renderApp('/');
    await openFeedMenu(1);
    await fireEvent.press(screen.getByTestId('share-menu-block'));
    await fireEvent.press(screen.getByTestId('block-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('block-dialog-retry')).toBeTruthy(), {
      timeout: 10_000,
    });
    expect(screen.getByText(BLOCK_TEXTS.offline)).toBeTruthy();
    const feedReads = requestsTo(server, '/feed').length;
    await fireEvent.press(screen.getByTestId('block-dialog-retry'));
    await waitFor(() => expect(screen.getByText(BLOCK_TEXTS.notFound)).toBeTruthy());
    expect(screen.queryByTestId('block-dialog-retry')).toBeNull();
    expect(screen.getByTestId('block-dialog-confirm')).toBeDisabled();
    // Kartlar akışta kalır; akış sunucudan yeniden okunur.
    expect(screen.getByTestId(`share-${sid(1)}`, HIDDEN)).toBeTruthy();
    await waitFor(() => expect(requestsTo(server, '/feed').length).toBeGreaterThan(feedReads));
  });

  it('engellenen kişinin kapalı profil kaydı silinir (diskte kalmaz)', async () => {
    moderationServer();
    seedSession();
    appQueryClient.setQueryData(SOCIAL_KEYS.user(MEHMET.id), {
      user: MEHMET,
      relationship: { status: 'FRIEND', requestId: null },
      isMe: false,
    });
    await renderApp('/');
    await openFeedMenu(1);
    await fireEvent.press(screen.getByTestId('share-menu-block'));
    await fireEvent.press(screen.getByTestId('block-dialog-confirm'));
    await waitFor(() => expect(screen.getByText(BLOCK_TEXTS.done('Mehmet'))).toBeTruthy());
    expect(appQueryClient.getQueryData(SOCIAL_KEYS.user(MEHMET.id))).toBeUndefined();
  });

  it('arkadaşlık isteği sürerken engellenirse geç gelen yanıt profile "İstek gönderildi" (REQUEST_SENT) yazmaz', async () => {
    const pending = deferred();
    const server = moderationServer();
    profileRoute(server, CAN, 'NONE');
    addRoutes(server, (request, path) =>
      path === '/friend-requests' && request.method === 'POST' ? pending.promise : null,
    );
    seedSession();
    await renderApp(`/kisi/${CAN.id}`);
    await waitFor(() => expect(screen.getByTestId('person-header')).toBeTruthy());
    const before = appQueryClient.getQueryData<{ relationship: { status: string } }>(
      SOCIAL_KEYS.user(CAN.id),
    );
    expect(before?.relationship.status).toBe('NONE');
    await fireEvent.press(screen.getByText('Arkadaş ekle'));
    await waitFor(() => expect(requestsTo(server, '/friend-requests', 'POST')).toHaveLength(1));
    await act(async () => {
      noteUserBlocked(CAN.id);
    });
    await act(async () => {
      pending.resolve(jsonResponse(201, { result: 'REQUEST_SENT', request: { id: uid(99) } }));
      await jest.advanceTimersByTimeAsync(10);
    });
    const after = appQueryClient.getQueryData<{ relationship: { status: string } }>(
      SOCIAL_KEYS.user(CAN.id),
    );
    expect(after?.relationship.status ?? 'NONE').not.toBe('REQUEST_SENT');
  });

  it('429: API metni, "Engelle" Retry-After dolana kadar pasif; pencere kapanıp açılınca kilit sürer', async () => {
    const server = moderationServer({
      block: () => rateLimited('RATE_LIMITED', 'Çok fazla istek gönderdin.', 20),
    });
    seedSession();
    await renderApp('/');
    await openFeedMenu(1);
    await fireEvent.press(screen.getByTestId('share-menu-block'));
    await fireEvent.press(screen.getByTestId('block-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('block-dialog-error')).toBeTruthy());
    expect(screen.getByTestId('block-dialog-confirm')).toBeDisabled();
    // Vazgeç → başka kişinin paylaşımından yeniden aç: kilit ve metin sürer.
    await fireEvent.press(screen.getByTestId('block-dialog-cancel'));
    await waitFor(() => expect(screen.queryByTestId('block-dialog')).toBeNull());
    await openFeedMenu(3);
    await fireEvent.press(screen.getByTestId('share-menu-block'));
    expect(screen.getByText(ERROR_CODES.RATE_LIMITED.message)).toBeTruthy();
    expect(screen.getByTestId('block-dialog-confirm')).toBeDisabled();
    expect(requestsTo(server, '/blocks', 'POST')).toHaveLength(1);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(21_000);
    });
    expect(screen.getByTestId('block-dialog-confirm')).not.toBeDisabled();
  });

  it('M-01 sonucu "Bu kişiyi de engelle" (P-22) → M-02 → şikayet penceresi ve profil kapanır', async () => {
    const server = moderationServer({
      report: () => jsonResponse(201, { status: 'RECEIVED', offerBlock: true }),
    });
    profileRoute(server, CAN, 'FRIEND');
    seedSession();
    await renderApp('/arkadaslar');
    await fireEvent.press(await screen.findByTestId(`friend-${CAN.id}-open`));
    await fireEvent.press(await screen.findByTestId('person-menu'));
    await fireEvent.press(screen.getByTestId('person-menu-report'));
    await waitFor(() => expect(screen.getByTestId('screen-report')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('report-reason-SPAM_OR_FAKE_ACCOUNT'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await fireEvent.press(await screen.findByTestId('report-block'));
    expect(screen.getByText(BLOCK_TEXTS.bodyFriend)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('block-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId('screen-report')).toBeNull());
    await waitFor(() => expect(screen.queryByTestId('person-header')).toBeNull());
    expect(screen.getByTestId('friends-search')).toBeTruthy();
    expect(requestsTo(server, '/blocks', 'POST')).toHaveLength(1);
  });

  it('engellenen kişinin profili sonradan açılırsa kendiliğinden kapanmaz (sunucunun 404 metni)', async () => {
    const server = moderationServer();
    addRoutes(server, (_r, path) =>
      path === `/users/${CAN.id}` ? apiError(404, 'NOT_FOUND', 'Bulunamadı.') : null,
    );
    seedSession();
    // Engel bu ekran açılmadan önce oldu.
    noteUserBlocked(CAN.id);
    await renderApp(`/kisi/${CAN.id}`);
    await waitFor(() => expect(screen.getByTestId('person-not-found')).toBeTruthy());
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByTestId('person-not-found')).toBeTruthy();
  });
});

// ---------- Kullanıcıya bağlılık ----------

describe('Şikayet ve engel verisi kullanıcıya bağlı', () => {
  it('çıkışta şikayet kilidi, engel listesi ve açık pencere silinir', async () => {
    moderationServer({
      report: () => rateLimited('REPORT_LIMIT', 'Şimdilik şikayet sınırına ulaştın.', 600),
    });
    seedSession();
    await renderApp('/');
    await openShareReport(1);
    await fireEvent.press(screen.getByTestId('report-reason-SPAM'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(getReportLockForTests()).not.toBeNull());
    appQueryClient.setQueryData(BLOCK_KEYS.blocks, {
      pages: [{ items: [{ id: CAN.id, user: CAN, blockedAt: '' }], nextCursor: null }],
      pageParams: [null],
    });
    await act(async () => {
      await signOutLocally(appQueryClient);
    });
    expect(getReportLockForTests()).toBeNull();
    expect(appQueryClient.getQueryData(BLOCK_KEYS.blocks)).toBeUndefined();
    await waitFor(() => expect(screen.queryByTestId('block-dialog')).toBeNull());
  });
});
