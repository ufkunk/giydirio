// P-40 Bildirimler [Z] (g5-paylasim-13; KOMBIN-BILDIRIM-01; sözleşme 14.1, 14.2). Akış'taki zilden.
// - Satırlar en yeniden eskiye, sonsuz kaydırma. Beğeni paylaşım başına tek satır ("Ali Koç ve 2 kişi
//   kombinini beğendi"; 1 / 2 / 3+ kişi) + paylaşımın küçük resmi → P-02. Yeni paylaşım → P-02.
//   İstek kabulü → P-22. "Paylaşımın kaldırıldı" satırı dokunmaya kapalı, küçük resimsiz.
// - Okunmamış: `primary-soft` zemin + "Yeni" yazısı (yalnız renge dayanmaz).
// - Okundu yapma: yalnız ekrana gelen (yüklenen) sayfaların okunmamış satırları, sayfa geldikçe
//   (`{ ids }`, en çok 100; `{ all: true }` kullanılmaz). "Yeni" işareti ekrandan çıkana kadar durur.
//   Okundu yapılınca zil rozeti yenilenir.
// - Bildirimler önbellekten gösterilmez (kalıcı önbelleğe yazılmaz, ekran kapanınca bellekten de
//   atılır): boş, yükleniyor (iskelet), hata / bağlantı yok (kutu + "Tekrar dene").
// - Bilinmeyen tür atlanır (social/api).
import type { NotificationItem } from '@kombin/contract';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isApiError } from '../api/errors.ts';
import { markNotificationsRead } from '../api/me.ts';
import { Icon } from '../components/Icon.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { ShareImage } from '../media/ShareImage.tsx';
import { useIsOnline } from '../network/online.ts';
import { StateBlock } from '../outfit/StateBlock.tsx';
import { ME_QUERY_KEY } from '../session/userData.ts';
import { Initial } from '../share/ShareCard.tsx';
import { relativeTime } from '../share/texts.ts';
import { SOCIAL_KEYS, fetchNotifications } from '../social/api.ts';
import { useRefreshBadges } from '../social/badges.ts';
import { ListError, PersonSkeleton, useInvalidCursorReset } from '../social/ListParts.tsx';
import { NOTIFICATION_TEXTS as T } from '../social/texts.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import type { Page } from '../wear/api.ts';
import { PageFooter } from '../wear/components.tsx';
import { nextCursorOf } from '../wear/hooks.ts';

const THUMB = 44;

function useNotifications() {
  return useInfiniteQuery({
    queryKey: SOCIAL_KEYS.notifications,
    queryFn: ({ pageParam, signal }) => fetchNotifications(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<NotificationItem>, all: Page<NotificationItem>[]) =>
      nextCursorOf(last, all),
    refetchOnMount: 'always',
    // Ekran kapanınca bellekten de atılır; yeniden açılışta sunucudan okunur.
    gcTime: 0,
  });
}

/**
 * Yüklenen satırlardan okunmamış olanları okundu yapar (sayfa geldikçe). Gönderilen kimlik bir daha
 * gönderilmez; istek başarısızsa sonraki sayfada / yenilemede yeniden denenir.
 */
function useMarkLoadedRead(items: readonly NotificationItem[]) {
  const client = useQueryClient();
  const refreshBadges = useRefreshBadges();
  const sent = useRef(new Set<string>());
  useEffect(() => {
    const ids = items.filter((item) => !item.read && !sent.current.has(item.id)).map((i) => i.id);
    if (ids.length === 0) return;
    for (const id of ids) sent.current.add(id);
    const removed = items.some((item) => item.type === 'SHARE_REMOVED' && ids.includes(item.id));
    markNotificationsRead(ids)
      .then(() => {
        refreshBadges();
        // S-07 uyarısı (`me.pendingAlerts`) okunan "kaldırıldı" bildirimini bir daha göstermesin.
        if (removed) void client.invalidateQueries({ queryKey: ME_QUERY_KEY });
      })
      .catch(() => {
        for (const id of ids) sent.current.delete(id);
      });
  }, [items, client, refreshBadges]);
}

export default function NotificationsScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const online = useIsOnline();
  const query = useNotifications();
  const refreshBadges = useRefreshBadges();
  useFocusEffect(
    useCallback(() => {
      refreshBadges();
    }, [refreshBadges]),
  );

  const items = useMemo(() => {
    const seen = new Set<string>();
    const all: NotificationItem[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        all.push(item);
      }
    }
    return all;
  }, [query.data]);

  // "Yeni" işareti ekrandan çıkana kadar durur: bu açılışta okunmamış görülen satırlar (yenileme
  // sonrası sunucu `read: true` dönse de).
  const [seenUnread, setSeenUnread] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const unread = items.filter((item) => !item.read && !seenUnread.has(item.id));
    if (unread.length > 0) {
      setSeenUnread((current) => new Set([...current, ...unread.map((item) => item.id)]));
    }
  }, [items, seenUnread]);
  useMarkLoadedRead(items);

  const nextPageError = query.isFetchNextPageError ? query.error : null;
  useInvalidCursorReset(nextPageError, SOCIAL_KEYS.notifications);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);

  let empty: ReactElement | undefined;
  if (items.length === 0) {
    if (query.isSuccess && !query.hasNextPage) {
      empty = (
        <StateBlock
          icon="zil"
          title={T.emptyTitle}
          body={T.emptyBody}
          testID="notifications-empty"
        />
      );
    } else if (query.isError || (!online && query.isPending)) {
      empty = (
        <View style={styles.padded}>
          <ListError
            error={query.error}
            errorUpdatedAt={query.errorUpdatedAt}
            offline={!online}
            onRetry={() => void query.refetch()}
            testID="notifications-error"
          />
        </View>
      );
    } else {
      empty = <PersonSkeleton thumb testID="notifications-loading" label={T.loading} />;
    }
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar title={T.title} onBack={leave} />
      <FlatList
        testID="notifications-list"
        data={items}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.lg }}
        ListEmptyComponent={empty}
        ListFooterComponent={
          <View style={styles.padded}>
            <PageFooter
              loading={query.isFetchingNextPage}
              error={isApiError(nextPageError, 'INVALID_CURSOR') ? null : nextPageError}
              onRetry={() => void query.fetchNextPage()}
              testID="notifications-next"
            />
          </View>
        }
        onEndReachedThreshold={0.5}
        onEndReached={() => {
          if (query.hasNextPage && !query.isFetchingNextPage && !query.isFetchNextPageError) {
            void query.fetchNextPage();
          }
        }}
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching && !query.isFetchingNextPage}
            onRefresh={() => void query.refetch()}
          />
        }
        extraData={seenUnread}
        renderItem={({ item, index }) => (
          <NotificationRow
            item={item}
            fresh={!item.read || seenUnread.has(item.id)}
            first={index === 0}
            onOpen={(path) => router.push(path as never)}
          />
        )}
      />
    </View>
  );
}

/** Beğenenler metni: 1 kişi ad, 2 kişi "A ve B", 3+ "A ve N kişi" (sözleşme 14.1 `likers`). */
function likersText(likers: { count: number; recent: readonly { displayName: string }[] }) {
  const [a, b] = likers.recent;
  const first = a?.displayName ?? '';
  if (likers.count <= 1) return T.likersOne(first);
  if (likers.count === 2 && b) return T.likersTwo(first, b.displayName);
  return T.likersMany(first, likers.count - 1);
}

function NotificationRow({
  item,
  fresh,
  first,
  onOpen,
}: {
  item: NotificationItem;
  fresh: boolean;
  first: boolean;
  onOpen: (path: string) => void;
}) {
  const { colors } = useTheme();
  const bold = { fontWeight: '700' as const };
  let leading: ReactElement;
  let text: ReactElement;
  let plain: string;
  let path: string | null = null;
  let thumb: ReactElement | null = null;
  switch (item.type) {
    case 'SHARE_LIKE': {
      const who = likersText(item.likers);
      leading = <Initial name={item.likers.recent[0]?.displayName ?? ''} />;
      text = (
        <>
          <Text style={bold}>{who}</Text>
          {T.liked}
        </>
      );
      plain = `${who}${T.liked}`;
      path = `/paylasim/${item.share.id}`;
      thumb = <ShareImage media={item.share.thumbnail} size="small" own />;
      break;
    }
    case 'FRIEND_NEW_SHARE':
      leading = <Initial name={item.actor.displayName} />;
      text = (
        <>
          {T.newSharePrefix}
          <Text style={bold}>{item.actor.displayName}</Text>
          {T.newShareSuffix}
        </>
      );
      plain = `${T.newSharePrefix}${item.actor.displayName}${T.newShareSuffix}`;
      path = `/paylasim/${item.share.id}`;
      thumb = <ShareImage media={item.share.thumbnail} size="small" own={false} />;
      break;
    case 'FRIEND_REQUEST_ACCEPTED':
      leading = <Initial name={item.actor.displayName} />;
      text = (
        <>
          <Text style={bold}>{item.actor.displayName}</Text>
          {T.acceptedSuffix}
        </>
      );
      plain = `${item.actor.displayName}${T.acceptedSuffix}`;
      path = `/kisi/${item.actor.id}`;
      break;
    default:
      leading = (
        <View style={[styles.removedIcon, { backgroundColor: colors.warningSoft }]}>
          <Icon name="gozyok" color={colors.warningStrong} size={sizes.iconSmall} />
        </View>
      );
      text = <>{T.removed}</>;
      plain = T.removed;
  }
  const time = relativeTime(item.sortAt);
  const meta = fresh ? `${time} · ${T.isNew}` : time;
  const content = (
    <>
      {leading}
      <View style={styles.texts}>
        <Text style={[styles.body, { color: colors.text }]}>{text}</Text>
        <Text style={[styles.caption, { color: colors.textMuted }]}>
          {time}
          {fresh ? (
            <>
              {time ? ' · ' : ''}
              <Text
                style={[bold, { color: colors.primaryStrong }]}
                testID={`notification-${item.id}-new`}
              >
                {T.isNew}
              </Text>
            </>
          ) : null}
        </Text>
      </View>
      {thumb ? (
        <View style={[styles.thumb, { backgroundColor: colors.surface2 }]}>{thumb}</View>
      ) : null}
    </>
  );
  const rowStyle = [
    styles.row,
    !first && { borderTopWidth: 1, borderTopColor: colors.border },
    fresh && { backgroundColor: colors.primarySoft },
  ];
  if (!path) {
    return (
      <View
        testID={`notification-${item.id}`}
        accessible
        accessibilityLabel={`${plain}, ${meta}`}
        style={rowStyle}
      >
        {content}
      </View>
    );
  }
  const target = path;
  return (
    <Pressable
      testID={`notification-${item.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${plain}, ${meta}`}
      onPress={() => onOpen(target)}
      style={({ pressed }) => [...rowStyle, pressed && { backgroundColor: colors.surface2 }]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  padded: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 72,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
  },
  texts: { flex: 1, gap: 2 },
  body: { ...typography.body },
  caption: { ...typography.caption },
  thumb: { width: THUMB, height: THUMB, borderRadius: radius.sm, overflow: 'hidden' },
  removedIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
