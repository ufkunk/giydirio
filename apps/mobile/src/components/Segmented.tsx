// İki bölümlü seçici (`.seg`, g5-paylasim-8/11): 44 yükseklik, 1,5 `border-strong` çerçeve, köşe 12;
// seçili bölüm `primary-soft` zemin + `primary-strong` kalın yazı. Bölüm yanında isteğe bağlı sayı
// rozeti (halkasız; sayı ekran okuyucu adında söylenir).
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing } from '../theme/tokens.ts';
import { CountBadge } from './CountBadge.tsx';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  /** Sayı varken ekran okuyucu adı (ör. "İstekler, 2 bekleyen istek"). */
  accessibilityLabel?: string;
  testID?: string;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.seg, { borderColor: colors.borderStrong, backgroundColor: colors.surface }]}
      accessibilityRole="tablist"
    >
      {options.map((option, index) => {
        const on = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={option.accessibilityLabel ?? option.label}
            onPress={() => onChange(option.value)}
            style={[
              styles.item,
              index > 0 && [styles.divider, { borderLeftColor: colors.borderStrong }],
              on && { backgroundColor: colors.primarySoft },
            ]}
            testID={option.testID}
          >
            <Text
              style={[
                styles.text,
                on && styles.on,
                { color: on ? colors.primaryStrong : colors.text },
              ]}
            >
              {option.label}
            </Text>
            <CountBadge count={option.count ?? 0} ring={false} />
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  seg: {
    flexDirection: 'row',
    borderWidth: sizes.borderStrongWidth,
    borderRadius: radius.md,
    overflow: 'hidden',
    minHeight: sizes.minTouch,
  },
  item: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  divider: { borderLeftWidth: sizes.borderStrongWidth },
  text: { fontSize: 15, fontWeight: '500', textAlign: 'center' },
  on: { fontWeight: '700' },
});
