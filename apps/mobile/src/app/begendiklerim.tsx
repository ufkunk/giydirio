// G-09 Beğendiğim kombinler [Z] (g3-gardirop-12; KOMBIN-GERIBILDIRIM-01; sözleşme 11.3, 11.4).
// Gardırop ⋯ menüsünden açılır. En yeniden eskiye (`likedAt`), sonsuz kaydırma. Kart: "Beğendin ·
// 9 Aralık" + çöp kutusu ("Listeden sil"), parça küçük resimleri (64, yuva adı altta; dokununca
// K-06). Silme onaylıdır ("Listeden silinsin mi?"; tehlikeli değil, birincil "Sil") → 11.3 DELETE;
// başarıda kart listeden çıkar. Bağlantı yoksa pencere kapanmaz: "Bağlantı yok." + "Tekrar dene".
// Boş, yükleniyor, hata ve bağlantısızken son kaydedilen hâl ayrı.
import { ERROR_CODES, ITEM_CATEGORY_LABELS_TR, type LikedOutfit } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState, type ReactElement } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, NetworkError } from '../api/errors.ts';
import { Button } from '../components/Button.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { IconButton, TopBar } from '../components/TopBar.tsx';
import { useIsOnline } from '../network/online.ts';
import { deleteFeedback } from '../outfit/api.ts';
import { StateBlock } from '../outfit/StateBlock.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, spacing, typography } from '../theme/tokens.ts';
import { WEAR_KEYS, type Page } from '../wear/api.ts';
import { PageFooter, PartThumb } from '../wear/components.tsx';
import { useLikedOutfits, withoutRow } from '../wear/hooks.ts';
import { LIKED_TEXTS as T, shortDate } from '../wear/texts.ts';

const THUMB = 64;

export default function LikedOutfitsScreen() {
  const router = useRouter();
  const client = useQueryClient();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const online = useIsOnline();
  const query = useLikedOutfits();
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const rows = useMemo(() => {
    const seen = new Set<string>();
    const all: LikedOutfit[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const row of page.items) {
        if (seen.has(row.outfitKey)) continue;
        seen.add(row.outfitKey);
        all.push(row);
      }
    }
    return all;
  }, [query.data]);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/gardirop');
  }, [router]);

  const confirmRemove = useCallback(async () => {
    if (pending === null || busy) return;
    const key = pending;
    const removeFromCache = async () => {
      // Süren yenileme (aşağı çekme, sonraki sayfa) silinen kartı eski yanıtla geri getirmesin.
      await client.cancelQueries({ queryKey: WEAR_KEYS.liked });
      client.setQueryData<{ pages: Page<LikedOutfit>[]; pageParams: unknown[] }>(
        WEAR_KEYS.liked,
        (data) => withoutRow(data, (row) => row.outfitKey !== key),
      );
      setPending(null);
    };
    setBusy(true);
    setRemoveError(null);
    try {
      await client.cancelQueries({ queryKey: WEAR_KEYS.liked });
      await deleteFeedback(key);
      await removeFromCache();
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        // Kayıt zaten yok (11.3 `204`; biçimsiz anahtar `404`): listeden çıkar.
        await removeFromCache();
      } else if (error instanceof ApiError) {
        setRemoveError(error.message);
      } else if (error instanceof NetworkError) {
        setRemoveError(T.offline);
      } else {
        setRemoveError(ERROR_CODES.INTERNAL_ERROR.message);
      }
    } finally {
      setBusy(false);
    }
  }, [pending, busy, client]);

  let empty: ReactElement | undefined;
  if (rows.length === 0) {
    if (query.isSuccess) {
      empty = (
        <StateBlock icon="begen" title={T.emptyTitle} body={T.emptyBody} testID="liked-empty" />
      );
    } else if (query.isError || (!online && query.isPending)) {
      const offline = !online || query.error instanceof NetworkError;
      empty = (
        <MessageBox
          kind="err"
          icon={offline ? 'baglantiyok' : 'uyari'}
          text={offline ? T.offline : T.error}
          testID="liked-error"
        >
          <Button
            label={T.retry}
            variant="secondary"
            small
            icon="yenile"
            onPress={() => void query.refetch()}
            testID="liked-retry"
          />
        </MessageBox>
      );
    } else {
      empty = (
        <View style={styles.loading} testID="liked-loading" accessibilityLabel={T.loading}>
          <ActivityIndicator color={colors.textMuted} />
        </View>
      );
    }
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar title={T.title} onBack={leave} />
      <FlatList
        testID="liked-list"
        data={rows}
        keyExtractor={(row) => row.outfitKey}
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + spacing.lg }]}
        ListEmptyComponent={empty}
        ListFooterComponent={
          <PageFooter
            loading={query.isFetchingNextPage}
            error={query.isFetchNextPageError ? query.error : null}
            onRetry={() => void query.fetchNextPage()}
            testID="liked-next"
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
        renderItem={({ item: row }) => (
          <View
            testID={`liked-${row.outfitKey}`}
            style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
          >
            <View style={styles.cardHead}>
              <Text style={[styles.date, { color: colors.textMuted }]}>
                {T.likedOn(shortDate(row.likedAt))}
              </Text>
              <IconButton
                icon="sil"
                label={T.removeLabel(shortDate(row.likedAt))}
                onPress={() => {
                  setRemoveError(null);
                  setPending(row.outfitKey);
                }}
                testID={`liked-remove-${row.outfitKey}`}
              />
            </View>
            <View style={styles.thumbs}>
              {row.items.map((item) => (
                <PartThumb
                  key={item.itemId}
                  item={item}
                  size={THUMB}
                  showLabel
                  accessibilityLabel={`${
                    (ITEM_CATEGORY_LABELS_TR[item.slot] as string | undefined) ?? ''
                  }. ${T.openPhoto}`}
                  onPress={() => router.push(`/kombin-parca/${item.itemId}`)}
                />
              ))}
            </View>
          </View>
        )}
      />
      <ConfirmDialog
        visible={pending !== null}
        title={T.removeTitle}
        body={T.removeBody}
        confirmLabel={T.removeConfirm}
        cancelLabel={T.cancel}
        busy={busy}
        error={removeError}
        onConfirm={() => void confirmRemove()}
        onCancel={() => {
          setPending(null);
          setRemoveError(null);
        }}
        testID="liked-remove-dialog"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  list: { paddingHorizontal: spacing.lg, paddingTop: spacing.xs, gap: spacing.md },
  card: {
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingTop: spacing.xs,
    paddingRight: spacing.xs,
    paddingBottom: spacing.md,
    paddingLeft: spacing.lg,
  },
  cardHead: { flexDirection: 'row', alignItems: 'center' },
  date: { ...typography.small, flex: 1 },
  thumbs: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  loading: { paddingVertical: spacing.giant, alignItems: 'center' },
});
