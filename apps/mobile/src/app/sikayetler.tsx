// M-03 Şikayetler (g6-ayarlar-9, -360; akis.md M-03; KOMBIN-MODERASYON-03; sözleşme 16.1, 6.8).
// Y-01 Ayarlar > Moderasyon > "Şikayetler"den açılır; yalnız MODERATOR / OWNER.
// - Açıklama cümlesi + bana görünen açık kayıtlar eskiden yeniye (sayfalı). Satır: tür kutusu, hedef
//   @kullanıcı adı, "Paylaşım · 4 şikayet", nedenler ve sayıları, kalan süre (dakikada bir) ve
//   işaretler. Listede fotoğraf yok (16.1 medya döndürmez, liste görüntülemesi kayıt üretmez).
//   Satırın tamamı M-04'e gider.
// - Liste önbellekten gösterilmez (kalıcı önbelleğe yazılmaz, ekrandan çıkınca bellekten düşer).
//   Aşağı çekince ve ekran odaktayken 60 sn'de bir yenilenir (M-04 üstteyken durur); her
//   yenilemede Şikayetler rozeti de.
// - Boş: "Bekleyen şikayet yok."; yükleniyor: iskelet; hata: kutu + "Tekrar dene".
// - `403 FORBIDDEN` (rol düştü): ekran kapanır, `me` yeniden okunur (Y-01'den bölüm kalkar).
// - M-04'teki eylemden sonra dönülünce kapanan kayıt listede yoktur ve kısa bildirim görünür.
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NetworkError, isApiError } from '../api/errors.ts';
import { Icon } from '../components/Icon.tsx';
import { Toast, useToast } from '../components/Toast.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { CaseBadges, TypeTile, useMinuteNow } from '../moderation/CaseParts.tsx';
import { MODERATION_KEYS, fetchCases, type CaseSummary } from '../moderation/moderatorApi.ts';
import { afterForbidden, refreshCaseBadge, takeCasesFlash } from '../moderation/moderatorState.ts';
import { CASES_TEXTS as T, reasonLabel } from '../moderation/texts.ts';
import { useLeave, useModeratorGuard } from '../moderation/useModeratorGuard.ts';
import { useIsOnline } from '../network/online.ts';
import { StateBlock } from '../outfit/StateBlock.tsx';
import { useSinglePush } from '../settings/useSinglePush.ts';
import { uniqueItems } from '../share/hooks.ts';
import { ListError, useInvalidCursorReset } from '../social/ListParts.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import type { Page } from '../wear/api.ts';
import { PageFooter } from '../wear/components.tsx';
import { nextCursorOf } from '../wear/hooks.ts';

const CASES_POLL_MS = 60_000;

export default function CasesScreen() {
  const client = useQueryClient();
  const push = useSinglePush();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const online = useIsOnline();
  const now = useMinuteNow();
  const leave = useLeave('/ayarlar');
  const guard = useModeratorGuard(leave);
  const { allowed } = guard;
  const { message: toast, show: showToast, hide: hideToast } = useToast();

  // 60 sn yenileme yalnız ekran odaktayken: M-04 üstteyken liste arkada istek atmaz.
  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );

  const query = useInfiniteQuery({
    queryKey: MODERATION_KEYS.cases,
    queryFn: ({ pageParam, signal }) => fetchCases(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<CaseSummary>, all: Page<CaseSummary>[]) =>
      nextCursorOf(last, all),
    enabled: allowed,
    refetchOnMount: 'always',
    refetchInterval: focused ? CASES_POLL_MS : false,
    refetchIntervalInBackground: false,
    gcTime: 0,
  });
  const rows = useMemo(() => uniqueItems(query.data?.pages), [query.data]);
  const nextPageError = query.isFetchNextPageError ? query.error : null;
  useInvalidCursorReset(nextPageError, MODERATION_KEYS.cases);

  const forbidden = isApiError(query.error, 'FORBIDDEN');
  useEffect(() => {
    if (!forbidden) return;
    afterForbidden(client);
    leave();
  }, [forbidden, client, leave]);

  // Liste her yenilendiğinde rozet de aynı sayıyı göstersin (6.8 aynı görünürlük kuralı).
  const updatedAt = query.dataUpdatedAt;
  useEffect(() => {
    if (updatedAt > 0) refreshCaseBadge(client);
  }, [updatedAt, client]);

  useFocusEffect(
    useCallback(() => {
      const message = takeCasesFlash();
      if (message) showToast(message);
    }, [showToast]),
  );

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
          testID="cases-error"
        />
      );
    } else if (query.isSuccess && !query.hasNextPage) {
      empty = <StateBlock icon="kalkan" tone="success" title={T.emptyTitle} testID="cases-empty" />;
    } else if ((query.isError && !forbidden) || (!online && query.isPending)) {
      empty = (
        <ListError
          error={query.isError ? query.error : new NetworkError()}
          errorUpdatedAt={query.errorUpdatedAt}
          offline={!online}
          onRetry={() => void query.refetch()}
          testID="cases-error"
        />
      );
    } else {
      empty = <CasesSkeleton />;
    }
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]} testID="screen-cases">
      <TopBar title={T.title} onBack={leave} />
      <FlatList
        testID="cases-list"
        data={rows}
        keyExtractor={(row) => row.id}
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + spacing.xxl }]}
        ItemSeparatorComponent={Separator}
        ListHeaderComponent={
          <Text style={[styles.intro, { color: colors.textMuted }]}>{T.intro}</Text>
        }
        ListEmptyComponent={empty}
        ListFooterComponent={
          <PageFooter
            loading={query.isFetchingNextPage}
            error={isApiError(nextPageError, 'INVALID_CURSOR') ? null : nextPageError}
            onRetry={() => void query.fetchNextPage()}
            testID="cases-next"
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
          <CaseRow
            item={item}
            now={now}
            onPress={() => push({ pathname: '/sikayet-kaydi/[id]', params: { id: item.id } })}
          />
        )}
      />
      <Toast message={toast} onHide={hideToast} />
    </View>
  );
}

function Separator() {
  return <View style={styles.separator} />;
}

function CaseRow({ item, now, onPress }: { item: CaseSummary; now: number; onPress: () => void }) {
  const { colors } = useTheme();
  const kind = item.targetType === 'SHARE' ? T.kindShare : T.kindUser;
  const reasons = item.reasons
    .map((entry) => T.reasonCount(reasonLabel(entry.reason, item.targetType), entry.count))
    .join(' · ');
  return (
    <Pressable
      testID={`case-${item.id}`}
      accessibilityRole="button"
      accessibilityHint={T.openHint}
      onPress={onPress}
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: pressed ? colors.surface2 : colors.surface,
          borderColor: colors.border,
        },
      ]}
    >
      <View style={styles.head}>
        <TypeTile targetType={item.targetType} />
        <View style={styles.texts}>
          <Text style={[styles.name, { color: colors.text }]}>@{item.targetUsername}</Text>
          <Text style={[styles.small, { color: colors.textMuted }]}>
            {T.summary(kind, item.reportCount)}
          </Text>
        </View>
        <View style={styles.chevron}>
          <Icon name="ileri" color={colors.textMuted} size={sizes.iconSmall} />
        </View>
      </View>
      {reasons ? (
        <Text style={[styles.small, styles.indent, { color: colors.text }]}>{reasons}</Text>
      ) : null}
      <View style={styles.indent}>
        <CaseBadges item={item} now={now} />
      </View>
    </Pressable>
  );
}

function CasesSkeleton() {
  const { colors } = useTheme();
  return (
    <View testID="cases-loading" accessible accessibilityLabel={T.loading} style={styles.skWrap}>
      {[0, 1].map((n) => (
        <View
          key={n}
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          <View style={styles.head}>
            <View style={[styles.skTile, { backgroundColor: colors.surface3 }]} />
            <View style={styles.skLines}>
              <View style={[styles.skLine, { width: 120, backgroundColor: colors.surface3 }]} />
              <View
                style={[
                  styles.skLine,
                  styles.skShort,
                  { width: 160, backgroundColor: colors.surface3 },
                ]}
              />
            </View>
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  list: { paddingHorizontal: spacing.lg },
  intro: { ...typography.small, paddingBottom: spacing.md },
  separator: { height: spacing.md },
  // `.case`: kart, 12 / 4 / 12 / 12 iç boşluk; alt satırlar 52 içeride (`.ind`).
  card: {
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  texts: { flex: 1 },
  name: { ...typography.bodyStrong },
  small: { ...typography.small },
  chevron: { width: 32, alignItems: 'center' },
  indent: { marginTop: spacing.sm, marginLeft: 52, marginRight: spacing.sm },
  skWrap: { gap: spacing.md },
  skTile: { width: 40, height: 40, borderRadius: radius.md },
  skLines: { flex: 1, gap: spacing.sm },
  skLine: { height: 16, borderRadius: radius.sm, maxWidth: '100%' },
  skShort: { height: 12 },
});
