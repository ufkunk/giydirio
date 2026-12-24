// M6c: M-03 Şikayetler, M-04 Şikayet kaydı, M-05 Askıdaki hesaplar (sözleşme 16.1-16.7, 6.8);
// girişler Y-01 Ayarlar > Moderasyon. Yalnız MODERATOR / OWNER; moderasyon verisi kalıcı önbelleğe
// yazılmaz; eylem hataları K8 sırasıyla (404 → 409 CASE_CLOSED → 409 ACTION_NOT_AVAILABLE → 403).
import { ERROR_CODES } from '@kombin/contract';
import { act, fireEvent, screen, waitFor, within } from 'expo-router/testing-library';
import { deadlineOf } from '../src/moderation/CaseParts';
import { MODERATION_KEYS } from '../src/moderation/moderatorApi';
import { CASES_TEXTS, CASE_TEXTS, SUSPENDED_TEXTS } from '../src/moderation/texts';
import { appQueryClient, isPersistedQueryKey } from '../src/query/queryClient';
import { SHARE_KEYS } from '../src/share/api';
import { renderApp, resetApp, seedSession } from './appHarness';
import { jsonResponse, type RecordedRequest } from './helpers';
import { apiError, startOutfitServer, type OutfitServer } from './outfitFixtures';
import { media } from './wardrobeFixtures';

beforeEach(async () => {
  await resetApp();
});

const realSetImmediate = (
  jest.requireActual('timers') as { setImmediate: (done: () => void) => unknown }
).setImmediate;
const realSetTimeout = (
  jest.requireActual('timers') as { setTimeout: (done: () => void, ms: number) => unknown }
).setTimeout;

afterEach(async () => {
  appQueryClient.clear();
  await act(async () => {
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  });
});

const HOUR = 3_600_000;
const MINUTE = 60_000;

function cid(n: number): string {
  return `9c9c9c9c-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function uid(n: number): string {
  return `7a1b2c3d-0000-4a6b-8c7d-${String(n).padStart(12, '0')}`;
}

function sid(n: number): string {
  return `5a5a5a5a-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

type Route = (
  request: RecordedRequest,
  path: string,
) => Response | Promise<Response> | null | undefined;

function addRoutes(server: OutfitServer, route: Route) {
  const previous = server.handle;
  server.handle = (request, path) => {
    const [pathname = path] = path.split('?');
    return (route(request, pathname) as Response | null | undefined) ?? previous(request, path);
  };
}

function requestsTo(server: OutfitServer, path: string, method?: string) {
  return server.requests.filter(
    (request) =>
      request.url.split('/api/v1')[1]?.split('?')[0] === path &&
      (method === undefined || request.method === method),
  );
}

const networkFailure = () => Promise.reject(new TypeError('Network request failed'));

function page(items: unknown[], nextCursor: string | null = null) {
  return jsonResponse(200, { items, nextCursor });
}

function caseCore(
  n: number,
  changes: Partial<{
    targetType: 'SHARE' | 'USER';
    targetUsername: string;
    leftMs: number;
    reportCount: number;
    autoHidden: boolean;
    contentDeleted: boolean;
    conflictFlag: 'NONE' | 'ABOUT_SELF' | 'OWN_REPORT';
  }> = {},
) {
  const left = changes.leftMs ?? 20 * HOUR;
  const deadline = Date.now() + left;
  return {
    id: cid(n),
    targetType: changes.targetType ?? 'SHARE',
    targetUsername: changes.targetUsername ?? 'burak_s',
    firstReportAt: new Date(deadline - 24 * HOUR).toISOString(),
    deadlineAt: new Date(deadline).toISOString(),
    reportCount: changes.reportCount ?? 1,
    autoHidden: changes.autoHidden ?? false,
    contentDeleted: changes.contentDeleted ?? false,
    conflictFlag: changes.conflictFlag ?? 'NONE',
  };
}

const LIST = () => [
  {
    ...caseCore(1, { leftMs: -5 * MINUTE, reportCount: 4, autoHidden: true }),
    reasons: [
      { reason: 'NUDITY_SEXUAL', count: 3 },
      { reason: 'SPAM', count: 1 },
    ],
  },
  {
    ...caseCore(2, {
      targetType: 'USER',
      targetUsername: 'deniz_ar',
      leftMs: 3 * HOUR + 14 * MINUTE,
    }),
    reasons: [{ reason: 'HARASSMENT', count: 1 }],
  },
  {
    ...caseCore(3, {
      targetUsername: 'selin_oz',
      leftMs: 9 * HOUR + 49 * MINUTE,
      reportCount: 3,
      autoHidden: true,
      contentDeleted: true,
    }),
    reasons: [
      { reason: 'HATE_SPEECH', count: 2 },
      { reason: 'OTHER', count: 1 },
    ],
  },
  {
    ...caseCore(4, { targetUsername: 'ayse_k', conflictFlag: 'ABOUT_SELF' }),
    reasons: [{ reason: 'SPAM', count: 1 }],
  },
];

function shareCaseDetail(actions = ['DISMISS', 'REMOVE_SHARE', 'SUSPEND']) {
  return {
    case: {
      ...caseCore(1, { leftMs: -5 * MINUTE, reportCount: 2, autoHidden: true }),
      share: {
        id: sid(1),
        caption: 'Hafta sonu için siyah beyaz, rahat bir şey.',
        createdAt: '2026-12-10T18:14:00.000Z',
        photo: media(1),
        items: [
          { copy: { ...media(3), sizes: ['small'] }, category: 'BOTTOM', position: 1 },
          { copy: { ...media(2), sizes: ['small'] }, category: 'TOP', position: 0 },
        ],
      },
      user: null,
      reports: [
        {
          reason: 'NUDITY_SEXUAL',
          description: 'Fotoğrafın arka planında uygunsuz bir görüntü var.',
          createdAt: '2026-12-11T04:15:00.000Z',
          friendRequests30d: null,
        },
        {
          reason: 'SPAM',
          description: '',
          createdAt: '2026-12-11T19:05:00.000Z',
          friendRequests30d: null,
        },
      ],
      availableActions: actions,
      targetIsModerator: false,
    },
  };
}

function userCaseDetail(
  shares = 2,
  actions = ['DISMISS', 'SUSPEND'],
  target: { displayName?: string; targetIsModerator?: boolean } = {},
) {
  return {
    case: {
      ...caseCore(2, { targetType: 'USER', targetUsername: 'deniz_ar', leftMs: 3 * HOUR }),
      share: null,
      user: {
        username: 'deniz_ar',
        displayName: target.displayName ?? 'Deniz Arslan',
        shares: Array.from({ length: shares }, (_, i) => ({
          id: sid(10 + i),
          caption: `Paylaşım ${i + 1}`,
          createdAt: '2026-12-09T10:00:00.000Z',
          photo: media(10 + i),
          items: [],
        })),
      },
      reports: [
        {
          reason: 'HARASSMENT',
          description: 'Gece yarısı sürekli istek gönderip geri çekiyor.',
          createdAt: '2026-12-11T09:55:00.000Z',
          friendRequests30d: 7,
        },
      ],
      availableActions: actions,
      targetIsModerator: target.targetIsModerator ?? false,
    },
  };
}

interface ModOptions {
  role?: 'MODERATOR' | 'OWNER' | 'USER';
  cases?: () => Response | Promise<Response>;
  detail?: (id: string) => Response | Promise<Response>;
  action?: (id: string, action: string) => Response | Promise<Response>;
  suspended?: () => Response | Promise<Response>;
  unsuspend?: (userId: string) => Response | Promise<Response>;
  openCases?: number | null;
}

/** Sahte sunucu: rozet, 16.1-16.7. Eylem başarılıysa kayıt listeden çıkar (sunucu gibi). */
function modServer(options: ModOptions = {}) {
  const server = startOutfitServer({ role: options.role ?? 'MODERATOR' });
  const closed = new Set<string>();
  let open = options.openCases === undefined ? 4 : options.openCases;
  addRoutes(server, (request, path) => {
    if (path === '/badges') {
      return jsonResponse(200, {
        pendingFriendRequests: 0,
        unreadNotifications: 0,
        openModerationCases: open,
      });
    }
    if (path === '/moderation/cases' && request.method === 'GET') {
      return options.cases ? options.cases() : page(LIST().filter((item) => !closed.has(item.id)));
    }
    const action = /^\/moderation\/cases\/([^/]+)\/(dismiss|remove-share|suspend)$/.exec(path);
    if (action && request.method === 'POST') {
      const [, id = '', name = ''] = action;
      const respond = async () => {
        const response = await (options.action
          ? options.action(id, name)
          : jsonResponse(200, {
              case: {
                id,
                status: 'RESOLVED',
                outcome: 'DISMISSED',
                resolvedAt: new Date().toISOString(),
              },
            }));
        if (response.status === 200) {
          closed.add(id);
          if (typeof open === 'number') open -= 1;
        }
        return response;
      };
      return respond();
    }
    const detail = /^\/moderation\/cases\/([^/]+)$/.exec(path);
    if (detail && request.method === 'GET') {
      const id = detail[1] ?? '';
      return options.detail
        ? options.detail(id)
        : jsonResponse(200, id === cid(2) ? userCaseDetail() : shareCaseDetail());
    }
    if (path === '/moderation/suspended-users') {
      return options.suspended ? options.suspended() : page(SUSPENDED);
    }
    const unsuspend = /^\/moderation\/suspended-users\/([^/]+)\/unsuspend$/.exec(path);
    if (unsuspend && request.method === 'POST') {
      return options.unsuspend
        ? options.unsuspend(unsuspend[1] ?? '')
        : new Response(null, { status: 204 });
    }
    return null;
  });
  return server;
}

const SUSPENDED = [
  {
    userId: uid(1),
    username: 'ali_k',
    displayName: 'Ali Kaya',
    suspendedAt: '2026-12-09T11:20:00.000Z',
    suspendedByUsername: 'ayse_k',
    suspendedByDeleted: false,
    canUnsuspend: true,
  },
  {
    userId: uid(2),
    username: 'burak_s',
    displayName: 'Burak Şahin',
    suspendedAt: '2026-12-02T07:05:00.000Z',
    suspendedByUsername: 'ayse_k',
    suspendedByDeleted: false,
    canUnsuspend: false,
  },
  {
    userId: uid(3),
    username: 'selin_oz',
    displayName: 'Selin Öz',
    suspendedAt: '2026-11-18T20:41:00.000Z',
    suspendedByUsername: null,
    suspendedByDeleted: false,
    canUnsuspend: true,
  },
];

async function openCases(server: OutfitServer) {
  seedSession();
  await renderApp('/ayarlar');
  await waitFor(() => expect(screen.getByTestId('settings-reports')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('settings-reports'));
  await waitFor(() => expect(screen.getByTestId(`case-${cid(1)}`)).toBeTruthy());
  return server;
}

async function openCase(server: OutfitServer, n: number) {
  await openCases(server);
  await fireEvent.press(screen.getByTestId(`case-${cid(n)}`));
  await waitFor(() => expect(screen.getByTestId('case-opened')).toBeTruthy());
}

describe('kalan süre', () => {
  it('4 saatten fazla gri, 4 saatten az uyarı, dolunca "Süre geçti"; 1 saatten az yalnız dakika', () => {
    const now = Date.UTC(2026, 11, 12, 9, 41);
    const at = (ms: number) => new Date(now + ms).toISOString();
    expect(deadlineOf(at(18 * HOUR + 40 * MINUTE), now)).toEqual({
      kind: 'normal',
      hours: 18,
      minutes: 40,
    });
    expect(deadlineOf(at(4 * HOUR), now).kind).toBe('normal');
    expect(deadlineOf(at(3 * HOUR + 59 * MINUTE), now)).toEqual({
      kind: 'warn',
      hours: 3,
      minutes: 59,
    });
    expect(deadlineOf(at(12 * MINUTE), now)).toEqual({ kind: 'warn', hours: 0, minutes: 12 });
    expect(CASES_TEXTS.remaining(0, 12)).toBe('12 dk kaldı');
    expect(CASES_TEXTS.remaining(3, 14)).toBe('3 sa 14 dk kaldı');
    expect(deadlineOf(at(0), now).kind).toBe('overdue');
    expect(deadlineOf(at(-HOUR), now).kind).toBe('overdue');
  });
});

describe('M-03 Şikayetler', () => {
  it('Y-01 satırından açılır; eskiden yeniye satırlar, nedenler, kalan süre ve işaretler', async () => {
    const server = await openCases(modServer());
    expect(screen.getByText(CASES_TEXTS.intro)).toBeTruthy();

    const first = within(screen.getByTestId(`case-${cid(1)}`));
    expect(first.getByText('@burak_s')).toBeTruthy();
    expect(first.getByText('Paylaşım · 4 şikayet')).toBeTruthy();
    expect(first.getByText('Çıplaklık veya cinsel içerik (3) · Spam (1)')).toBeTruthy();
    expect(first.getByText('Süre geçti')).toBeTruthy();
    expect(first.getByText('Otomatik gizlendi')).toBeTruthy();

    const second = within(screen.getByTestId(`case-${cid(2)}`));
    expect(second.getByText('Kullanıcı · 1 şikayet')).toBeTruthy();
    // Kullanıcı kaydında HARASSMENT "Taciz" (paylaşımda "Taciz veya zorbalık").
    expect(second.getByText('Taciz (1)')).toBeTruthy();
    expect(second.getByText('3 sa 14 dk kaldı')).toBeTruthy();
    expect(screen.getByTestId(`deadline-${cid(2)}`)).toHaveProp(
      'accessibilityLabel',
      'Kalan süre 3 saat 14 dakika, uyarı',
    );

    const third = within(screen.getByTestId(`case-${cid(3)}`));
    expect(third.getByText('9 sa 49 dk kaldı')).toBeTruthy();
    expect(third.getByText('İçerik silindi')).toBeTruthy();
    expect(within(screen.getByTestId(`case-${cid(4)}`)).getByText('Kendi hakkında')).toBeTruthy();

    // Listede fotoğraf yok (16.1 medya döndürmez); liste açmak görüntüleme kaydı üretmez.
    expect(requestsTo(server, `/moderation/cases/${cid(1)}`)).toHaveLength(0);
    // Moderasyon verisi kalıcı önbelleğe yazılmaz.
    expect(isPersistedQueryKey(MODERATION_KEYS.cases)).toBe(false);
    expect(isPersistedQueryKey(MODERATION_KEYS.case(cid(1)))).toBe(false);
    expect(isPersistedQueryKey(MODERATION_KEYS.suspended)).toBe(false);
  });

  it('boş: "Bekleyen şikayet yok."; bağlantı yok: kutu + "Tekrar dene"', async () => {
    let fail = true;
    const server = modServer({
      cases: () => (fail ? (networkFailure() as unknown as Response) : page([])),
    });
    seedSession();
    await renderApp('/sikayetler');
    await waitFor(() => expect(screen.getByTestId('cases-error')).toBeTruthy(), {
      timeout: 10_000,
    });
    expect(screen.getByText(CASES_TEXTS.offline)).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByTestId('cases-error-retry'));
    await waitFor(() => expect(screen.getByText(CASES_TEXTS.emptyTitle)).toBeTruthy());
    expect(requestsTo(server, '/moderation/cases').length).toBeGreaterThanOrEqual(2);
  });

  it('403 FORBIDDEN (rol düştü): ekran kapanır, /me yeniden okunur', async () => {
    const server = modServer({
      cases: () => apiError(403, 'FORBIDDEN', ERROR_CODES.FORBIDDEN.message),
    });
    seedSession();
    await renderApp('/ayarlar');
    await waitFor(() => expect(screen.getByTestId('settings-reports')).toBeTruthy());
    const meBefore = requestsTo(server, '/me', 'GET').length;
    await fireEvent.press(screen.getByTestId('settings-reports'));
    await waitFor(() => expect(screen.queryByTestId('screen-cases')).toBeNull());
    expect(screen.getByTestId('screen-settings')).toBeTruthy();
    await waitFor(() => expect(requestsTo(server, '/me', 'GET').length).toBeGreaterThan(meBefore));
  });

  it('USER rolünde ekran istek atmadan kapanır', async () => {
    const server = modServer({ role: 'USER' });
    seedSession();
    await renderApp('/sikayetler');
    await waitFor(() => expect(screen.queryByTestId('screen-cases')).toBeNull());
    expect(requestsTo(server, '/moderation/cases')).toHaveLength(0);
  });
});

describe('M-04 Şikayet kaydı', () => {
  it('paylaşım kaydı: bilgi satırı, fotoğraf (önbelleksiz), kopyalar, açıklama, şikayetler; yalnız izinli eylemler', async () => {
    const server = modServer({
      detail: () => jsonResponse(200, shareCaseDetail(['DISMISS', 'REMOVE_SHARE'])),
    });
    await openCase(server, 1);
    expect(screen.getByText(CASE_TEXTS.opened)).toBeTruthy();
    expect(screen.getByText('Paylaşım şikayeti · 2 şikayet')).toBeTruthy();
    expect(screen.getByText(CASE_TEXTS.sharedLabel)).toBeTruthy();
    expect(screen.getByText('Hafta sonu için siyah beyaz, rahat bir şey.')).toBeTruthy();
    expect(screen.getByTestId('case-share-photo')).toHaveProp('cachePolicy', 'none');
    expect(screen.getByLabelText('Üst')).toBeTruthy();
    expect(screen.getByLabelText('Alt')).toBeTruthy();

    const reports = within(screen.getByTestId('case-reports'));
    expect(screen.getByText(CASE_TEXTS.reportsLabel(2))).toBeTruthy();
    expect(reports.getByText('Çıplaklık veya cinsel içerik')).toBeTruthy();
    expect(reports.getByText('Fotoğrafın arka planında uygunsuz bir görüntü var.')).toBeTruthy();
    expect(reports.getByText(CASE_TEXTS.noDescription)).toBeTruthy();

    expect(screen.getByTestId('case-action-DISMISS')).toBeTruthy();
    expect(screen.getByTestId('case-action-REMOVE_SHARE')).toBeTruthy();
    expect(screen.queryByTestId('case-action-SUSPEND')).toBeNull();
    expect(screen.getByText(CASE_TEXTS.decisionHelp)).toBeTruthy();
    // Açılış tek görüntüleme kaydı.
    expect(requestsTo(server, `/moderation/cases/${cid(1)}`)).toHaveLength(1);
  });

  it('Reddet: onay metni (otomatik gizli) → POST dismiss → M-03, kayıt listeden çıkar, bildirim, rozet yenilenir', async () => {
    const server = modServer();
    // Ana sekmeler takılıyken (rozet yoklaması açık) Profil > Ayarlar > Şikayetler.
    seedSession();
    await renderApp('/profil');
    await waitFor(() => expect(requestsTo(server, '/badges').length).toBeGreaterThan(0));
    await fireEvent.press(screen.getByTestId('open-settings'));
    await waitFor(() =>
      expect(
        screen.getByTestId('settings-reports-badge', { includeHiddenElements: true }),
      ).toHaveTextContent('4'),
    );
    await fireEvent.press(screen.getByTestId('settings-reports'));
    await waitFor(() => expect(screen.getByTestId(`case-${cid(1)}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`case-${cid(1)}`));
    await waitFor(() => expect(screen.getByTestId('case-opened')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('case-action-DISMISS'));
    await waitFor(() => expect(screen.getByText(CASE_TEXTS.dismissTitle)).toBeTruthy());
    expect(
      screen.getByText(
        'Kayıttaki 2 şikayet kapanır, paylaşım kalır. Otomatik gizlenen paylaşım arkadaşlarına yeniden görünür.',
      ),
    ).toBeTruthy();
    const badgeCalls = requestsTo(server, '/badges').length;
    await fireEvent.press(screen.getByTestId('case-dialog-confirm'));
    await waitFor(() => expect(screen.getByText(CASES_TEXTS.dismissed)).toBeTruthy());
    expect(requestsTo(server, `/moderation/cases/${cid(1)}/dismiss`, 'POST')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByTestId(`case-${cid(1)}`)).toBeNull());
    expect(screen.getByTestId(`case-${cid(2)}`)).toBeTruthy();
    await waitFor(() => expect(requestsTo(server, '/badges').length).toBeGreaterThan(badgeCalls));
    // Y-01'e dönünce Şikayetler rozeti güncel sayıyı gösterir.
    await fireEvent.press(screen.getByLabelText('Geri'));
    await waitFor(() =>
      expect(
        screen.getByTestId('settings-reports-badge', { includeHiddenElements: true }),
      ).toHaveTextContent('3'),
    );
  });

  it('Kaldır onayında bildirim metni birebir; askıya al onayı paylaşım kaydında ek cümleyle', async () => {
    const server = modServer();
    await openCase(server, 1);
    await fireEvent.press(screen.getByTestId('case-action-REMOVE_SHARE'));
    await waitFor(() => expect(screen.getByText(CASE_TEXTS.removeTitle)).toBeTruthy());
    expect(screen.getByText(CASE_TEXTS.removeBody)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('case-dialog-cancel'));
    await waitFor(() => expect(screen.queryByText(CASE_TEXTS.removeTitle)).toBeNull());

    await fireEvent.press(screen.getByTestId('case-action-SUSPEND'));
    await waitFor(() => expect(screen.getByText('@burak_s askıya alınsın mı?')).toBeTruthy());
    expect(
      screen.getByText(
        'Bütün oturumları kapanır; paylaşımları, profili ve arkadaş listelerindeki yeri kimseye görünmez. Bu paylaşım askı kaldırılsa da arkadaşlarına geri dönmez.',
      ),
    ).toBeTruthy();
    await fireEvent.press(screen.getByTestId('case-dialog-confirm'));
    await waitFor(() => expect(screen.getByText(CASES_TEXTS.suspended)).toBeTruthy());
    expect(requestsTo(server, `/moderation/cases/${cid(1)}/suspend`, 'POST')).toHaveLength(1);
  });

  it('kullanıcı kaydı: ad, ızgara (dokununca büyük görünüm), 30 gün istek sayısı; Kaldır yok', async () => {
    const server = modServer();
    await openCase(server, 2);
    expect(screen.getByText('Deniz Arslan')).toBeTruthy();
    expect(screen.getByText('@deniz_ar')).toBeTruthy();
    expect(screen.getByText('Kullanıcı şikayeti · 1 şikayet')).toBeTruthy();
    expect(screen.getByText(CASE_TEXTS.userSharesLabel(2))).toBeTruthy();
    expect(screen.getByText('Taciz')).toBeTruthy();
    expect(
      screen.getByText('Son 30 günde şikayet edene 7 arkadaşlık isteği gönderdi.'),
    ).toBeTruthy();
    expect(screen.queryByTestId('case-action-REMOVE_SHARE')).toBeNull();

    await fireEvent.press(screen.getByTestId(`case-tile-${sid(11)}`));
    await waitFor(() => expect(screen.getByTestId('case-open-share')).toBeTruthy());
    expect(screen.getByText('Paylaşım 2')).toBeTruthy();
    expect(screen.getByTestId('case-open-share-photo')).toHaveProp('cachePolicy', 'none');

    // Kullanıcı kaydında askı onayında paylaşım cümlesi yok; reddet onayında "paylaşım kalır" yok.
    await fireEvent.press(screen.getByTestId('case-action-SUSPEND'));
    await waitFor(() => expect(screen.getByText('@deniz_ar askıya alınsın mı?')).toBeTruthy());
    expect(screen.getByText(CASE_TEXTS.suspendBody(false, false))).toBeTruthy();
    await fireEvent.press(screen.getByTestId('case-dialog-cancel'));
    await fireEvent.press(screen.getByTestId('case-action-DISMISS'));
    await waitFor(() => expect(screen.getByText('Kayıttaki 1 şikayet kapanır.')).toBeTruthy());
  });

  it('kullanıcı kaydında paylaşım yok: "Şikayet edene görünen paylaşım yok."', async () => {
    const server = modServer({ detail: () => jsonResponse(200, userCaseDetail(0)) });
    await openCase(server, 2);
    expect(screen.getByText(CASE_TEXTS.userSharesLabel(0))).toBeTruthy();
    expect(screen.getByText(CASE_TEXTS.noUserShares)).toBeTruthy();
  });

  it('içerik silinmiş paylaşım kaydı: kutu, fotoğraf yok', async () => {
    const detail = shareCaseDetail(['DISMISS', 'SUSPEND']);
    const server = modServer({
      detail: () =>
        jsonResponse(200, {
          case: { ...detail.case, share: null, contentDeleted: true },
        }),
    });
    await openCase(server, 1);
    expect(screen.getByText(CASE_TEXTS.contentDeleted)).toBeTruthy();
    expect(screen.queryByTestId('case-share')).toBeNull();
    expect(screen.queryByTestId('case-action-REMOVE_SHARE')).toBeNull();
  });

  it('409 CASE_CLOSED: kutu, düğmeler kalkar, "Listeye dön"; kayıt M-03 listesinden çıkar', async () => {
    const server = modServer({
      action: () => apiError(409, 'CASE_CLOSED', ERROR_CODES.CASE_CLOSED.message),
    });
    await openCase(server, 1);
    await fireEvent.press(screen.getByTestId('case-action-DISMISS'));
    await fireEvent.press(screen.getByTestId('case-dialog-confirm'));
    await waitFor(() => expect(screen.getByText(CASE_TEXTS.caseClosed)).toBeTruthy());
    expect(screen.queryByTestId('case-decision')).toBeNull();
    await fireEvent.press(screen.getByTestId('case-back'));
    await waitFor(() => expect(screen.getByTestId('screen-cases')).toBeTruthy());
  });

  it('409 ACTION_NOT_AVAILABLE: kutu ve kayıt yeniden yüklenir (güncel eylemler)', async () => {
    let calls = 0;
    const server = modServer({
      detail: () => {
        calls += 1;
        return jsonResponse(
          200,
          calls === 1 ? shareCaseDetail() : shareCaseDetail(['DISMISS', 'SUSPEND']),
        );
      },
      action: () => apiError(409, 'ACTION_NOT_AVAILABLE', ERROR_CODES.ACTION_NOT_AVAILABLE.message),
    });
    await openCase(server, 1);
    await fireEvent.press(screen.getByTestId('case-action-REMOVE_SHARE'));
    await fireEvent.press(screen.getByTestId('case-dialog-confirm'));
    await waitFor(() => expect(screen.getByText(CASE_TEXTS.notAvailable)).toBeTruthy());
    await waitFor(() => expect(screen.queryByTestId('case-action-REMOVE_SHARE')).toBeNull());
    expect(screen.getByTestId('case-action-DISMISS')).toBeTruthy();
    expect(requestsTo(server, `/moderation/cases/${cid(1)}`, 'GET')).toHaveLength(2);
  });

  it('403 FORBIDDEN: "Bu işlem için yetkin yok."; /me yeniden okunur', async () => {
    const server = modServer({
      action: () => apiError(403, 'FORBIDDEN', ERROR_CODES.FORBIDDEN.message),
    });
    await openCase(server, 1);
    const meBefore = requestsTo(server, '/me', 'GET').length;
    await fireEvent.press(screen.getByTestId('case-action-SUSPEND'));
    await fireEvent.press(screen.getByTestId('case-dialog-confirm'));
    await waitFor(() => expect(screen.getByText(CASE_TEXTS.forbidden)).toBeTruthy());
    await waitFor(() => expect(requestsTo(server, '/me', 'GET').length).toBeGreaterThan(meBefore));
  });

  it('eylemde 404: "Kayıt açılamadı" görünümü', async () => {
    const server = modServer({ action: () => apiError(404, 'NOT_FOUND', 'Bulunamadı.') });
    await openCase(server, 1);
    await fireEvent.press(screen.getByTestId('case-action-DISMISS'));
    await fireEvent.press(screen.getByTestId('case-dialog-confirm'));
    await waitFor(() => expect(screen.getByText(CASE_TEXTS.notFoundTitle)).toBeTruthy());
    expect(screen.getByText(CASE_TEXTS.notFoundBody)).toBeTruthy();
  });

  it('bağlantı yok: kutu + "Tekrar dene" aynı eylemi yineler', async () => {
    let fail = true;
    const server = modServer({
      action: (id) =>
        fail
          ? (networkFailure() as unknown as Response)
          : jsonResponse(200, {
              case: {
                id,
                status: 'RESOLVED',
                outcome: 'SHARE_REMOVED',
                resolvedAt: new Date().toISOString(),
              },
            }),
    });
    await openCase(server, 1);
    await fireEvent.press(screen.getByTestId('case-action-REMOVE_SHARE'));
    await fireEvent.press(screen.getByTestId('case-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('case-problem-retry')).toBeTruthy());
    expect(within(screen.getByTestId('case-problem')).getByText(CASE_TEXTS.offline)).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByTestId('case-problem-retry'));
    await waitFor(() => expect(screen.getByText(CASES_TEXTS.shareRemoved)).toBeTruthy());
    expect(
      requestsTo(server, `/moderation/cases/${cid(1)}/remove-share`, 'POST').length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('bağlantısız denemeden sonra yineleme 409 CASE_CLOSED: "kaydedilmiş olabilir", akış yeniden okunur', async () => {
    // İlk istek sunucuya ulaşıp kaydı kapatmış ama yanıt gelmemiş: yineleme CASE_CLOSED alır.
    let fail = true;
    const server = modServer({
      action: () =>
        fail
          ? (networkFailure() as unknown as Response)
          : apiError(409, 'CASE_CLOSED', ERROR_CODES.CASE_CLOSED.message),
    });
    await openCase(server, 1);
    await fireEvent.press(screen.getByTestId('case-action-REMOVE_SHARE'));
    await fireEvent.press(screen.getByTestId('case-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('case-problem-retry')).toBeTruthy());
    const invalidate = jest.spyOn(appQueryClient, 'invalidateQueries');
    fail = false;
    await fireEvent.press(screen.getByTestId('case-problem-retry'));
    // Y1j onaylı metin (düz dize).
    await waitFor(() =>
      expect(
        screen.getByText(
          'Bu şikayet zaten sonuçlandı. Kararın bağlantı kopmadan önce kaydedilmiş olabilir.',
        ),
      ).toBeTruthy(),
    );
    expect(screen.queryByText(CASE_TEXTS.caseClosed)).toBeNull();
    expect(screen.queryByTestId('case-decision')).toBeNull();
    expect(screen.getByTestId('case-back')).toBeTruthy();
    const keys = invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
    expect(keys).toContain(JSON.stringify(SHARE_KEYS.feed));
    expect(keys).toContain(JSON.stringify(MODERATION_KEYS.cases));
    expect(keys).toContain(JSON.stringify(MODERATION_KEYS.suspended));
    invalidate.mockRestore();
  });

  it('M-04 üstteyken M-03 60 sn yenilemesi durur; dönünce yeniden başlar', async () => {
    const server = modServer();
    await openCases(server);
    const interval = () =>
      appQueryClient
        .getQueryCache()
        .find({ queryKey: MODERATION_KEYS.cases })
        ?.observers.map((observer) => observer.options.refetchInterval);
    await waitFor(() => expect(interval()).toEqual([60_000]));
    await fireEvent.press(screen.getByTestId(`case-${cid(1)}`));
    await waitFor(() => expect(screen.getByTestId('case-opened')).toBeTruthy());
    await waitFor(() => expect(interval()).toEqual([false]));
    await fireEvent.press(screen.getByLabelText('Geri'));
    await waitFor(() => expect(screen.getByTestId('screen-cases')).toBeTruthy());
    await waitFor(() => expect(interval()).toEqual([60_000]));
  });

  it('açılışta 404: "Kayıt açılamadı" + "Listeye dön"', async () => {
    const server = modServer({ detail: () => apiError(404, 'NOT_FOUND', 'Bulunamadı.') });
    await openCases(server);
    await fireEvent.press(screen.getByTestId(`case-${cid(1)}`));
    await waitFor(() => expect(screen.getByText(CASE_TEXTS.notFoundTitle)).toBeTruthy());
    expect(screen.queryByText(CASE_TEXTS.opened)).toBeNull();
    await fireEvent.press(screen.getByTestId('case-back'));
    await waitFor(() => expect(screen.getByTestId('screen-cases')).toBeTruthy());
  });

  it('açılış bağlantı hatasında kendiliğinden yinelenmez (her açılış VIEW_CASE yazar); yalnız "Tekrar dene"', async () => {
    let fail = true;
    const server = modServer({
      detail: () =>
        fail ? (networkFailure() as unknown as Response) : jsonResponse(200, shareCaseDetail()),
    });
    await openCases(server);
    await fireEvent.press(screen.getByTestId(`case-${cid(1)}`));
    await waitFor(() => expect(screen.getByTestId('case-error')).toBeTruthy());
    const detailPath = `/moderation/cases/${cid(1)}`;
    expect(requestsTo(server, detailPath, 'GET')).toHaveLength(1);
    // Sunucu artık 200 dönüyor: genel kuraldaki yineleme (1 sn, 2 sn) olsaydı ikinci istek giderdi.
    fail = false;
    await act(async () => {
      await new Promise<void>((resolve) => realSetTimeout(resolve, 3_500));
    });
    expect(requestsTo(server, detailPath, 'GET')).toHaveLength(1);
    expect(screen.queryByTestId('case-opened')).toBeNull();

    await fireEvent.press(screen.getByTestId('case-error-retry'));
    await waitFor(() => expect(screen.getByTestId('case-opened')).toBeTruthy());
    expect(requestsTo(server, detailPath, 'GET')).toHaveLength(2);
  }, 15_000);

  it('hedef moderatörse askıya alma onayında "Moderatörlük yetkisi de kalkar."', async () => {
    const server = modServer({
      detail: () =>
        jsonResponse(200, userCaseDetail(0, ['DISMISS', 'SUSPEND'], { targetIsModerator: true })),
    });
    await openCase(server, 2);
    await fireEvent.press(screen.getByTestId('case-action-SUSPEND'));
    await waitFor(() => expect(screen.getByText('@deniz_ar askıya alınsın mı?')).toBeTruthy());
    expect(screen.getByText(CASE_TEXTS.suspendBody(false, true))).toBeTruthy();
    expect(CASE_TEXTS.suspendBody(false, true)).toContain('Moderatörlük yetkisi de kalkar.');
  });

  it('hedef moderatör değilse (ya da alan yoksa) cümle yazılmaz', async () => {
    const detail = userCaseDetail(0) as { case: Record<string, unknown> };
    delete detail.case.targetIsModerator;
    const server = modServer({ detail: () => jsonResponse(200, detail) });
    await openCase(server, 2);
    await fireEvent.press(screen.getByTestId('case-action-SUSPEND'));
    await waitFor(() =>
      expect(screen.getByText(CASE_TEXTS.suspendBody(false, false))).toBeTruthy(),
    );
    expect(screen.queryByText(/Moderatörlük yetkisi de kalkar\./)).toBeNull();
  });

  it('kullanıcı kaydında görünen ad boşsa başlıkta kullanıcı adı', async () => {
    const server = modServer({
      detail: () => jsonResponse(200, userCaseDetail(0, undefined, { displayName: '' })),
    });
    await openCase(server, 2);
    expect(screen.getByRole('header', { name: 'deniz_ar' })).toBeTruthy();
  });
});

describe('moderatör ekranlarında rol okunamadı', () => {
  it('/me önbellekte yokken hata verirse sonsuz iskelet yerine hata + "Tekrar dene"', async () => {
    let meFails = true;
    const server = modServer();
    addRoutes(server, (request, path) =>
      path === '/me' && request.method === 'GET' && meFails
        ? (networkFailure() as unknown as Response)
        : null,
    );
    seedSession();
    await renderApp('/sikayetler');
    await waitFor(() => expect(screen.getByTestId('cases-error')).toBeTruthy(), {
      timeout: 10_000,
    });
    expect(screen.queryByTestId('cases-loading')).toBeNull();
    expect(requestsTo(server, '/moderation/cases')).toHaveLength(0);
    meFails = false;
    await fireEvent.press(screen.getByTestId('cases-error-retry'));
    await waitFor(() => expect(screen.getByTestId(`case-${cid(1)}`)).toBeTruthy());
  }, 20_000);
});

describe('M-05 Askıdaki hesaplar', () => {
  async function openSuspended(server: OutfitServer) {
    seedSession();
    await renderApp('/ayarlar');
    await waitFor(() => expect(screen.getByTestId('settings-suspended')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('settings-suspended'));
    await waitFor(() => expect(screen.getByTestId(`suspended-${uid(1)}`)).toBeTruthy());
    return server;
  }

  it('satırlar: tarih, askıya alan ("bilinmiyor"), yetki yoksa neden satırı ve düğme yok', async () => {
    await openSuspended(modServer());
    const ali = within(screen.getByTestId(`suspended-${uid(1)}`));
    expect(ali.getByText('Ali Kaya')).toBeTruthy();
    expect(ali.getByText('@ali_k')).toBeTruthy();
    expect(ali.getByText(/^Askıya alındı: 9 Aralık 2026, \d\d:\d\d$/)).toBeTruthy();
    expect(ali.getByText('Askıya alan: @ayse_k')).toBeTruthy();
    expect(screen.getByTestId(`unsuspend-${uid(1)}`)).toBeTruthy();

    const burak = within(screen.getByTestId(`suspended-${uid(2)}`));
    expect(burak.getByText(SUSPENDED_TEXTS.ownerOnly)).toBeTruthy();
    expect(screen.queryByTestId(`unsuspend-${uid(2)}`)).toBeNull();

    expect(
      within(screen.getByTestId(`suspended-${uid(3)}`)).getByText('Askıya alan: bilinmiyor'),
    ).toBeTruthy();
  });

  it('askıyı açan moderatör hesabını sildiyse "Askıya alan: silinmiş moderatör" (rev. 1.12.10)', async () => {
    const rows = SUSPENDED.map((row) =>
      row.userId === uid(1) ? { ...row, suspendedByUsername: null, suspendedByDeleted: true } : row,
    );
    await openSuspended(modServer({ suspended: () => page(rows) }));
    const ali = within(screen.getByTestId(`suspended-${uid(1)}`));
    expect(ali.getByText('Askıya alan: silinmiş moderatör')).toBeTruthy();
    expect(ali.queryByText('Askıya alan: bilinmiyor')).toBeNull();
    // Moderatörü silinmemiş ama adı gelmeyen satır eski davranışı korur.
    expect(
      within(screen.getByTestId(`suspended-${uid(3)}`)).getByText('Askıya alan: bilinmiyor'),
    ).toBeTruthy();
    expect(SUSPENDED_TEXTS.suspendedBy(null, true)).toBe('Askıya alan: silinmiş moderatör');
    expect(SUSPENDED_TEXTS.suspendedBy('ayse_k', true)).toBe('Askıya alan: @ayse_k');
  });

  it('Askıyı kaldır: onay metni → 204 → satır kalkar, "Askı kaldırıldı."', async () => {
    const server = await openSuspended(modServer());
    await fireEvent.press(screen.getByTestId(`unsuspend-${uid(1)}`));
    await waitFor(() => expect(screen.getByText(SUSPENDED_TEXTS.confirmTitle)).toBeTruthy());
    expect(
      screen.getByText(
        '@ali_k yeniden giriş yapabilir; arkadaşlıkları ve paylaşımları yeniden görünür. Kurallara aykırı bulunan paylaşımı geri gelmez.',
      ),
    ).toBeTruthy();
    await fireEvent.press(screen.getByTestId('unsuspend-dialog-confirm'));
    await waitFor(() => expect(screen.getByText(SUSPENDED_TEXTS.done)).toBeTruthy());
    expect(screen.queryByTestId(`suspended-${uid(1)}`)).toBeNull();
    expect(
      requestsTo(server, `/moderation/suspended-users/${uid(1)}/unsuspend`, 'POST'),
    ).toHaveLength(1);
  });

  it('404: satır sessizce kalkar; 403: pencerede metin, onay pasif', async () => {
    await openSuspended(
      modServer({
        unsuspend: (userId) =>
          userId === uid(1)
            ? apiError(404, 'NOT_FOUND', 'Bulunamadı.')
            : apiError(403, 'FORBIDDEN', ERROR_CODES.FORBIDDEN.message),
      }),
    );
    await fireEvent.press(screen.getByTestId(`unsuspend-${uid(1)}`));
    await fireEvent.press(screen.getByTestId('unsuspend-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId(`suspended-${uid(1)}`)).toBeNull());
    expect(screen.queryByText(SUSPENDED_TEXTS.confirmTitle)).toBeNull();
    expect(screen.queryByText(SUSPENDED_TEXTS.done)).toBeNull();

    await fireEvent.press(screen.getByTestId(`unsuspend-${uid(3)}`));
    await fireEvent.press(screen.getByTestId('unsuspend-dialog-confirm'));
    await waitFor(() => expect(screen.getByText(SUSPENDED_TEXTS.forbidden)).toBeTruthy());
    expect(screen.getByTestId('unsuspend-dialog-confirm')).toBeDisabled();
  });

  it('bağlantı yok: pencere açık kalır, "Tekrar dene" yineler', async () => {
    let fail = true;
    const server = await openSuspended(
      modServer({
        unsuspend: () =>
          fail ? (networkFailure() as unknown as Response) : new Response(null, { status: 204 }),
      }),
    );
    await fireEvent.press(screen.getByTestId(`unsuspend-${uid(1)}`));
    await fireEvent.press(screen.getByTestId('unsuspend-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('unsuspend-dialog-retry')).toBeTruthy());
    fail = false;
    await fireEvent.press(screen.getByTestId('unsuspend-dialog-retry'));
    await waitFor(() => expect(screen.getByText(SUSPENDED_TEXTS.done)).toBeTruthy());
    expect(
      requestsTo(server, `/moderation/suspended-users/${uid(1)}/unsuspend`, 'POST'),
    ).toHaveLength(2);
  });

  it('boş: "Askıda hesap yok"', async () => {
    modServer({ suspended: () => page([]) });
    seedSession();
    await renderApp('/askidakiler');
    await waitFor(() => expect(screen.getByText(SUSPENDED_TEXTS.emptyTitle)).toBeTruthy());
  });
});
