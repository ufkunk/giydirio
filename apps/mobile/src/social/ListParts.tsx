// Arkadaşlar / arama / bildirim listelerinin ortak parçaları:
// - `cardEdge`: sonsuz listede satırları tek kart gibi çizer (`.card`: `surface`, 1 `border`, köşe 16).
// - `ListError`: liste alınamadı kutusu (bağlantı yok / 429 API metni + `Retry-After` dolana kadar
//   pasif "Tekrar dene" / genel hata), README 6.13.
// - `PersonSkeleton`: iskelet satırlar (yükleniyor, 300 ms kuralı).
// - `useInvalidCursorReset`: sonraki sayfa `400 INVALID_CURSOR` alınca liste sessizce baştan.
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import { ApiError, NetworkError, isApiError } from '../api/errors.ts';
import { messageFor, retryAfterOf } from '../auth/submitErrors.ts';
import { useRemainingSeconds } from '../auth/useRemaining.ts';
import { Button } from '../components/Button.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import type { ColorPalette } from '../theme/tokens.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, spacing } from '../theme/tokens.ts';
import type { ActionProblem } from './hooks.ts';
import { FRIENDS_TEXTS as T } from './texts.ts';

export function cardEdge(colors: ColorPalette, index: number, length: number): ViewStyle {
  const first = index === 0;
  const last = index === length - 1;
  return {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderTopWidth: first ? 1 : 0,
    borderBottomWidth: last ? 1 : 0,
    borderTopLeftRadius: first ? radius.lg : 0,
    borderTopRightRadius: first ? radius.lg : 0,
    borderBottomLeftRadius: last ? radius.lg : 0,
    borderBottomRightRadius: last ? radius.lg : 0,
    overflow: 'hidden',
  };
}

/** `429` hatasının bitiş anı (`Retry-After`; yoksa 60 sn). */
export function rateLimitUntil(error: unknown, updatedAt: number): number | null {
  if (!(error instanceof ApiError) || error.status !== 429) return null;
  return updatedAt + retryAfterOf(error) * 1000;
}

export function ListError({
  error,
  errorUpdatedAt,
  offline,
  onRetry,
  testID,
}: {
  error: unknown;
  errorUpdatedAt: number;
  offline: boolean;
  onRetry: () => void;
  testID: string;
}) {
  const lockSeconds = useRemainingSeconds(rateLimitUntil(error, errorUpdatedAt));
  const isOffline = offline || error instanceof NetworkError;
  const rate = !isOffline && error instanceof ApiError && error.status === 429;
  const text = isOffline
    ? T.offline
    : error instanceof ApiError && (rate || error.status < 500)
      ? messageFor(error)
      : T.error;
  return (
    <MessageBox
      kind="err"
      icon={isOffline ? 'baglantiyok' : rate ? 'saat' : 'uyari'}
      text={text}
      testID={testID}
    >
      <Button
        label={T.retry}
        variant="secondary"
        small
        icon="yenile"
        disabled={lockSeconds > 0}
        onPress={onRetry}
        testID={`${testID}-retry`}
      />
    </MessageBox>
  );
}

/** Yazma eylemi hatası: bağlantı yoksa "Bağlantı yok." + "Tekrar dene", değilse API metni. */
export function ProblemBox({
  problem,
  onRetry,
  testID,
}: {
  problem: ActionProblem;
  onRetry: (() => void) | null;
  testID: string;
}) {
  if (problem.kind === 'offline') {
    return (
      <MessageBox kind="err" icon="baglantiyok" text={T.offline} testID={testID}>
        {onRetry ? (
          <Button
            label={T.retry}
            variant="secondary"
            small
            icon="yenile"
            onPress={onRetry}
            testID={`${testID}-retry`}
          />
        ) : null}
      </MessageBox>
    );
  }
  return <MessageBox kind="err" icon="uyari" text={problem.text} testID={testID} />;
}

export function PersonSkeleton({
  rows = 2,
  thumb = false,
  testID,
  label,
}: {
  rows?: number;
  /** Bildirim satırı iskeleti (sağda 44'lük küçük resim). */
  thumb?: boolean;
  testID: string;
  label: string;
}) {
  const { colors } = useTheme();
  return (
    <View testID={testID} accessibilityLabel={label} accessible>
      {Array.from({ length: rows }, (_, n) => (
        <View
          key={n}
          style={[styles.row, !thumb && cardEdge(colors, n, rows), thumb && styles.tall]}
        >
          <View style={[styles.circle, { backgroundColor: colors.surface3 }]} />
          <View style={styles.lines}>
            <View
              style={[styles.line, { width: thumb ? 220 : 130, backgroundColor: colors.surface3 }]}
            />
            <View
              style={[styles.line, styles.short, { width: 80, backgroundColor: colors.surface3 }]}
            />
          </View>
          {thumb ? <View style={[styles.thumb, { backgroundColor: colors.surface3 }]} /> : null}
        </View>
      ))}
    </View>
  );
}

export function useInvalidCursorReset(nextPageError: unknown, queryKey: QueryKey): void {
  const client = useQueryClient();
  const invalid = isApiError(nextPageError, 'INVALID_CURSOR');
  useEffect(() => {
    if (invalid) void client.resetQueries({ queryKey });
    // Anahtar her çizimde yeni dizi olabilir; yalnız hata değişince çalışır.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invalid, client]);
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 64,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
  },
  tall: { minHeight: 72 },
  circle: { width: 40, height: 40, borderRadius: 20 },
  lines: { flex: 1, gap: spacing.sm },
  line: { height: 16, borderRadius: radius.sm, maxWidth: '100%' },
  short: { height: 12 },
  thumb: { width: 44, height: 44, borderRadius: radius.sm },
});
