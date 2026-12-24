// P-01 Akış (g5-paylasim-3..6, 360; requirements KOMBIN-PAYLASIM-02, BEGENI-01; sözleşme 13.1-13.4).
// - Büyük başlık "Akış" + zil [Z] (okunmamış sayısı rozeti, 6.8) → P-40 Bildirimler (M5b).
// - En üstte kendi gönderilen / işlenen paylaşımlarım (kuyruk: "Paylaşılıyor…", "Bağlantı
//   bekleniyor", "Paylaşılamadı" + "Tekrar dene"; oturum boyunca kalır) ve "parçalar silindi" notu.
// - Kendi `READY` paylaşımlarım ve arkadaşlarımınkiler: sonsuz kaydırma (imleç; boş sayfa gelip
//   `nextCursor` dolu olabilir, 1.8), aşağı çekip yenileme. `INVALID_CURSOR`: akış sessizce baştan.
// - Boş: `NO_FRIENDS` ("Arkadaş bul" → Arkadaşlar), `NO_SHARES`. Yükleniyor: iskelet. Hata: kutu +
//   "Tekrar dene". Bağlantısızken son hâl; arkadaş fotoğrafı yerine yer tutucu.
// - Kalp / çift dokunuş beğeni (iyimser), "N beğeni" → P-03, ⋯ → P-04 (kendi: düzenle / sil;
//   başkası: Şikayet et / Engelle, M6b). Engellenen kişinin kartları akıştan hemen kalkar.
import type { Share } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { NetworkError, isApiError } from '../../api/errors.ts';
import { useMe } from '../../api/me.ts';
import { Button } from '../../components/Button.tsx';
import { CountBadge } from '../../components/CountBadge.tsx';
import { Icon } from '../../components/Icon.tsx';
import { useBadges } from '../../social/badges.ts';
import { NOTIFICATION_TEXTS } from '../../social/texts.ts';
import { MessageBox } from '../../components/MessageBox.tsx';
import { Toast, useToast } from '../../components/Toast.tsx';
import { useIsOnline } from '../../network/online.ts';
import { StateBlock } from '../../outfit/StateBlock.tsx';
import { SHARE_KEYS } from '../../share/api.ts';
import { uniqueItems, useFeed, useLikeActions } from '../../share/hooks.ts';
import { LikesSheet } from '../../share/LikesSheet.tsx';
import { shareQueue, useShareQueue } from '../../share/queue.ts';
import { RemovedNotice } from '../../share/RemovedNotice.tsx';
import { PendingShareCard, ShareCard, ShareCardSkeleton } from '../../share/ShareCard.tsx';
import { takeShareFlash, useShareActions } from '../../share/ShareMenu.tsx';
import { FEED_TEXTS as T } from '../../share/texts.ts';
import { useTheme } from '../../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../../theme/tokens.ts';
import { PageFooter } from '../../wear/components.tsx';

export default function FeedScreen() {
  const router = useRouter();
  const client = useQueryClient();
  const { colors } = useTheme();
  const online = useIsOnline();
  const me = useMe(true);
  const query = useFeed();
  const queue = useShareQueue();
  const likes = useLikeActions();
  const badges = useBadges();
  const { message: toast, show: showToast, hide: hideToast } = useToast();
  const actions = useShareActions({ showToast });
  useFocusEffect(
    useCallback(() => {
      const message = takeShareFlash();
      if (message) showToast(message);
    }, [showToast]),
  );
  const [likers, setLikers] = useState<{ id: string; count: number } | null>(null);

  const shares = useMemo(() => uniqueItems(query.data?.pages), [query.data]);
  // Kuyruk anlık görüntüsü (`queue`) her değiştiğinde yeniden okunur.
  const jobs = useMemo(() => (queue.jobs.length > 0 ? shareQueue.feedJobs() : []), [queue]);
  const emptyReason = query.data?.pages[0]?.emptyReason ?? null;
  const meId = me.data?.id ?? null;

  // Bozuk imleç (400 INVALID_CURSOR): akış sessizce baştan yüklenir.
  const nextPageError = query.isFetchNextPageError ? query.error : null;
  useEffect(() => {
    if (isApiError(nextPageError, 'INVALID_CURSOR')) {
      void client.resetQueries({ queryKey: SHARE_KEYS.feed });
    }
  }, [nextPageError, client]);

  const openDetail = (share: Share) => router.push(`/paylasim/${share.id}`);

  const header = (
    <View>
      <RemovedNotice testID="feed-removed-notice" />
      {jobs.map((job) => (
        <View key={job.id} style={styles.cardGap}>
          <PendingShareCard
            job={job}
            name={me.data?.displayName ?? ''}
            username={me.data?.username ?? ''}
            online={online}
            retryable={shareQueue.windowOpen(job) && shareQueue.hasLocalFile(job)}
            onRetry={() => shareQueue.retry(job.wearLogId)}
          />
        </View>
      ))}
    </View>
  );

  let empty: ReactElement | undefined;
  if (shares.length === 0) {
    if (query.isSuccess && !query.hasNextPage) {
      empty =
        emptyReason === 'NO_FRIENDS' ? (
          <StateBlock icon="arkadas" title={T.noFriendsTitle} testID="feed-empty-NO_FRIENDS">
            <Button
              label={T.findFriends}
              icon="ara"
              onPress={() => router.navigate('/arkadaslar')}
              testID="feed-find-friends"
            />
          </StateBlock>
        ) : (
          <StateBlock
            icon="akis"
            title={T.noSharesTitle}
            body={T.noSharesBody}
            testID="feed-empty-NO_SHARES"
          />
        );
    } else if (query.isError || (!online && query.isPending)) {
      const offline = !online || query.error instanceof NetworkError;
      empty = (
        <MessageBox
          kind="err"
          icon={offline ? 'baglantiyok' : 'uyari'}
          text={offline ? T.offline : T.error}
          testID="feed-error"
        >
          <Button
            label={T.retry}
            variant="secondary"
            small
            icon="yenile"
            onPress={() => void query.refetch()}
            testID="feed-retry"
          />
        </MessageBox>
      );
    } else {
      empty = (
        <View testID="feed-loading" accessibilityLabel={T.loading}>
          <ShareCardSkeleton />
        </View>
      );
    }
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <View style={styles.topBar}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
          {T.title}
        </Text>
        <BellButton
          count={badges.unreadNotifications}
          onPress={() => router.push('/bildirimler')}
        />
      </View>
      <FlatList
        testID="feed-list"
        data={shares}
        keyExtractor={(share) => share.id}
        contentContainerStyle={styles.list}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        ListFooterComponent={
          <PageFooter
            loading={query.isFetchingNextPage}
            error={isApiError(nextPageError, 'INVALID_CURSOR') ? null : nextPageError}
            onRetry={() => void query.fetchNextPage()}
            testID="feed-next"
          />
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
            onRefresh={() => {
              shareQueue.resume();
              void query.refetch();
            }}
          />
        }
        renderItem={({ item: share }) => {
          const own = share.own !== null || share.author.id === meId;
          return (
            <View style={styles.cardGap}>
              <ShareCard
                share={share}
                own={own}
                online={online}
                likeError={likes.errors.get(share.id) ?? null}
                onToggleLike={() => likes.toggle(share)}
                onDoubleTapLike={() => likes.like(share)}
                onRetryLike={() => likes.retry(share)}
                onOpenLikes={() => setLikers({ id: share.id, count: share.likeCount })}
                onOpenDetail={() => openDetail(share)}
                onMenu={actions.menuFor(share, own)}
                footer={actions.footerFor(share)}
                onOpenAuthor={() => router.push(`/kisi/${share.author.id}`)}
              />
            </View>
          );
        }}
      />
      <LikesSheet
        shareId={likers?.id ?? null}
        count={likers?.count ?? 0}
        onClose={() => setLikers(null)}
        onOpenUser={(userId) => {
          setLikers(null);
          router.push(`/kisi/${userId}`);
        }}
      />
      {actions.elements}
      <Toast message={toast} onHide={hideToast} />
    </View>
  );
}

/** Zil [Z] (g5-paylasim-13): 44'lük simge düğmesi + okunmamış sayısı rozeti (6.8; "99+"). */
function BellButton({ count, onPress }: { count: number; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID="feed-bell"
      accessibilityRole="button"
      accessibilityLabel={NOTIFICATION_TEXTS.bellLabel(count)}
      onPress={onPress}
      style={({ pressed }) => [styles.bell, pressed && { backgroundColor: colors.surface2 }]}
    >
      <Icon name="zil" color={colors.text} size={sizes.icon} />
      <CountBadge count={count} style={styles.bellBadge} testID="feed-bell-badge" />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  topBar: {
    minHeight: sizes.topBar,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: spacing.lg,
    paddingRight: sizes.topBarPad,
  },
  title: { ...typography.title, flex: 1 },
  bell: {
    width: sizes.iconButton,
    height: sizes.iconButton,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // `.bell .cnt-b`: üstten 4, soldan 24.
  bellBadge: { position: 'absolute', top: 4, left: 24 },
  list: { paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.xxl },
  cardGap: { marginBottom: spacing.md },
});
