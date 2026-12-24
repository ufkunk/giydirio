// P-03 Beğenenler (g5-paylasim-4; sözleşme 13.4): alt sayfa, başlık "N beğeni" + × kapat; satır
// baş harf + görünen ad + @kul. Liste okuma anında süzülür: boş sayfa gelip `nextCursor` dolu
// olabilir, liste sonu yalnız `nextCursor: null` (1.8). Beğenenler arkadaşlar olduğundan liste
// kısadır; sayfalar sırayla kendiliğinden istenir (en çok 25 sayfa, wear/hooks `MAX_LIST_PAGES`).
import { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { IconButton } from '../components/TopBar.tsx';
import { IconCircle } from '../outfit/StateBlock.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { PageFooter } from '../wear/components.tsx';
import { useLikers } from './hooks.ts';
import { Initial } from './ShareCard.tsx';
import { LIKES_TEXTS as T } from './texts.ts';

export function LikesSheet({
  shareId,
  count,
  onClose,
  onOpenUser,
}: {
  /** Açık sayfanın paylaşımı; `null` iken kapalı. */
  shareId: string | null;
  count: number;
  onClose: () => void;
  /** Satıra dokununca kişi profili (P-22; M5b). Sayfa önce kapanır. */
  onOpenUser?: (userId: string) => void;
}) {
  const { colors } = useTheme();
  const query = useLikers(shareId ?? 'none', shareId !== null);
  const likers = (query.data?.pages ?? []).flatMap((page) => page.items);
  const seen = new Set<string>();
  const rows = likers.filter((liker) => {
    if (seen.has(liker.user.id)) return false;
    seen.add(liker.user.id);
    return true;
  });

  useEffect(() => {
    if (
      shareId !== null &&
      query.hasNextPage &&
      !query.isFetchingNextPage &&
      !query.isFetchNextPageError
    ) {
      void query.fetchNextPage();
    }
  }, [shareId, query]);

  let body;
  if (rows.length > 0) {
    body = (
      <View>
        {rows.map((liker, index) => (
          <Pressable
            key={liker.user.id}
            testID={`liker-${liker.user.id}`}
            accessibilityRole={onOpenUser ? 'button' : undefined}
            disabled={!onOpenUser}
            onPress={() => onOpenUser?.(liker.user.id)}
            style={({ pressed }) => [
              styles.row,
              index > 0 && { borderTopWidth: 1, borderTopColor: colors.border },
              pressed && { backgroundColor: colors.surface2 },
            ]}
          >
            <Initial name={liker.user.displayName} />
            <View style={styles.grow}>
              <Text style={[styles.name, { color: colors.text }]}>{liker.user.displayName}</Text>
              <Text style={[styles.small, { color: colors.textMuted }]}>
                @{liker.user.username}
              </Text>
            </View>
          </Pressable>
        ))}
        <PageFooter
          loading={query.isFetchingNextPage}
          error={query.isFetchNextPageError ? query.error : null}
          onRetry={() => void query.fetchNextPage()}
          testID="likes-next"
        />
      </View>
    );
  } else if (query.isSuccess && !query.hasNextPage) {
    body = (
      <View style={styles.empty} testID="likes-empty">
        <IconCircle icon="kalp" size={64} />
        <Text style={[styles.h3, { color: colors.text }]}>{T.empty}</Text>
      </View>
    );
  } else if (query.isError) {
    body = (
      <PageFooter
        loading={false}
        error={query.error}
        onRetry={() => void query.refetch()}
        testID="likes"
      />
    );
  } else {
    body = (
      <View testID="likes-loading" accessibilityLabel={T.loading}>
        {[0, 1, 2].map((n) => (
          <View key={n} style={styles.row}>
            <View style={[styles.skCircle, { backgroundColor: colors.surface3 }]} />
            <View style={styles.skLines}>
              <View style={[styles.skLine, { width: 120, backgroundColor: colors.surface3 }]} />
              <View
                style={[styles.skLine, { width: 80, height: 10, backgroundColor: colors.surface3 }]}
              />
            </View>
          </View>
        ))}
      </View>
    );
  }

  return (
    <BottomSheet
      visible={shareId !== null}
      onClose={onClose}
      title={T.title(count)}
      headerAction={
        <IconButton icon="kapat" label={T.close} onPress={onClose} testID="likes-close" />
      }
      testID="likes-sheet"
    >
      {body}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRowTwoLine,
    paddingVertical: spacing.sm,
  },
  grow: { flex: 1 },
  name: { ...typography.bodyStrong },
  small: { ...typography.small },
  h3: { ...typography.h3, textAlign: 'center' },
  empty: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xxl },
  skCircle: { width: 40, height: 40, borderRadius: 20 },
  skLines: { gap: spacing.sm, flex: 1 },
  skLine: { height: 14, borderRadius: radius.sm },
});
