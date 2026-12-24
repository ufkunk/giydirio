// İskelet (M1) sekme ekranı: kök ekran üst barı (README 6.6: büyük başlık sola yaslı, 56) ve boş
// gövde. Ekranların kendisi M2-M6'da onaylı G3-G6 maketleriyle yapılır.
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/theme.ts';
import { sizes, spacing, typography } from '../theme/tokens.ts';

export function TabPlaceholder({ title }: { title: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <View style={styles.topBar}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
          {title}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  topBar: {
    minHeight: sizes.topBar,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  title: { ...typography.title },
});
