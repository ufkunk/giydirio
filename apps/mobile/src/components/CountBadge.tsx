// Sayı rozeti (`.cnt-b`, README 6.6; tasarim-sistemi "Sayı rozeti"): en az 20 × 20, köşe 10,
// `danger` zemin + `on-danger` 12/20 kalın yazı, çevresinde 2 px `surface` halka. 100 ve üstü "99+".
// 0'da çizilmez. Süs öğesidir: sayı, bağlı olduğu düğmenin / sekmenin ekran okuyucu adında söylenir.
import { StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { badgeLabel } from '../social/texts.ts';
import { useTheme } from '../theme/theme.ts';

const SIZE = 20;
const RING = 2;

export function CountBadge({
  count,
  style,
  ring = true,
  testID,
}: {
  count: number;
  /** Yalnız yerleşim (konum). */
  style?: ViewStyle;
  /** Bölüm seçicide halkasız (`.seg .cnt-b`). */
  ring?: boolean;
  testID?: string;
}) {
  const { colors } = useTheme();
  if (count <= 0) return null;
  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.badge,
        { backgroundColor: colors.danger },
        // Halka CSS'teki gibi rozetin dışında kalsın: kenar kalınlığı kadar büyür ve kayar.
        ring && {
          borderWidth: RING,
          borderColor: colors.surface,
          minWidth: SIZE + RING * 2,
          height: SIZE + RING * 2,
          borderRadius: SIZE / 2 + RING,
          margin: -RING,
        },
        style,
      ]}
    >
      <Text style={[styles.text, { color: colors.onDanger }]}>{badgeLabel(count)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    minWidth: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: { fontSize: 12, lineHeight: 16, fontWeight: '700', textAlign: 'center' },
});
