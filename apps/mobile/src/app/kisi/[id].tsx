// P-22 Kişi profili (g5-paylasim-10; KOMBIN-ARKADAS-03, -04; sözleşme 7.2, 7.3, 7.5, 7.8-7.11).
// - Üst bar: geri; ⋯ (kendi profilim ve 404 hariç; g5-paylasim-10): arkadaşken "Arkadaşlıktan
//   çıkar", her durumda "Şikayet et" (→ M-01 kullanıcı şikayeti) ve kırmızı "Engelle" (→ M-02).
//   Engellenince profil kapanır, önceki ekrana dönülür (M6b; moderation/events).
// - Baş: baş harf (64), görünen ad, @kullanıcı adı. Arkadaş sayısı GÖSTERİLMEZ (karar 34).
// - Arkadaş: paylaşım ızgarası (7.3; 3 sütun, 4:5, 2 aralık, sayfalı); kareye dokununca P-02.
//   Paylaşım yoksa "Henüz paylaşımı yok". Arkadaşın fotoğrafları diske yazılmaz.
// - Arkadaş değil: yalnız ilişki düğmesi ("Arkadaş ekle" / "İstek gönderildi" / Reddet + Kabul et)
//   ve "Paylaşımları yalnız arkadaşları görebilir." kutusu; ızgara isteği yapılmaz.
// - `404` (engel, askı, silinme): "Bulunamadı." + "Bu hesap artık görüntülenemiyor.", ⋯ yok.
// - "Arkadaşlıktan çıkar" onay ister (README 6.14); onayda 7.5, profil "arkadaş değil" hâline döner.
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Share } from '@kombin/contract';
import { ApiError, isApiError } from '../../api/errors.ts';
import { BottomSheet } from '../../components/BottomSheet.tsx';
import { Button } from '../../components/Button.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { Icon, type IconName } from '../../components/Icon.tsx';
import { MessageBox } from '../../components/MessageBox.tsx';
import { IconButton, TopBar } from '../../components/TopBar.tsx';
import { ShareImage } from '../../media/ShareImage.tsx';
import { requestBlock } from '../../moderation/BlockDialog.tsx';
import { useLeaveAfterModeration } from '../../moderation/events.ts';
import { BLOCK_TEXTS, REPORT_TEXTS } from '../../moderation/texts.ts';
import { useIsOnline } from '../../network/online.ts';
import { StateBlock } from '../../outfit/StateBlock.tsx';
import { useSinglePush } from '../../settings/useSinglePush.ts';
import { uniqueItems } from '../../share/hooks.ts';
import { SOCIAL_KEYS } from '../../social/api.ts';
import {
  useRelationshipActions,
  useUnfriend,
  useUserProfile,
  useUserShares,
} from '../../social/hooks.ts';
import { ListError, ProblemBox, useInvalidCursorReset } from '../../social/ListParts.tsx';
import { RelationshipControl } from '../../social/PersonRow.tsx';
import { FRIENDS_TEXTS, PROFILE_TEXTS as T } from '../../social/texts.ts';
import { useTheme } from '../../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../../theme/tokens.ts';
import { PageFooter } from '../../wear/components.tsx';
import { upperTr } from '../../wear/texts.ts';

const INITIAL_SIZE = 64;
const GRID_GAP = 2;
const COLUMNS = 3;

export default function PersonProfileScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const router = useRouter();
  // Çift dokunuşta iki M-01 açılmasın (Kugisaki M6b K-6).
  const singlePush = useSinglePush();
  const client = useQueryClient();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const online = useIsOnline();
  const { width } = useWindowDimensions();
  const profile = useUserProfile(id);
  const actions = useRelationshipActions();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const unfriend = useUnfriend(
    id,
    useCallback(() => setConfirmOpen(false), []),
  );

  const data = profile.data;
  const friend = data?.relationship.status === 'FRIEND';
  const showGrid = data !== undefined && (friend || data.isMe);
  // Izgara isteği diskteki eski profile göre değil, bu açılışta ağdan okunan profile göre gider
  // (ya da okuma denemesi bitene kadar bekler); önbellekteki ızgara bu arada gösterilir.
  const shares = useUserShares(id, showGrid && profile.isFetchedAfterMount);
  const items = useMemo(() => uniqueItems(shares.data?.pages), [shares.data]);
  const nextPageError = shares.isFetchNextPageError ? shares.error : null;
  useInvalidCursorReset(nextPageError, SOCIAL_KEYS.userShares(id));
  const notFound = profile.error instanceof ApiError && profile.error.status === 404;

  // Izgara `403 NOT_FRIENDS` aldıysa arkadaşlık bu arada kalkmıştır: profil yeniden okunur.
  const lostFriendship = isApiError(shares.error, 'NOT_FRIENDS') && friend;
  useEffect(() => {
    if (lostFriendship) void client.invalidateQueries({ queryKey: SOCIAL_KEYS.user(id) });
  }, [lostFriendship, client, id]);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/arkadaslar');
  }, [router]);

  // Bu kişi engellendi (bu ekrandan ya da üstteki M-01 sonucundan): profil kapanır.
  useLeaveAfterModeration({ userId: id }, leave);

  const tile = (width - GRID_GAP * (COLUMNS - 1)) / COLUMNS;

  if (notFound) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.bg }]}>
        <TopBar title="" onBack={leave} />
        <View style={styles.center}>
          <StateBlock
            icon="profil"
            title={T.notFoundTitle}
            body={T.notFoundBody}
            testID="person-not-found"
          />
        </View>
      </View>
    );
  }

  const name = data?.user.displayName ?? '';
  const header = (
    <View style={styles.headerPad}>
      {data ? (
        <View style={styles.profile} testID="person-header">
          <View
            style={[styles.initial, { backgroundColor: colors.primarySoft }]}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Text style={[styles.initialText, { color: colors.primaryStrong }]}>
              {upperTr(name.trim().charAt(0))}
            </Text>
          </View>
          <View style={styles.grow}>
            <Text accessibilityRole="header" style={[styles.name, { color: colors.text }]}>
              {name}
            </Text>
            <Text style={[styles.small, { color: colors.textMuted }]}>@{data.user.username}</Text>
          </View>
        </View>
      ) : profile.isError ? (
        <ListError
          error={profile.error}
          errorUpdatedAt={profile.errorUpdatedAt}
          offline={!online}
          onRetry={() => void profile.refetch()}
          testID="person-error"
        />
      ) : (
        <View
          style={styles.profile}
          testID="person-loading"
          accessibilityLabel={FRIENDS_TEXTS.loading}
        >
          <View style={[styles.initial, { backgroundColor: colors.surface3 }]} />
          <View style={[styles.grow, styles.skLines]}>
            <View style={[styles.skLine, { width: 160, backgroundColor: colors.surface3 }]} />
            <View style={[styles.skLine, { width: 90, backgroundColor: colors.surface3 }]} />
          </View>
        </View>
      )}
      {actions.problem ? (
        <View style={styles.gap}>
          <ProblemBox
            problem={actions.problem.problem}
            onRetry={actions.retry}
            testID="person-action-problem"
          />
        </View>
      ) : null}
      {data && !data.isMe && !friend ? (
        <View style={styles.notFriend}>
          <RelationshipControl
            userId={data.user.id}
            relationship={data.relationship}
            busy={actions.busy !== null}
            disabled={actions.busy !== null}
            onAction={(action) => void actions.run(action)}
            full
            showReject
            testID="person"
          />
          <MessageBox kind="info" icon="kilit" text={T.friendsOnly} testID="person-friends-only" />
        </View>
      ) : null}
    </View>
  );

  let empty: ReactElement | undefined;
  if (showGrid && items.length === 0) {
    if (shares.isSuccess && !shares.hasNextPage) {
      empty = <StateBlock icon="akis" title={T.noSharesTitle} testID="person-shares-empty" />;
    } else if (shares.isError && !isApiError(shares.error, 'NOT_FRIENDS')) {
      empty = (
        <View style={styles.headerPad}>
          <ListError
            error={shares.error}
            errorUpdatedAt={shares.errorUpdatedAt}
            offline={!online}
            onRetry={() => void shares.refetch()}
            testID="person-shares-error"
          />
        </View>
      );
    } else if (!shares.isError) {
      empty = (
        <View testID="person-shares-loading" style={styles.gridRow}>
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
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar
        title=""
        onBack={leave}
        right={
          data && !data.isMe ? (
            <IconButton
              icon="daha"
              label={T.more}
              onPress={() => setMenuOpen(true)}
              testID="person-menu"
            />
          ) : undefined
        }
      />
      <FlatList
        testID="person-grid"
        data={showGrid ? items : []}
        numColumns={COLUMNS}
        keyExtractor={(share) => share.id}
        columnWrapperStyle={styles.gridRow}
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        ListFooterComponent={
          showGrid ? (
            <PageFooter
              loading={shares.isFetchingNextPage}
              error={isApiError(nextPageError, 'INVALID_CURSOR') ? null : nextPageError}
              onRetry={() => void shares.fetchNextPage()}
              testID="person-shares-next"
            />
          ) : undefined
        }
        onEndReachedThreshold={0.5}
        onEndReached={() => {
          if (shares.hasNextPage && !shares.isFetchingNextPage && !shares.isFetchNextPageError) {
            void shares.fetchNextPage();
          }
        }}
        refreshControl={
          <RefreshControl
            refreshing={profile.isRefetching}
            onRefresh={() => {
              void profile.refetch();
              if (showGrid) void shares.refetch();
            }}
          />
        }
        renderItem={({ item }) => (
          <GridTile
            share={item}
            size={tile}
            own={data?.isMe === true}
            onPress={() => router.push(`/paylasim/${item.id}`)}
          />
        )}
      />
      <BottomSheet visible={menuOpen} onClose={() => setMenuOpen(false)} testID="person-menu-sheet">
        {friend ? (
          <MenuRow
            icon="arkadas"
            label={T.unfriend}
            testID="person-menu-unfriend"
            onPress={() => {
              setMenuOpen(false);
              unfriend.clearProblem();
              setConfirmOpen(true);
            }}
          />
        ) : null}
        <MenuRow
          icon="sikayet"
          label={REPORT_TEXTS.menu}
          testID="person-menu-report"
          onPress={() => {
            setMenuOpen(false);
            singlePush({ pathname: '/sikayet', params: { tur: 'kullanici', id } });
          }}
        />
        <MenuRow
          icon="engel"
          label={BLOCK_TEXTS.menu}
          danger
          testID="person-menu-block"
          onPress={() => {
            setMenuOpen(false);
            if (data) requestBlock({ user: data.user, friend });
          }}
        />
        <View style={styles.menuCancel}>
          <Button label={T.cancel} variant="secondary" onPress={() => setMenuOpen(false)} />
        </View>
      </BottomSheet>
      <ConfirmDialog
        visible={confirmOpen}
        title={T.unfriendTitle}
        body={T.unfriendBody(name)}
        confirmLabel={T.unfriendConfirm}
        cancelLabel={T.cancel}
        danger
        busy={unfriend.busy}
        error={
          unfriend.problem === null
            ? null
            : unfriend.problem.kind === 'offline'
              ? FRIENDS_TEXTS.offline
              : unfriend.problem.text
        }
        retryLabel={FRIENDS_TEXTS.retry}
        onConfirm={() => void unfriend.confirm()}
        onCancel={() => {
          setConfirmOpen(false);
          unfriend.clearProblem();
        }}
        testID="person-unfriend"
      />
    </View>
  );
}

function MenuRow({
  icon,
  label,
  danger = false,
  onPress,
  testID,
}: {
  icon: IconName;
  label: string;
  danger?: boolean;
  onPress: () => void;
  testID: string;
}) {
  const { colors } = useTheme();
  const color = danger ? colors.danger : colors.text;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.menuRow, pressed && { backgroundColor: colors.surface2 }]}
    >
      <Icon name={icon} color={color} />
      <Text style={[styles.body, { color }, danger && styles.danger]}>{label}</Text>
    </Pressable>
  );
}

function GridTile({
  share,
  size,
  own,
  onPress,
}: {
  share: Share;
  size: number;
  own: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={`person-tile-${share.id}`}
      accessibilityRole="button"
      accessibilityLabel={T.openShare}
      onPress={onPress}
      style={[styles.tile, { width: size, backgroundColor: colors.surface2 }]}
    >
      {share.photo ? <ShareImage media={share.photo} size="small" own={own} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, justifyContent: 'center' },
  headerPad: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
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
  body: { ...typography.body, flex: 1 },
  danger: { fontWeight: '600' },
  skLines: { gap: spacing.sm },
  skLine: { height: 16, borderRadius: radius.sm },
  gap: { marginBottom: spacing.md },
  notFriend: { gap: spacing.md },
  gridRow: { flexDirection: 'row', gap: GRID_GAP, marginBottom: GRID_GAP },
  tile: { aspectRatio: 4 / 5, overflow: 'hidden' },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRow,
  },
  menuCancel: { paddingTop: spacing.sm },
});
