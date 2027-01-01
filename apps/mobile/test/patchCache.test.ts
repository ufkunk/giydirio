// Kısmi ve iyimser önbellek yazmaları verinin yaşını sıfırlamaz (A18 Ö-1): her sorgunun kendi
// `dataUpdatedAt`'ı ve "bayat" işareti korunur; sunucudan tam nesne gelen yazma zamanı yeniler.
import type { Share, UserSummary } from '@kombin/contract';
import { QueryObserver, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { afterBlock, afterShareReported, afterUnblock } from '../src/moderation/cache';
import { BLOCK_KEYS } from '../src/moderation/api';
import { MODERATION_KEYS } from '../src/moderation/moderatorApi';
import { forgetCase, forgetSuspended } from '../src/moderation/moderatorState';
import { putLocationConsent, updatePreferences } from '../src/outfit/api';
import { cancelRefresh, patchQueriesData, patchQueryData } from '../src/query/patchCache';
import { createQueryClient } from '../src/query/queryClient';
import { resetSessionForTests } from '../src/session/session';
import { ME_QUERY_KEY } from '../src/session/userData';
import { SHARE_KEYS } from '../src/share/api';
import { updateShareEverywhere } from '../src/share/hooks';
import { SOCIAL_KEYS } from '../src/social/api';
import { adjustBadges } from '../src/social/badges';
import {
  markIncomingAccepted,
  removeIncoming,
  restoreIncoming,
  setRelationship,
} from '../src/social/hooks';
import { EMPTY_FILTER, WARDROBE_KEYS } from '../src/wardrobe/api';
import { applyItemUpdate, removeItemFromCache } from '../src/wardrobe/hooks';
import { jsonResponse, mockFetch } from './helpers';
import { itemId, makeItem } from './wardrobeFixtures';

const OLD = Date.parse('2026-12-01T09:00:00.000Z');
const HOUR = 60 * 60 * 1000;

let client: QueryClient;
beforeEach(() => {
  client = createQueryClient();
  resetSessionForTests({ status: 'signedIn', token: 'A'.repeat(43) });
});
afterEach(() => {
  client.clear();
  resetSessionForTests({ status: 'signedOut', token: null });
});

const timeOf = (key: QueryKey) => client.getQueryState(key)?.dataUpdatedAt;

describe('patchQueriesData', () => {
  it('her sorgunun kendi zamanını korur, verisi olmayan sorguyu oluşturmaz', () => {
    client.setQueryData(['n', 1], 1, { updatedAt: OLD });
    client.setQueryData(['n', 2], 2, { updatedAt: OLD + HOUR });
    patchQueriesData<number>(client, { queryKey: ['n'] }, (n) => (n ?? 0) + 10);
    expect(client.getQueryData(['n', 1])).toBe(11);
    expect(client.getQueryData(['n', 2])).toBe(12);
    expect(timeOf(['n', 1])).toBe(OLD);
    expect(timeOf(['n', 2])).toBe(OLD + HOUR);

    patchQueryData<number>(client, ['yok'], () => 1);
    expect(client.getQueryState(['yok'])).toBeUndefined();
  });

  it('patchQueryData yalnız birebir anahtarı değiştirir', () => {
    client.setQueryData(['n'], 1, { updatedAt: OLD });
    client.setQueryData(['n', 'alt'], 1, { updatedAt: OLD });
    patchQueryData<number>(client, ['n'], () => 5);
    expect(client.getQueryData(['n'])).toBe(5);
    expect(client.getQueryData(['n', 'alt'])).toBe(1);
  });

  it('bayat işareti korunur; bayat olmayan sorgu bayat olmaz', () => {
    client.setQueryData(['bayat'], 1);
    client.setQueryData(['taze'], 1);
    void client.invalidateQueries({ queryKey: ['bayat'] });
    patchQueryData<number>(client, ['bayat'], () => 2);
    patchQueryData<number>(client, ['taze'], () => 2);
    expect(client.getQueryState(['bayat'])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['taze'])?.isInvalidated).toBe(false);
  });

  it('süresi geçmiş (staleTime) açık sorguda yazma yeniden çekme başlatmaz', async () => {
    client.setQueryData(['me'], 1, { updatedAt: OLD });
    const queryFn = jest.fn(() => Promise.resolve(99));
    const observer = new QueryObserver(client, {
      queryKey: ['me'],
      queryFn,
      staleTime: 60_000,
      refetchOnMount: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    patchQueryData<number>(client, ['me'], () => 2);
    await Promise.resolve();
    expect(observer.getCurrentResult().data).toBe(2);
    expect(queryFn).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('süren istek iptal edilince (revert) yazılan değer ve eski zaman kalır', async () => {
    client.setQueryData(['n'], 1, { updatedAt: OLD });
    const fetching = client
      .fetchQuery({ queryKey: ['n'], queryFn: () => new Promise<number>(() => undefined) })
      .catch(() => undefined);
    patchQueryData<number>(client, ['n'], () => 2);
    await client.cancelQueries({ queryKey: ['n'] });
    await fetching;
    expect(client.getQueryData(['n'])).toBe(2);
    expect(timeOf(['n'])).toBe(OLD);
  });

  it('cancelRefresh: iptal edilen yenileme bayat kalır; süren isteği olmayan sorgu işaretlenmez', async () => {
    client.setQueryData(['n', 1], 1, { updatedAt: OLD });
    client.setQueryData(['n', 2], 1, { updatedAt: OLD });
    const fetching = client
      .fetchQuery({ queryKey: ['n', 1], queryFn: () => new Promise<number>(() => undefined) })
      .catch(() => undefined);
    // Yenileme sürerken yazma: kütüphanenin geri dönüş kopyasında bayat işareti yoktur.
    void client.invalidateQueries({ queryKey: ['n', 1], refetchType: 'none' });
    patchQueryData<number>(client, ['n', 1], () => 2);
    await cancelRefresh(client, { queryKey: ['n'] });
    await fetching;
    expect(client.getQueryState(['n', 1])).toMatchObject({
      data: 2,
      dataUpdatedAt: OLD,
      isInvalidated: true,
      fetchStatus: 'idle',
    });
    expect(client.getQueryState(['n', 2])?.isInvalidated).toBe(false);
  });
});

describe('uygulamanın kısmi yazmaları zamanı korur', () => {
  const ALI = 'ali-id';
  const share = (id: string, author = ALI) =>
    ({
      id,
      author: { id: author },
      caption: '',
      likeCount: 1,
      likedByMe: false,
    }) as unknown as Share;
  const pages = (...items: unknown[]) => ({
    pages: [{ items, nextCursor: null }],
    pageParams: [null],
  });
  const LIST = WARDROBE_KEYS.list(EMPTY_FILTER);

  /** Bütün sorgular farklı eski zamanlarla; dönen işlev zamanların değişmediğini denetler. */
  function seed(entries: readonly (readonly [QueryKey, unknown])[]) {
    entries.forEach(([key, data], index) => {
      client.setQueryData(key, data, { updatedAt: OLD + index * HOUR });
    });
    return () => {
      entries.forEach(([key], index) => {
        const state = client.getQueryState(key);
        if (state) expect([key, state.dataUpdatedAt]).toEqual([key, OLD + index * HOUR]);
      });
    };
  }

  it('paylaşım: akış, Paylaşımlarım ve ayrıntı birlikte', () => {
    const check = seed([
      [SHARE_KEYS.feed, pages(share('s1'))],
      [SHARE_KEYS.myShares('ben'), pages(share('s1'))],
      [SHARE_KEYS.share('s1'), share('s1')],
    ]);
    updateShareEverywhere(client, 's1', (item) => ({ ...item, likeCount: 7 }));
    expect(client.getQueryData<Share>(SHARE_KEYS.share('s1'))?.likeCount).toBe(7);
    expect(JSON.stringify(client.getQueryData(SHARE_KEYS.feed))).toContain('"likeCount":7');
    check();
  });

  it('engelleme, engeli kaldırma ve şikayet', async () => {
    const check = seed([
      [SHARE_KEYS.feed, pages(share('s1'), share('s2', 'veli-id'))],
      [SOCIAL_KEYS.friends, pages({ id: ALI }, { id: 'veli-id' })],
      [SOCIAL_KEYS.incoming, pages({ id: 'r1', sender: { id: ALI } })],
      [SOCIAL_KEYS.search('ali'), [{ user: { id: ALI } }]],
      [SHARE_KEYS.likes('s2'), pages({ user: { id: ALI } })],
      [SOCIAL_KEYS.userShares('veli-id'), pages(share('s2', 'veli-id'))],
      [BLOCK_KEYS.blocks, pages({ id: ALI })],
    ]);
    afterBlock(client, { id: ALI } as UserSummary);
    expect(JSON.stringify(client.getQueryData(SOCIAL_KEYS.friends))).not.toContain(ALI);
    check();
    await afterUnblock(client, ALI);
    expect(client.getQueryData(BLOCK_KEYS.blocks)).toEqual(pages());
    check();
    afterShareReported(client, 's2');
    expect(client.getQueryData(SOCIAL_KEYS.userShares('veli-id'))).toEqual(pages());
    check();
  });

  it('ilişki, gelen istekler, rozetler ve moderatör listeleri', async () => {
    const row = { id: 'r1', sender: { id: ALI } };
    const check = seed([
      [SOCIAL_KEYS.user(ALI), { user: { id: ALI }, relationship: { status: 'NONE' } }],
      [SOCIAL_KEYS.search('ali'), [{ user: { id: ALI }, relationship: { status: 'NONE' } }]],
      [SOCIAL_KEYS.incoming, pages(row)],
      [
        SOCIAL_KEYS.badges('ben'),
        { pendingFriendRequests: 1, unreadNotifications: 0, openModerationCases: 1 },
      ],
      [MODERATION_KEYS.cases, pages({ id: 'c1' })],
      [MODERATION_KEYS.suspended, pages({ id: ALI })],
    ]);
    setRelationship(client, ALI, { status: 'FRIEND', requestId: null });
    const position = removeIncoming(client, 'r1');
    expect(client.getQueryData(SOCIAL_KEYS.incoming)).toEqual(pages());
    restoreIncoming(client, position!);
    expect(client.getQueryData(SOCIAL_KEYS.incoming)).toEqual(pages(row));
    markIncomingAccepted(client, 'r1');
    expect(adjustBadges(client, { pendingFriendRequests: -1 }).pendingFriendRequests).toBe(-1);
    forgetCase(client, 'c1');
    await forgetSuspended(client, ALI);
    expect(client.getQueryData(MODERATION_KEYS.cases)).toEqual(pages());
    expect(client.getQueryData(MODERATION_KEYS.suspended)).toEqual(pages());
    check();
  });

  it('gardırop: liste zamanını korur, sunucudan tam gelen parça ayrıntısı yenilenir', () => {
    const check = seed([[LIST, pages(makeItem(1), makeItem(2))]]);
    client.setQueryData(WARDROBE_KEYS.item(itemId(1)), makeItem(1), { updatedAt: OLD });
    const before = Date.now();
    applyItemUpdate(client, makeItem(1, { isDirty: true }));
    expect(client.getQueryData(LIST)).toEqual(pages(makeItem(1, { isDirty: true }), makeItem(2)));
    expect(timeOf(WARDROBE_KEYS.item(itemId(1)))).toBeGreaterThanOrEqual(before);
    check();
    removeItemFromCache(client, itemId(1));
    expect(client.getQueryData(LIST)).toEqual(pages(makeItem(2)));
    check();
  });

  it('`me`: tercih ve konum rızası', async () => {
    const check = seed([[ME_QUERY_KEY, { id: 'ben', preferences: {}, locationConsent: {} }]]);
    mockFetch((request) =>
      request.method === 'PATCH'
        ? jsonResponse(200, { preferences: { lastActivity: 'SPORT' } })
        : jsonResponse(200, { locationConsent: { status: 'GRANTED' } }),
    );
    await updatePreferences(client, {});
    await putLocationConsent(client, 'GRANTED', 1);
    expect(client.getQueryData(ME_QUERY_KEY)).toEqual({
      id: 'ben',
      preferences: { lastActivity: 'SPORT' },
      locationConsent: { status: 'GRANTED' },
    });
    check();
  });
});
