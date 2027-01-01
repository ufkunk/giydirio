// Giydiklerim / "Bunu giydim" / Beğendiğim kombinler ortak parçaları:
// - `Badge`: rozet (`.bdg`; `b-prim` hava + aktivite, `b-ok` "Bugün giydin"), 24 yükseklik, köşe 8.
// - `PartThumb`: parçanın kullanılan görünümü (kesik → açık nötr zemin, değilse orijinal `small`);
//   P-31'de 48 etiketsiz, G-09'da 64 + yuva adı (g3-gardirop-12).
// - `ShareStateBox`: 12.1 `share` hâli kutusu (P-31 kaydı ve K-04 ikinci dokunuş).
import { ITEM_CATEGORY_LABELS_TR, type OutfitItem } from '@kombin/contract';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { NetworkError } from '../api/errors.ts';
import { Button } from '../components/Button.tsx';
import { Icon, type IconName } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { ItemImage } from '../media/ItemImage.tsx';
import type { ShareState } from '../share/bridge.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { WEAR_TEXTS } from './texts.ts';

export function Badge({
  tone,
  icon,
  text,
  testID,
}: {
  tone: 'primary' | 'ok';
  icon: IconName;
  text: string;
  testID?: string;
}) {
  const { colors } = useTheme();
  const bg = tone === 'ok' ? colors.successSoft : colors.primarySoft;
  const fg = tone === 'ok' ? colors.successStrong : colors.primaryStrong;
  return (
    <View testID={testID} style={[styles.badge, { backgroundColor: bg }]}>
      <Icon name={icon} color={fg} size={14} />
      <Text style={[styles.badgeText, { color: fg }]}>{text}</Text>
    </View>
  );
}

export function WornTodayBadge({ testID }: { testID?: string }) {
  return <Badge tone="ok" icon="onay" text={WEAR_TEXTS.wornToday} testID={testID} />;
}

/** Kullanılan görünüm (sözleşme 2 tablosu; istemci `activeView`'u türetmez). */
function shownMedia(item: OutfitItem) {
  if (item.activeView === 'CUTOUT' && item.cutout) return { media: item.cutout, cutout: true };
  return item.photo ? { media: item.photo, cutout: false } : null;
}

export function PartThumb({
  item,
  size,
  showLabel = false,
  onPress,
  accessibilityLabel,
}: {
  item: OutfitItem;
  size: number;
  showLabel?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const { colors } = useTheme();
  const shown = shownMedia(item);
  const name = (ITEM_CATEGORY_LABELS_TR[item.slot] as string | undefined) ?? '';
  const image = (
    <View style={[styles.thumb, { width: size, height: size, backgroundColor: colors.surface2 }]}>
      {shown ? <ItemImage media={shown.media} size="small" cutout={shown.cutout} /> : null}
    </View>
  );
  const content = showLabel ? (
    <View style={[styles.labelled, { width: size }]}>
      {image}
      <Text style={[styles.thumbLabel, { color: colors.textMuted }]} numberOfLines={1}>
        {name}
      </Text>
    </View>
  ) : (
    image
  );
  if (!onPress) {
    return (
      <View accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel ?? name}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      testID={`thumb-${item.itemId}`}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? name}
      onPress={onPress}
      style={styles.pressable}
    >
      {content}
    </Pressable>
  );
}

/**
 * Paylaşım hâli (12.1; g5-paylasim-12, g4-oneri-7): `retry` → "Paylaşılamadı, tekrar dene" +
 * "Tekrar dene" (bağlantı yoksa "Bağlantı yok." kutusu); `closed` → "Bu kombin artık
 * paylaşılamaz.", düğme yok; `processing` → dönen gösterge + "Paylaşılıyor…" (yalnız P-31).
 */
export function ShareStateBox({
  state,
  showProcessing,
  onRetry,
  offline,
  context,
  testID,
}: {
  state: ShareState;
  showProcessing: boolean;
  onRetry: (() => void) | null;
  offline: boolean;
  /** Listede hangi kayıt olduğunu söyleyen ek (ekran okuyucu: "Tekrar dene, <bağlam>"). */
  context?: string;
  testID: string;
}) {
  const { colors } = useTheme();
  const retryLabel = context ? `${WEAR_TEXTS.retry}, ${context}` : undefined;
  if (state === 'none') return null;
  if (state === 'sending') {
    // Yeniden gönderim sürüyor (g5-paylasim-12): dönen göstergeli "Gönderiliyor" düğmesi.
    return (
      <View style={styles.sending} testID={`${testID}-sending`}>
        <Button
          label={WEAR_TEXTS.retry}
          variant="secondary"
          small
          icon="yenile"
          busy
          busyLabel={WEAR_TEXTS.sending}
          onPress={() => undefined}
        />
      </View>
    );
  }
  if (state === 'processing') {
    if (!showProcessing) return null;
    return (
      <View style={styles.processing} testID={`${testID}-processing`}>
        <ActivityIndicator size="small" color={colors.primary} />
        <Text style={[styles.processingText, { color: colors.textMuted }]}>
          {WEAR_TEXTS.sharing}
        </Text>
      </View>
    );
  }
  if (state === 'closed') {
    return (
      <MessageBox
        kind="err"
        icon="uyari"
        text={WEAR_TEXTS.shareClosed}
        testID={`${testID}-closed`}
      />
    );
  }
  return (
    <View style={styles.stack}>
      <MessageBox kind="err" icon="uyari" text={WEAR_TEXTS.shareFailed} testID={`${testID}-failed`}>
        {!offline && onRetry ? (
          <Button
            label={WEAR_TEXTS.retry}
            variant="secondary"
            small
            icon="yenile"
            onPress={onRetry}
            accessibilityLabel={retryLabel}
            testID={`${testID}-retry`}
          />
        ) : null}
      </MessageBox>
      {offline && onRetry ? (
        <MessageBox
          kind="err"
          icon="baglantiyok"
          text={WEAR_TEXTS.offline}
          testID={`${testID}-offline`}
        >
          <Button
            label={WEAR_TEXTS.retry}
            variant="secondary"
            small
            icon="yenile"
            onPress={onRetry}
            accessibilityLabel={retryLabel}
          />
        </MessageBox>
      ) : null}
    </View>
  );
}

/**
 * Sonsuz listenin alt bilgisi: sonraki sayfa yüklenirken gösterge; sonraki sayfa alınamadıysa kısa
 * hata + "Tekrar dene" (query/useNextPage.ts). Önceki sayfalar ekranda kalır.
 */
export function PageFooter({
  loading,
  error,
  onRetry,
  testID,
}: {
  loading: boolean;
  /** Sonraki sayfa hatası (`isFetchNextPageError` iken `query.error`), yoksa `null`. */
  error: unknown;
  onRetry: () => void;
  testID: string;
}) {
  if (loading) return <ActivityIndicator style={styles.more} />;
  if (error === null || error === undefined) return null;
  const offline = error instanceof NetworkError;
  return (
    <View style={styles.more}>
      <MessageBox
        kind="err"
        icon={offline ? 'baglantiyok' : 'uyari'}
        text={offline ? WEAR_TEXTS.offline : WEAR_TEXTS.pageError}
        testID={`${testID}-error`}
      >
        <Button
          label={WEAR_TEXTS.retry}
          variant="secondary"
          small
          icon="yenile"
          onPress={onRetry}
          testID={`${testID}-retry`}
        />
      </MessageBox>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 24,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
  },
  badgeText: { ...typography.caption, fontWeight: '600' },
  thumb: { borderRadius: radius.sm, overflow: 'hidden' },
  labelled: { alignItems: 'center', gap: spacing.xs },
  thumbLabel: { ...typography.caption, textAlign: 'center' },
  pressable: { minWidth: sizes.minTouch, minHeight: sizes.minTouch },
  processing: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  processingText: { ...typography.small },
  stack: { gap: spacing.sm },
  sending: { alignItems: 'flex-start' },
  more: { marginVertical: spacing.lg },
});
