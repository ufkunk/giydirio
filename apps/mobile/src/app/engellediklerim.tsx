// Y-05 Engellediklerim (g6-ayarlar-4, -360; akis.md Y-05; KOMBIN-MODERASYON-01, -02, karar 29, 48;
// sözleşme 15.3, 15.4). Y-01 Ayarlar > Gizlilik'ten açılır.
// - Açıklama cümlesi + kart: satırda baş harf, görünen ad (güncel ad, karar 48), "@ad · 3 Aralık
//   tarihinde engellendi"; altında satır genişliğinde iki eşit düğme "Şikayet et" (→ M-01 kullanıcı
//   şikayeti) ve "Engeli kaldır" (onay). 1,3 kat yazıda düğme 140'a sığmazsa alt alta iner.
//   Kişiye dokunmak bir şey açmaz (engelliyken profil görünmez).
// - Sayfalı (en yeni engel üstte), aşağı çekip yenileme. Liste önbellekten gösterilmez (kalıcı
//   önbelleğe yazılmaz, ekrandan çıkınca bellekten düşer); her açılışta sunucudan okunur.
// - Boş: "Engellediğin kimse yok"; yükleniyor: iskelet; hata: kutu + "Tekrar dene" (429'da
//   `Retry-After` dolana kadar pasif).
// - "Engel kaldırılsın mı?" (tehlikesiz, birincil); 204 → satır kalkar, "Engel kaldırıldı."; bağlantı
//   yoksa pencerede "Bağlantı yok." + "Tekrar dene" (pencere açık kalır); `429`: metin + "Engeli
//   kaldır" `Retry-After` dolana kadar pasif (kilit kullanıcıya bağlı, pencere kapanınca sürer).
import type { UserSummary } from '@kombin/contract';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState, type ReactElement } from 'react';
import { FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, NetworkError, isApiError } from '../api/errors.ts';
import { useMe } from '../api/me.ts';
import { isAbort, messageFor } from '../auth/submitErrors.ts';
import { useRemainingSeconds } from '../auth/useRemaining.ts';
import { Button } from '../components/Button.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Toast, useToast } from '../components/Toast.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { BLOCK_KEYS, fetchBlocks, unblockUser, type BlockedUser } from '../moderation/api.ts';
import { afterUnblock } from '../moderation/cache.ts';
import { noteUserUnblocked } from '../moderation/events.ts';
import { useUnblockLock } from '../moderation/reportLock.ts';
import { BLOCKED_TEXTS as T, blockedDate } from '../moderation/texts.ts';
import { useIsOnline } from '../network/online.ts';
import { StateBlock } from '../outfit/StateBlock.tsx';
import { useSinglePush } from '../settings/useSinglePush.ts';
import { uniqueItems } from '../share/hooks.ts';
import { Initial } from '../share/ShareCard.tsx';
import {
  ListError,
  PersonSkeleton,
  cardEdge,
  useInvalidCursorReset,
} from '../social/ListParts.tsx';
import { useTheme } from '../theme/theme.ts';
import { spacing, typography } from '../theme/tokens.ts';
import type { Page } from '../wear/api.ts';
import { PageFooter } from '../wear/components.tsx';
import { nextCursorOf } from '../wear/hooks.ts';

/** 1,3 kat yazıda düğme bu genişliğe sığmazsa alt alta iner (g6-ayarlar-360 notu). */
const ACTION_MIN_WIDTH = 140;

type UnblockProblem =
  { readonly kind: 'offline' } | { readonly kind: 'api'; readonly text: string };

export default function BlockedUsersScreen() {
  const router = useRouter();
  const client = useQueryClient();
  const push = useSinglePush();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const online = useIsOnline();
  const { message: toast, show: showToast, hide: hideToast } = useToast();
  const query = useInfiniteQuery({
    queryKey: BLOCK_KEYS.blocks,
    queryFn: ({ pageParam, signal }) => fetchBlocks(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<BlockedUser>, all: Page<BlockedUser>[]) =>
      nextCursorOf(last, all),
    refetchOnMount: 'always',
    gcTime: 0,
  });
  const rows = useMemo(() => uniqueItems(query.data?.pages), [query.data]);
  const nextPageError = query.isFetchNextPageError ? query.error : null;
  useInvalidCursorReset(nextPageError, BLOCK_KEYS.blocks);

  const [confirm, setConfirm] = useState<UserSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<UnblockProblem | null>(null);
  const running = useRef(false);
  const me = useMe(true);
  const { lock, set: setLock } = useUnblockLock(me.data?.id ?? null);
  const lockSeconds = useRemainingSeconds(lock?.until ?? null);
  const locked = lockSeconds > 0 && lock !== null;

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/ayarlar');
  }, [router]);

  const runUnblock = async () => {
    const user = confirm;
    if (!user || running.current) return;
    running.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await unblockUser(user.id);
      await afterUnblock(client, user.id);
      noteUserUnblocked(user.id);
      setConfirm(null);
      showToast(T.unblocked);
    } catch (error) {
      if (error instanceof ApiError && error.status === 429 && setLock(error)) {
        // Kilit kullanıcıya bağlı; pencere kapanıp açılsa da `Retry-After` dolana kadar sürer.
      } else if (!isAbort(error)) {
        setProblem(
          error instanceof ApiError
            ? { kind: 'api', text: error.status >= 500 ? T.error : messageFor(error) }
            : error instanceof NetworkError
              ? { kind: 'offline' }
              : { kind: 'api', text: T.error },
        );
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  let empty: ReactElement | undefined;
  if (rows.length === 0) {
    if (query.isSuccess && !query.hasNextPage) {
      empty = (
        <StateBlock icon="engel" title={T.emptyTitle} body={T.emptyBody} testID="blocked-empty" />
      );
    } else if (query.isError || (!online && query.isPending)) {
      empty = (
        <ListError
          error={query.isError ? query.error : new NetworkError()}
          errorUpdatedAt={query.errorUpdatedAt}
          offline={!online}
          onRetry={() => void query.refetch()}
          testID="blocked-error"
        />
      );
    } else {
      empty = <PersonSkeleton rows={2} testID="blocked-loading" label={T.loading} />;
    }
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]} testID="screen-blocked">
      <TopBar title={T.title} onBack={leave} />
      <FlatList
        testID="blocked-list"
        data={rows}
        keyExtractor={(row) => row.id}
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + spacing.xxl }]}
        ListHeaderComponent={
          <Text style={[styles.intro, { color: colors.textMuted }]}>{T.intro}</Text>
        }
        ListEmptyComponent={empty}
        ListFooterComponent={
          <PageFooter
            loading={query.isFetchingNextPage}
            error={isApiError(nextPageError, 'INVALID_CURSOR') ? null : nextPageError}
            onRetry={() => void query.fetchNextPage()}
            testID="blocked-next"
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
        renderItem={({ item, index }) => (
          <View style={cardEdge(colors, index, rows.length)}>
            <BlockedRow
              row={item}
              first={index === 0}
              onReport={() =>
                push({ pathname: '/sikayet', params: { tur: 'kullanici', id: item.user.id } })
              }
              onUnblock={() => {
                setProblem(null);
                setConfirm(item.user);
              }}
            />
          </View>
        )}
      />
      <ConfirmDialog
        visible={confirm !== null}
        testID="unblock-dialog"
        title={T.unblockTitle}
        body={T.unblockBody(confirm?.displayName ?? '')}
        confirmLabel={T.unblock}
        cancelLabel={T.cancel}
        busy={busy}
        onConfirm={() => void runUnblock()}
        onCancel={() => {
          if (running.current) return;
          setConfirm(null);
          setProblem(null);
        }}
        error={
          problem !== null
            ? problem.kind === 'offline'
              ? T.offline
              : problem.text
            : locked
              ? messageFor(lock.error)
              : null
        }
        errorKind={problem?.kind === 'offline' ? 'offline' : 'final'}
        retryLabel={T.retry}
        confirmDisabled={locked}
      />
      <Toast message={toast} onHide={hideToast} />
    </View>
  );
}

function BlockedRow({
  row,
  first,
  onReport,
  onUnblock,
}: {
  row: BlockedUser;
  first: boolean;
  onReport: () => void;
  onUnblock: () => void;
}) {
  const { colors } = useTheme();
  const name = row.user.displayName;
  return (
    <View
      testID={`blocked-${row.id}`}
      style={[styles.row, !first && { borderTopWidth: 1, borderTopColor: colors.border }]}
    >
      <View style={styles.identity} accessible>
        <Initial name={name} size={40} />
        <View style={styles.texts}>
          <Text style={[styles.name, { color: colors.text }]} numberOfLines={2}>
            {name}
          </Text>
          <Text style={[styles.small, { color: colors.textMuted }]}>
            {T.since(row.user.username, blockedDate(row.blockedAt))}
          </Text>
        </View>
      </View>
      <View style={styles.actions}>
        <Button
          label={T.report}
          icon="sikayet"
          variant="secondary"
          small
          onPress={onReport}
          accessibilityLabel={T.reportLabel(name)}
          style={styles.action}
          testID={`blocked-report-${row.id}`}
        />
        <Button
          label={T.unblock}
          variant="secondary"
          small
          onPress={onUnblock}
          accessibilityLabel={T.unblockLabel(name)}
          style={styles.action}
          testID={`blocked-unblock-${row.id}`}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  list: { paddingHorizontal: spacing.lg },
  intro: { ...typography.small, paddingBottom: spacing.md },
  row: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.md },
  identity: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  texts: { flex: 1 },
  name: { ...typography.bodyStrong },
  small: { ...typography.small },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  // Eşit genişlik; sığmazsa alt satıra iner (her biri en az 44 yükseklik, Button `small`).
  action: { flexGrow: 1, flexBasis: ACTION_MIN_WIDTH, alignSelf: 'auto' },
});
