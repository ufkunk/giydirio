// Çip (README 6.3): hap, 44 dokunma alanı. Seçili: `primary-soft` zemin + `primary` kenar + onay
// simgesi + kalın yazı (yalnız renkle verilmez). Renk çipinde 1,5 px `border-strong` çerçeveli
// daire her zaman adıyla gösterilir (README 2.3); "Önerilen" rozeti çipin içinde.
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ItemColor } from '@kombin/contract';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { Icon, type IconName } from './Icon.tsx';

/** README 2.3 renk örnekleri (API `ItemColor` ile birebir). */
export const ITEM_COLOR_SWATCHES: Readonly<Record<ItemColor, string>> = {
  BLACK: '#1E1E1E',
  WHITE: '#FFFFFF',
  GRAY: '#9A9A9A',
  NAVY: '#1F2F5C',
  BLUE: '#2F6FD0',
  RED: '#C8302E',
  GREEN: '#2F8A4C',
  YELLOW: '#F2C230',
  BROWN: '#7A4E2D',
  BEIGE: '#D9C3A0',
  PINK: '#EE9BB8',
  PURPLE: '#7A4BAE',
  ORANGE: '#EB7B2A',
  PATTERNED: '#EB7B2A',
};

const SWATCH = 18;
const COMPACT_HEIGHT = 36;

export interface ChipProps {
  label: string;
  selected: boolean;
  onPress: () => void;
  icon?: IconName;
  color?: ItemColor;
  /** "Önerilen" rozeti (renk önerisi). */
  badge?: string;
  /** Süzgeç çubuğunda 36 görünür yükseklik (dokunma alanı yine 44). */
  compact?: boolean;
  disabled?: boolean;
  testID?: string;
}

export function Chip({
  label,
  selected,
  onPress,
  icon,
  color,
  badge,
  compact = false,
  disabled = false,
  testID,
}: ChipProps) {
  const { colors } = useTheme();
  const fg = selected ? colors.primaryStrong : colors.text;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      accessibilityLabel={badge ? `${label}, ${badge}` : label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={compact ? { top: 4, bottom: 4 } : undefined}
      style={({ pressed }) => [
        styles.chip,
        compact && styles.compact,
        {
          backgroundColor: selected
            ? colors.primarySoft
            : pressed
              ? colors.surface2
              : colors.surface,
          borderColor: selected ? colors.primary : colors.borderStrong,
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      {selected ? <Icon name="onay" color={fg} size={sizes.iconInline} /> : null}
      {!selected && icon ? <Icon name={icon} color={fg} size={sizes.iconInline} /> : null}
      {color ? (
        <View
          style={[
            styles.swatch,
            { backgroundColor: ITEM_COLOR_SWATCHES[color], borderColor: colors.borderStrong },
          ]}
        >
          {color === 'PATTERNED' ? <PatternStripes /> : null}
        </View>
      ) : null}
      <Text style={[styles.label, { color: fg }, selected && styles.selectedLabel]}>{label}</Text>
      {badge ? (
        <View style={[styles.badge, { backgroundColor: colors.accentSoft }]}>
          <Text style={[styles.badgeText, { color: colors.accentStrong }]}>{badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** "Desenli": çok renkli çapraz şerit (README 2.3). */
function PatternStripes() {
  return (
    <View style={styles.stripes}>
      {['#2F6FD0', '#F2C230', '#C8302E', '#2F8A4C'].map((stripe) => (
        <View key={stripe} style={[styles.stripe, { backgroundColor: stripe }]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: sizes.minTouch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs + 2,
    paddingHorizontal: spacing.md,
    borderRadius: radius.full,
    borderWidth: sizes.borderStrongWidth,
  },
  compact: { minHeight: COMPACT_HEIGHT },
  label: { ...typography.small },
  selectedLabel: { fontWeight: '700' },
  swatch: {
    width: SWATCH,
    height: SWATCH,
    borderRadius: radius.full,
    borderWidth: sizes.borderStrongWidth,
    overflow: 'hidden',
  },
  stripes: { flex: 1, flexDirection: 'row', transform: [{ rotate: '45deg' }, { scale: 1.6 }] },
  stripe: { flex: 1 },
  badge: { borderRadius: radius.sm, paddingHorizontal: spacing.xs + 2 },
  badgeText: { ...typography.caption, fontWeight: '600' },
});
