// Profil (P-30, G5) + Paylaşımlarım ızgarası + Giydiklerim (P-31; g5-paylasim-11/12).
// - Baş: büyük başlık "Profil", baş harf (64), görünen ad, @kullanıcı adı, "N arkadaş"
//   (`Me.friendCount`, yalnız metin; profil açılınca `me` yenilenir). Sağ üstte Ayarlar → Y-01.
// - "Paylaşımlarım | Giydiklerim" bölüm seçici; Paylaşımlarım açık gelir.
// - Paylaşımlarım (7.3): kendi `READY` paylaşımlarım, 3 sütun 4:5, 2 aralık; kareye dokununca P-02.
//   Gizlenenlerde sol altta rozet ("İncelemede" / "Kurallara aykırı bulundu"). Boş durum (eylemsiz,
//   karar 28), iskelet ızgara, hata + "Tekrar dene". Bağlantısızken son hâl (kendi fotoğraflarım disk
//   önbelleğinde).
// - Giydiklerim (12.2): en yeniden eskiye, gün başlıkları, kayıt kartı (WornLogCard; paylaşım hâli
//   ve "Tekrar dene" kuyruk köprüsüyle). Buradan yeni paylaşım başlatılmaz. "Parçalar silindi" notu
//   listenin üstünde bir kez.
import type { Share, WearLog } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { NetworkError } from '../../api/errors.ts';
import { useMe } from '../../api/me.ts';
import { Button } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { MessageBox } from '../../components/MessageBox.tsx';
import { Toast, useToast } from '../../components/Toast.tsx';
import { IconButton } from '../../components/TopBar.tsx';
import { SETTINGS_TEXTS } from '../../settings/texts.ts';
import { ShareImage } from '../../media/ShareImage.tsx';
import { useIsOnline } from '../../network/online.ts';
import { StateBlock } from '../../outfit/StateBlock.tsx';
import { useLocalDate } from '../../outfit/time.ts';
import { ME_QUERY_KEY } from '../../session/userData.ts';
import { SHARE_KEYS } from '../../share/api.ts';
import { useShareBridge } from '../../share/bridge.ts';
import { uniqueItems, useMyShares } from '../../share/hooks.ts';
import { useShareQueue } from '../../share/queue.ts';
import { RemovedNotice } from '../../share/RemovedNotice.tsx';
import { takeShareFlash } from '../../share/ShareMenu.tsx';
import { GRID_TEXTS } from '../../share/texts.ts';
import { useTheme } from '../../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../../theme/tokens.ts';
import { useWearLogs, wornRows } from '../../wear/hooks.ts';
import { WORN_TEXTS as T, upperTr } from '../../wear/texts.ts';
import { WornLogCard } from '../../wear/WornLogCard.tsx';
import { PageFooter } from '../../wear/components.tsx';

const INITIAL_SIZE = 64;
const GRID_GAP = 2;
const COLUMNS = 3;

type Section = 'shares' | 'worn';

export default function ProfileScreen() {
  const { colors } = useTheme();
  const me = useMe(true, { refetchOnMount: 'always' });
  const [section, setSection] = useState<Section>('shares');
  const { message: toast, show: showToast, hide: hideToast } = useToast();
  const client = useQueryClient();
  const router = useRouter();
  // Sekmeler takılı kaldığı için `refetchOnMount` yalnız ilk açılışta çalışır; sekmeye her dönüşte
  // `me` (arkadaş sayısı, sözleşme 6.1 / M2b K-6) ve ızgara yeniden çekilir. Bağlantısızken sorgu
  // duraklar, son kaydedilen hâl görünür.
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      const message = takeShareFlash();
      if (message) showToast(message);
      if (firstFocus.current) {
        firstFocus.current = false;
      } else {
        void client.invalidateQueries({ queryKey: ME_QUERY_KEY });
        void client.invalidateQueries({ queryKey: SHARE_KEYS.myRoot });
      }
    }, [showToast, client]),
  );

  const displayName = me.data?.displayName ?? '';
  const initial = upperTr(displayName.trim().charAt(0));

  const header = (
    <View style={styles.headerPad}>
      <View style={styles.profile}>
        <View
          style={[styles.initial, { backgroundColor: colors.primarySoft }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Text style={[styles.initialText, { color: colors.primaryStrong }]}>{initial}</Text>
        </View>
        <View style={styles.grow}>
          <Text style={[styles.name, { color: colors.text }]} testID="profile-name">
            {displayName}
          </Text>
          {me.data ? (
            <Text style={[styles.small, { color: colors.textMuted }]}>@{me.data.username}</Text>
          ) : null}
          {me.data ? (
            <View style={styles.friends}>
              <Icon name="arkadas" color={colors.text} size={sizes.iconInline} />
              <Text style={[styles.small, { color: colors.text }]} testID="profile-friends">
                {T.friends(typeof me.data.friendCount === 'number' ? me.data.friendCount : 0)}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
      <View
        style={[styles.seg, { borderColor: colors.borderStrong, backgroundColor: colors.surface }]}
        accessibilityRole="tablist"
      >
        {(['shares', 'worn'] as const).map((value, index) => {
          const on = section === value;
          return (
            <Pressable
              key={value}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              onPress={() => setSection(value)}
              style={[
                styles.segItem,
                index > 0 && [styles.segDivider, { borderLeftColor: colors.borderStrong }],
                on && { backgroundColor: colors.primarySoft },
              ]}
              testID={value === 'shares' ? 'profile-tab-shares' : 'profile-tab-worn'}
            >
              <Text
                style={[
                  styles.segText,
                  on && styles.segOn,
                  { color: on ? colors.primaryStrong : colors.text },
                ]}
              >
                {value === 'shares' ? T.sharesTab : T.wornTab}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <View style={styles.topBar}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
          {T.profileTitle}
        </Text>
        <IconButton
          icon="ayar"
          label={SETTINGS_TEXTS.openSettings}
          onPress={() => router.push('/ayarlar')}
          testID="open-settings"
        />
      </View>
      {section === 'shares' ? (
        <SharesGrid header={header} userId={me.data?.id ?? null} />
      ) : (
        <WornList header={header} />
      )}
      <Toast message={toast} onHide={hideToast} />
    </View>
  );
}

// ---------- Paylaşımlarım (P-30 ızgara) ----------

function SharesGrid({ header, userId }: { header: ReactElement; userId: string | null }) {
  const { colors } = useTheme();
  const online = useIsOnline();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const query = useMyShares(userId);
  const shares = useMemo(() => uniqueItems(query.data?.pages), [query.data]);
  const tile = (width - GRID_GAP * (COLUMNS - 1)) / COLUMNS;

  let empty: ReactElement | undefined;
  if (shares.length === 0) {
    if (query.isSuccess && !query.hasNextPage) {
      empty = (
        <StateBlock
          icon="kamera"
          title={GRID_TEXTS.emptyTitle}
          body={GRID_TEXTS.emptyBody}
          testID="shares-empty"
        />
      );
    } else if (query.isError || (!online && query.isPending)) {
      const offline = !online || query.error instanceof NetworkError;
      empty = (
        <View style={styles.headerPad}>
          <MessageBox
            kind="err"
            icon={offline ? 'baglantiyok' : 'uyari'}
            text={offline ? GRID_TEXTS.offline : GRID_TEXTS.error}
            testID="shares-error"
          >
            <Button
              label={GRID_TEXTS.retry}
              variant="secondary"
              small
              icon="yenile"
              onPress={() => void query.refetch()}
              testID="shares-retry"
            />
          </MessageBox>
        </View>
      );
    } else {
      empty = (
        <View
          testID="shares-loading"
          accessibilityLabel={GRID_TEXTS.loading}
          style={styles.gridRow}
        >
          {[0, 1, 2].map((n) => (
            <View
              key={n}
              style={{ width: tile, aspectRatio: 4 / 5, backgroundColor: colors.surface3 }}
            />
          ))}
        </View>
      );
    }
  }

  return (
    <FlatList
      key="shares"
      testID="shares-grid"
      data={shares}
      numColumns={COLUMNS}
      keyExtractor={(share) => share.id}
      columnWrapperStyle={styles.gridRow}
      contentContainerStyle={styles.gridList}
      ListHeaderComponent={<View style={styles.gridHeader}>{header}</View>}
      ListEmptyComponent={empty}
      ListFooterComponent={
        <PageFooter
          loading={query.isFetchingNextPage}
          error={query.isFetchNextPageError ? query.error : null}
          onRetry={() => void query.fetchNextPage()}
          testID="shares-next"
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
          onRefresh={() => void query.refetch()}
        />
      }
      renderItem={({ item }) => (
        <ShareTile share={item} size={tile} onPress={() => router.push(`/paylasim/${item.id}`)} />
      )}
    />
  );
}

function ShareTile({ share, size, onPress }: { share: Share; size: number; onPress: () => void }) {
  const { colors } = useTheme();
  const visibility = share.own?.visibility;
  const badge =
    visibility === 'AUTO_HIDDEN'
      ? {
          text: GRID_TEXTS.reviewing,
          icon: 'gozyok' as const,
          bg: colors.warningSoft,
          fg: colors.warningStrong,
        }
      : visibility === 'SUSPENSION_HIDDEN'
        ? {
            text: GRID_TEXTS.violation,
            icon: 'uyari' as const,
            bg: colors.dangerSoft,
            fg: colors.dangerStrong,
          }
        : null;
  return (
    <Pressable
      testID={`share-tile-${share.id}`}
      accessibilityRole="button"
      accessibilityLabel={badge ? `${GRID_TEXTS.open}, ${badge.text}` : GRID_TEXTS.open}
      onPress={onPress}
      style={[styles.tile, { width: size, backgroundColor: colors.surface2 }]}
    >
      {share.photo ? <ShareImage media={share.photo} size="small" own /> : null}
      {badge ? (
        <View
          testID={`share-tile-badge-${share.id}`}
          style={[styles.tileBadge, { backgroundColor: badge.bg, maxWidth: size - 8 }]}
        >
          <Icon name={badge.icon} color={badge.fg} size={14} />
          <Text style={[styles.tileBadgeText, { color: badge.fg }]}>{badge.text}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

// ---------- Giydiklerim (P-31) ----------

function WornList({ header }: { header: ReactElement }) {
  const { colors } = useTheme();
  const online = useIsOnline();
  const bridge = useShareBridge();
  // Kuyruk hâli değişince (gönderiliyor → işleniyor → hazır) kartlar yeniden çizilir.
  const queue = useShareQueue();
  const today = useLocalDate();
  const query = useWearLogs();

  const logs = useMemo(() => {
    const seen = new Set<string>();
    const all: WearLog[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const log of page.items) {
        if (seen.has(log.id)) continue;
        seen.add(log.id);
        all.push(log);
      }
    }
    return all;
  }, [query.data]);
  const rows = useMemo(() => wornRows(logs, today), [logs, today]);

  let empty: ReactElement | undefined;
  if (logs.length === 0) {
    if (query.isSuccess) {
      empty = (
        <StateBlock icon="tisort" title={T.emptyTitle} body={T.emptyBody} testID="worn-empty" />
      );
    } else if (query.isError || (!online && query.isPending)) {
      const offline = !online || query.error instanceof NetworkError;
      empty = (
        <View style={styles.padded}>
          <MessageBox
            kind="err"
            icon={offline ? 'baglantiyok' : 'uyari'}
            text={offline ? T.offline : T.error}
            testID="worn-error"
          >
            <Button
              label={T.retry}
              variant="secondary"
              small
              icon="yenile"
              onPress={() => void query.refetch()}
              testID="worn-retry"
            />
          </MessageBox>
        </View>
      );
    } else {
      empty = <WornSkeleton />;
    }
  }

  return (
    <FlatList
      key="worn"
      testID="worn-list"
      data={rows}
      extraData={queue}
      keyExtractor={(row) => row.key}
      contentContainerStyle={styles.list}
      ListHeaderComponent={
        <View>
          {header}
          <View style={styles.noticePad}>
            <RemovedNotice testID="worn-removed-notice" />
          </View>
        </View>
      }
      ListEmptyComponent={empty}
      ListFooterComponent={
        <PageFooter
          loading={query.isFetchingNextPage}
          error={query.isFetchNextPageError ? query.error : null}
          onRetry={() => void query.fetchNextPage()}
          testID="worn-next"
        />
      }
      onEndReachedThreshold={0.5}
      onEndReached={() => {
        // Sonraki sayfa hatasında kendiliğinden yinelenmez; "Tekrar dene" ile istenir.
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
      renderItem={({ item: row }) =>
        row.kind === 'day' ? (
          <Text
            accessibilityRole="header"
            style={[styles.day, { color: colors.textMuted }]}
            testID={row.key}
          >
            {row.title}
          </Text>
        ) : (
          <View style={styles.cardGap}>
            <WornLogCard log={row.log} today={today} bridge={bridge} offline={!online} />
          </View>
        )
      }
    />
  );
}

function WornSkeleton() {
  const { colors } = useTheme();
  return (
    <View testID="worn-loading" accessibilityLabel={T.loading} style={styles.skeleton}>
      <View style={[styles.skLabel, { backgroundColor: colors.surface3 }]} />
      {[0, 1].map((n) => (
        <View
          key={n}
          style={[styles.skCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          <View style={[styles.skBadge, { backgroundColor: colors.surface3 }]} />
          <View style={styles.skThumbs}>
            {[0, 1, 2].map((m) => (
              <View key={m} style={[styles.skThumb, { backgroundColor: colors.surface3 }]} />
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  topBar: {
    minHeight: sizes.topBar,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.lg,
    paddingRight: sizes.topBarPad,
  },
  title: { ...typography.title, flex: 1 },
  headerPad: { paddingHorizontal: 0 },
  gridHeader: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  noticePad: { marginTop: spacing.md },
  list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl },
  gridList: { paddingBottom: spacing.xxl },
  gridRow: { flexDirection: 'row', gap: GRID_GAP, marginBottom: GRID_GAP },
  tile: { aspectRatio: 4 / 5, overflow: 'hidden' },
  tileBadge: {
    position: 'absolute',
    left: 4,
    bottom: 4,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xs,
    minHeight: 24,
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  tileBadgeText: { ...typography.caption, fontWeight: '600', flexShrink: 1 },
  profile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.lg,
  },
  initial: {
    width: INITIAL_SIZE,
    height: INITIAL_SIZE,
    borderRadius: INITIAL_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initialText: { fontSize: 26, fontWeight: '700' },
  grow: { flex: 1 },
  name: { ...typography.h2 },
  small: { ...typography.small },
  friends: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, marginTop: spacing.xs },
  seg: {
    flexDirection: 'row',
    borderWidth: sizes.borderStrongWidth,
    borderRadius: radius.md,
    overflow: 'hidden',
    minHeight: sizes.minTouch,
    marginBottom: spacing.xs,
  },
  segItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  segDivider: { borderLeftWidth: sizes.borderStrongWidth },
  segText: { fontSize: 15, fontWeight: '500', textAlign: 'center' },
  segOn: { fontWeight: '700' },
  day: { ...typography.label, marginTop: spacing.lg, marginBottom: spacing.sm },
  cardGap: { marginBottom: spacing.sm },
  padded: { paddingTop: spacing.lg },
  skeleton: { gap: spacing.sm, paddingTop: spacing.lg },
  skLabel: { width: 160, height: 12, borderRadius: radius.sm },
  skCard: { borderWidth: 1, borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm },
  skBadge: { width: 120, height: 20, borderRadius: radius.sm },
  skThumbs: { flexDirection: 'row', gap: spacing.sm },
  skThumb: { width: 48, height: 48, borderRadius: radius.sm },
});
