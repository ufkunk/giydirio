// M-05 Askıdaki hesaplar (g6-ayarlar-12; akis.md M-05; KOMBIN-MODERASYON-03; sözleşme 16.6, 16.7).
// Y-01 Ayarlar > Moderasyon > "Askıdaki hesaplar"dan açılır; yalnız MODERATOR / OWNER.
// - Kart içinde satırlar (en yeni askıdan eskiye, sayfalı): baş harf, görünen ad, @ad, "Askıya
//   alındı: 9 Aralık 2026, 14:20", "Askıya alan: @ad" (ad yoksa: moderatör hesabını
//   silmişse, `suspendedByDeleted`, "silinmiş moderatör"; değilse "bilinmiyor"). "Askıyı kaldır"
//   yalnız `canUnsuspend` ise; değilse düğme yok, neden satırı. Kişiye dokunmak bir şey açmaz.
// - Liste önbellekten gösterilmez (kalıcı önbelleğe yazılmaz, ekrandan çıkınca bellekten düşer).
// - Onay "Askı kaldırılsın mı?" (tehlikesiz) → `204`: satır kalkar, "Askı kaldırıldı."; `404` (bu
//   arada kaldırıldı): satır sessizce kalkar; `403`: pencerede "Bu işlem için yetkin yok."; bağlantı
//   yok: pencerede "Bağlantı yok." + "Tekrar dene" (pencere açık kalır).
// - Boş: "Askıda hesap yok"; yükleniyor: iskelet; hata: kutu + "Tekrar dene". Liste `403`: ekran
//   kapanır (rol düştü).
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, NetworkError, isApiError } from '../api/errors.ts';
import { isAbort, messageFor } from '../auth/submitErrors.ts';
import { Button } from '../components/Button.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Toast, useToast } from '../components/Toast.tsx';
import { TopBar } from '../components/TopBar.tsx';
import {
  MODERATION_KEYS,
  fetchSuspended,
  unsuspendUser,
  type SuspendedUser,
} from '../moderation/moderatorApi.ts';
import { afterForbidden, afterUnsuspend, forgetSuspended } from '../moderation/moderatorState.ts';
import { SUSPENDED_TEXTS as T, suspendedDateTime } from '../moderation/texts.ts';
import { useLeave, useModeratorGuard } from '../moderation/useModeratorGuard.ts';
import { useIsOnline } from '../network/online.ts';
import { StateBlock } from '../outfit/StateBlock.tsx';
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

type Problem = { readonly kind: 'offline' } | { readonly kind: 'final'; readonly text: string };

export default function SuspendedUsersScreen() {
  const client = useQueryClient();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const online = useIsOnline();
  const leave = useLeave('/ayarlar');
  const guard = useModeratorGuard(leave);
  const { allowed } = guard;
  const { message: toast, show: showToast, hide: hideToast } = useToast();

  const query = useInfiniteQuery({
    queryKey: MODERATION_KEYS.suspended,
    queryFn: ({ pageParam, signal }) => fetchSuspended(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<SuspendedUser>, all: Page<SuspendedUser>[]) =>
      nextCursorOf(last, all),
    enabled: allowed,
    refetchOnMount: 'always',
    gcTime: 0,
  });
  const rows = useMemo(() => uniqueItems(query.data?.pages), [query.data]);
  const nextPageError = query.isFetchNextPageError ? query.error : null;
  useInvalidCursorReset(nextPageError, MODERATION_KEYS.suspended);

  const forbidden = isApiError(query.error, 'FORBIDDEN');
  useEffect(() => {
    if (!forbidden) return;
    afterForbidden(client);
    leave();
  }, [forbidden, client, leave]);

  const [confirm, setConfirm] = useState<SuspendedUser | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const running = useRef(false);

  const runUnsuspend = async () => {
    const user = confirm;
    if (!user || running.current) return;
    running.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await unsuspendUser(user.id);
      await forgetSuspended(client, user.id);
      afterUnsuspend(client);
      setConfirm(null);
      showToast(T.done);
    } catch (error) {
      if (isAbort(error)) {
        // Ekrandan çıkıldı.
      } else if (error instanceof ApiError && error.status === 404) {
        // Askı bu arada kaldırıldı ya da hesap yok: satır sessizce kalkar (g6-ayarlar-12 notu).
        await forgetSuspended(client, user.id);
        setConfirm(null);
      } else if (error instanceof ApiError) {
        if (error.code === 'FORBIDDEN') afterForbidden(client);
        setProblem({
          kind: 'final',
          text:
            error.code === 'FORBIDDEN'
              ? T.forbidden
              : error.status >= 500
                ? T.error
                : messageFor(error),
        });
      } else if (error instanceof NetworkError) {
        setProblem({ kind: 'offline' });
      } else {
        setProblem({ kind: 'final', text: T.error });
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  let empty: ReactElement | undefined;
  if (rows.length === 0) {
    if (guard.meError) {
      // Rol okunamadı: sonsuz iskelet yerine hata + "Tekrar dene" (`me` yeniden okunur).
      empty = (
        <ListError
          error={guard.meError}
          errorUpdatedAt={guard.meErrorUpdatedAt}
          offline={!online}
          onRetry={guard.retryMe}
          testID="suspended-error"
        />
      );
    } else if (query.isSuccess && !query.hasNextPage) {
      empty = (
        <StateBlock icon="kalkan" tone="success" title={T.emptyTitle} testID="suspended-empty" />
      );
    } else if ((query.isError && !forbidden) || (!online && query.isPending)) {
      empty = (
        <ListError
          error={query.isError ? query.error : new NetworkError()}
          errorUpdatedAt={query.errorUpdatedAt}
          offline={!online}
          onRetry={() => void query.refetch()}
          testID="suspended-error"
        />
      );
    } else {
      empty = <PersonSkeleton rows={2} testID="suspended-loading" label={T.loading} />;
    }
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]} testID="screen-suspended">
      <TopBar title={T.title} onBack={leave} />
      <FlatList
        testID="suspended-list"
        data={rows}
        keyExtractor={(row) => row.id}
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + spacing.xxl }]}
        ListEmptyComponent={empty}
        ListFooterComponent={
          <PageFooter
            loading={query.isFetchingNextPage}
            error={isApiError(nextPageError, 'INVALID_CURSOR') ? null : nextPageError}
            onRetry={() => void query.fetchNextPage()}
            testID="suspended-next"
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
            <SuspendedRow
              row={item}
              first={index === 0}
              onUnsuspend={() => {
                setProblem(null);
                setConfirm(item);
              }}
            />
          </View>
        )}
      />
      <ConfirmDialog
        visible={confirm !== null}
        testID="unsuspend-dialog"
        title={T.confirmTitle}
        body={T.confirmBody(confirm?.username ?? '')}
        confirmLabel={T.unsuspend}
        cancelLabel={T.cancel}
        busy={busy}
        onConfirm={() => void runUnsuspend()}
        onCancel={() => {
          if (running.current) return;
          setConfirm(null);
          setProblem(null);
        }}
        error={problem ? (problem.kind === 'offline' ? T.offline : problem.text) : null}
        errorKind={problem?.kind === 'offline' ? 'offline' : 'final'}
        retryLabel={T.retry}
        confirmDisabled={problem?.kind === 'final'}
      />
      <Toast message={toast} onHide={hideToast} />
    </View>
  );
}

function SuspendedRow({
  row,
  first,
  onUnsuspend,
}: {
  row: SuspendedUser;
  first: boolean;
  onUnsuspend: () => void;
}) {
  const { colors } = useTheme();
  const name = row.displayName || row.username;
  return (
    <View
      testID={`suspended-${row.id}`}
      style={[styles.row, !first && { borderTopWidth: 1, borderTopColor: colors.border }]}
    >
      <View style={styles.identity} accessible>
        <Initial name={name} size={40} />
        <View style={styles.texts}>
          <Text style={[styles.name, { color: colors.text }]}>{name}</Text>
          <Text style={[styles.small, { color: colors.textMuted }]}>@{row.username}</Text>
          <Text style={[styles.small, styles.gap4, { color: colors.text }]}>
            {T.suspendedAt(suspendedDateTime(row.suspendedAt))}
          </Text>
          <Text style={[styles.small, { color: colors.textMuted }]}>
            {T.suspendedBy(row.suspendedByUsername, row.suspendedByDeleted)}
          </Text>
          {row.canUnsuspend ? null : (
            <Text style={[styles.small, styles.gap4, { color: colors.textMuted }]}>
              {T.ownerOnly}
            </Text>
          )}
        </View>
      </View>
      {row.canUnsuspend ? (
        <View style={styles.actions}>
          <Button
            label={T.unsuspend}
            variant="secondary"
            small
            onPress={onUnsuspend}
            accessibilityLabel={T.unsuspendLabel(name)}
            style={styles.action}
            testID={`unsuspend-${row.id}`}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  list: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  row: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.sm },
  identity: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  texts: { flex: 1, minWidth: 150 },
  name: { ...typography.bodyStrong },
  small: { ...typography.small },
  gap4: { marginTop: spacing.xs },
  // `.prow.alta .acts`: düğme satır genişliğinde, ad hizasında (52 içeride).
  actions: { paddingLeft: 52, flexDirection: 'row' },
  action: { flex: 1, alignSelf: 'auto' },
});
