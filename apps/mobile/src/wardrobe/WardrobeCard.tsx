// Parça kartı (README 6.7, g3-gardirop-1/-360). Kare, köşe 12. Hâller: temiz; kirli (%45 opaklık +
// "Kirli" rozeti); etiket bekliyor (rozet, sarar, kesilmez); işleniyor (gri zemin + dönen gösterge +
// yazı); yüklenemedi (`danger-soft` + kesikli `danger` kenar + "Yüklenemedi."; fotoğraf telefondaysa
// iki 44 px simge düğmesi Tekrar dene / Kaldır, yoksa yalnız "Kaldır"); seçili (3 px `primary`
// çerçeve + onay dairesi). Temizlenirken sol üstte yazısız 28 px değnek göstergesi (erişilebilirlik
// adı "Arka plan temizleniyor"). Kartın kendisi ayrıntıyı açar; uzun basış seçim modunu.
import type { WardrobeItem } from '@kombin/contract';
import { ITEM_CATEGORY_LABELS_TR, ITEM_COLOR_LABELS_TR } from '@kombin/contract';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon } from '../components/Icon.tsx';
import { ItemImage } from '../media/ItemImage.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { displayedMedia, isCleaning } from './itemState.ts';
import { WARDROBE_TEXTS as T } from './texts.ts';

const CLEANING_MARK = 28;

export type FailedMode = 'retry' | 'retryDisabled' | 'noFile';

export interface WardrobeCardProps {
  item: WardrobeItem;
  size: number;
  selecting: boolean;
  selected: boolean;
  /** Yüklenemeyen kartın düğmeleri (kuyrukta yerel kopya var mı). */
  failedMode: FailedMode;
  onPress: () => void;
  onLongPress: () => void;
  onRetry: () => void;
  onRemove: () => void;
}

/** Ekran okuyucu adı: "Üst, Kırmızı, Kirli" gibi. */
export function cardLabel(item: WardrobeItem): string {
  if (item.status === 'PROCESSING') return T.processing;
  if (item.status === 'FAILED') return T.failed;
  const parts: string[] = [];
  parts.push(item.category ? ITEM_CATEGORY_LABELS_TR[item.category] : 'Parça');
  if (item.colors.length > 0)
    parts.push(item.colors.map((c) => ITEM_COLOR_LABELS_TR[c]).join(' ve '));
  if (item.isDirty) parts.push(T.dirtyBadge);
  if (!item.isTagged) parts.push(T.untaggedBadge);
  if (isCleaning(item)) parts.push(T.cleaning);
  return parts.join(', ');
}

export function WardrobeCard({
  item,
  size,
  selecting,
  selected,
  failedMode,
  onPress,
  onLongPress,
  onRetry,
  onRemove,
}: WardrobeCardProps) {
  const { colors } = useTheme();
  const failed = item.status === 'FAILED';
  const shown = displayedMedia(item);
  const disabled = selecting && failed;

  return (
    <Pressable
      testID={`card-${item.id}`}
      accessibilityRole="button"
      accessibilityLabel={cardLabel(item)}
      accessibilityState={{ selected: selecting ? selected : undefined, disabled }}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      style={[
        styles.card,
        { width: size, height: size, backgroundColor: colors.surface2 },
        failed && {
          backgroundColor: colors.dangerSoft,
          borderColor: colors.danger,
          borderStyle: 'dashed',
          borderWidth: sizes.borderStrongWidth,
        },
        selected && { borderColor: colors.primary, borderWidth: 3, borderStyle: 'solid' },
      ]}
    >
      {item.status === 'PROCESSING' ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.textMuted} />
          <Text style={[styles.caption, { color: colors.textMuted }]}>{T.processing}</Text>
        </View>
      ) : null}

      {failed ? (
        <View style={styles.center}>
          <Icon name="uyari" color={colors.dangerStrong} size={sizes.iconSmall} />
          <Text style={[styles.caption, { color: colors.dangerStrong }]}>
            {failedMode === 'noFile' ? `${T.failed} ${T.remove}` : T.failed}
          </Text>
          {!selecting ? (
            <View style={styles.failedActions}>
              {failedMode !== 'noFile' ? (
                <IconButton
                  label={T.retry}
                  icon="yenile"
                  disabled={failedMode === 'retryDisabled'}
                  onPress={onRetry}
                  testID={`card-retry-${item.id}`}
                />
              ) : null}
              <IconButton
                label={T.remove}
                icon="sil"
                onPress={onRemove}
                testID={`card-remove-${item.id}`}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {shown ? (
        <ItemImage
          media={shown.media}
          size="small"
          cutout={shown.cutout}
          dimmed={item.isDirty}
          style={styles.image}
        />
      ) : null}

      {isCleaning(item) ? (
        <View
          accessible
          accessibilityLabel={T.cleaning}
          style={[styles.cleaning, { backgroundColor: colors.primarySoft }]}
        >
          <Icon name="degnek" color={colors.primaryStrong} size={sizes.iconInline} />
        </View>
      ) : null}

      {item.status === 'READY' && (item.isDirty || !item.isTagged) ? (
        <View style={styles.badges}>
          {item.isDirty ? (
            <Badge
              icon="kirli"
              label={T.dirtyBadge}
              bg={colors.dirtySoft}
              fg={colors.dirtyStrong}
            />
          ) : null}
          {!item.isTagged ? (
            <Badge
              icon="etiket"
              label={T.untaggedBadge}
              bg={colors.accentSoft}
              fg={colors.accentStrong}
            />
          ) : null}
        </View>
      ) : null}

      {selecting && selected ? (
        <View style={[styles.check, { backgroundColor: colors.primary }]}>
          <Icon name="onay" color={colors.onPrimary} size={sizes.iconInline} />
        </View>
      ) : null}
    </Pressable>
  );
}

function Badge({
  icon,
  label,
  bg,
  fg,
}: {
  icon: 'kirli' | 'etiket';
  label: string;
  bg: string;
  fg: string;
}) {
  return (
    <View style={[styles.badge, { backgroundColor: bg }]}>
      <Icon name={icon} color={fg} size={14} />
      <Text style={[styles.badgeText, { color: fg }]}>{label}</Text>
    </View>
  );
}

function IconButton({
  label,
  icon,
  onPress,
  disabled = false,
  testID,
}: {
  label: string;
  icon: 'yenile' | 'sil';
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.iconButton,
        {
          backgroundColor: pressed ? colors.surface2 : colors.surface,
          borderColor: colors.danger,
          opacity: disabled ? 0.45 : 1,
        },
      ]}
    >
      <Icon name={icon} color={colors.dangerStrong} size={sizes.iconSmall} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.md, overflow: 'hidden' },
  image: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.xs },
  caption: { ...typography.caption, fontWeight: '600', textAlign: 'center' },
  failedActions: { flexDirection: 'row', gap: spacing.sm },
  iconButton: {
    width: sizes.iconButton,
    height: sizes.iconButton,
    borderRadius: radius.full,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cleaning: {
    position: 'absolute',
    top: spacing.sm,
    left: spacing.sm,
    width: CLEANING_MARK,
    height: CLEANING_MARK,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badges: { position: 'absolute', left: spacing.xs, right: spacing.xs, bottom: spacing.xs, gap: 2 },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    flexShrink: 1,
    gap: 4,
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  badgeText: { ...typography.caption, fontWeight: '600', flexShrink: 1 },
  check: {
    position: 'absolute',
    top: spacing.sm,
    right: spacing.sm,
    width: 22,
    height: 22,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
