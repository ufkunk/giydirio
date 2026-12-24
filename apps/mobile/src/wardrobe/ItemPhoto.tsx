// Büyük parça görüntüsü (G-06, G-08; README 6.7 "Büyük görüntüde yazılı rozet"). Kullanılan görünüm
// (kesik görüntü açık nötr zeminde veya orijinal fotoğraf), işleniyor hâlinde gösterge + yazı,
// temizlenirken sol altta yazılı "Arka plan temizleniyor" rozeti, kirli parçada soluk görüntü +
// "Kirli" rozeti. Rozet ekran okuyucuya ayrıca okunmaz; durum görüntünün adına eklenir.
import type { WardrobeItem } from '@kombin/contract';
import { ITEM_CATEGORY_LABELS_TR, ITEM_COLOR_LABELS_TR } from '@kombin/contract';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Icon } from '../components/Icon.tsx';
import { ItemImage } from '../media/ItemImage.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, spacing, typography } from '../theme/tokens.ts';
import { displayedMedia, isCleaning } from './itemState.ts';
import { DETAIL_TEXTS as T } from './texts.ts';

/** G-08: görüntü alanı 300 yükseklik, kare görüntü ortada (maket g3-gardirop-11). */
export const PHOTO_AREA_HEIGHT = 300;

export function photoLabel(item: WardrobeItem): string {
  if (item.status === 'PROCESSING') return T.processing;
  const parts: string[] = [item.category ? ITEM_CATEGORY_LABELS_TR[item.category] : 'Parça'];
  if (item.colors.length > 0) {
    parts.push(item.colors.map((color) => ITEM_COLOR_LABELS_TR[color]).join(' ve '));
  }
  const shown = displayedMedia(item);
  if (shown && !shown.cutout) parts.push('orijinal fotoğraf');
  if (isCleaning(item)) parts.push('arka plan temizleniyor');
  if (item.isDirty) parts.push(T.dirtyLabel);
  return parts.join(', ');
}

export function ItemPhoto({
  item,
  showDirty = false,
  height = PHOTO_AREA_HEIGHT,
}: {
  item: WardrobeItem;
  showDirty?: boolean;
  height?: number;
}) {
  const { colors } = useTheme();
  const shown = displayedMedia(item);
  const dimmed = showDirty && item.isDirty;
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={photoLabel(item)}
      testID="item-photo"
      style={[styles.area, { height, backgroundColor: colors.surface2 }]}
    >
      <View style={[styles.square, { width: height, height }]}>
        {item.status === 'PROCESSING' ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.textMuted} />
            <Text style={[styles.caption, { color: colors.textMuted }]}>{T.processing}</Text>
          </View>
        ) : shown ? (
          <ItemImage media={shown.media} size="large" cutout={shown.cutout} dimmed={dimmed} />
        ) : null}
      </View>
      {isCleaning(item) ? (
        <View
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={[styles.badge, styles.bottomLeft, { backgroundColor: colors.primarySoft }]}
        >
          <Icon name="degnek" color={colors.primaryStrong} size={14} />
          <Text style={[styles.badgeText, { color: colors.primaryStrong }]}>{T.cleaning}</Text>
        </View>
      ) : null}
      {dimmed ? (
        <View
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={[styles.badge, styles.topLeft, { backgroundColor: colors.dirtySoft }]}
        >
          <Icon name="kirli" color={colors.dirtyStrong} size={14} />
          <Text style={[styles.badgeText, { color: colors.dirtyStrong }]}>{T.dirtyLabel}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  area: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  square: { maxWidth: '100%' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.xs },
  caption: { ...typography.caption, fontWeight: '600' },
  badge: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 24,
    borderRadius: radius.sm,
    paddingHorizontal: 6,
  },
  bottomLeft: { left: spacing.sm, bottom: spacing.sm },
  topLeft: { left: spacing.sm, top: spacing.sm },
  badgeText: { ...typography.caption, fontWeight: '600' },
});
