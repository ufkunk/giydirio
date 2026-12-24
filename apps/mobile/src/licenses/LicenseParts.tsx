// Y-09 / Y-10 ortak parçaları (g6.mjs `lisSatir`, `iskeletSatir`, `tekrarKutu`):
// - Satır: README 6.11 ayar satırının iki satırlı hâli; ad (gövde) + "Sürüm … · lisans" (küçük,
//   soluk) + ok; en az 56. Uzun paket adı kırılır, kesilmez. Ekran okuyucu tek öğe, düğme: "ad,
//   sürüm …, lisans".
// - İskelet: 3 satır (300 ms'den uzun okumada); okunamadı: hata kutusu + "Tekrar dene".
// - "Bağlantı yok." şeridi kök yerleşimdedir (bu ekranlarda ikinci cümlesiz; içerik paketten).
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import type { LicenseComponent } from './catalog.ts';
import { LICENSE_TEXTS as T } from './texts.ts';

export function LicenseRow({
  component,
  divider,
  onPress,
}: {
  /** Google bileşeninde `license` şartların adıdır (karar 55; satır aynı biçim). */
  component: Pick<LicenseComponent, 'key' | 'name' | 'version' | 'license'>;
  divider: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={`license-${component.key}`}
      accessibilityRole="button"
      accessibilityLabel={T.rowLabel(component.name, component.version, component.license)}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        divider && { borderTopWidth: 1, borderTopColor: colors.border },
        pressed && { backgroundColor: colors.surface2 },
      ]}
    >
      <View style={styles.texts}>
        <Text style={[styles.name, { color: colors.text }]}>{component.name}</Text>
        <Text style={[styles.small, { color: colors.textMuted }]}>
          {T.versionLine(component.version, component.license)}
        </Text>
      </View>
      <View style={styles.chevron}>
        <Icon name="ileri" color={colors.textMuted} size={sizes.iconSmall} />
      </View>
    </Pressable>
  );
}

export function LicenseSkeleton({ rows = 3 }: { rows?: number }) {
  const { colors } = useTheme();
  return (
    <View
      testID="licenses-loading"
      accessible
      accessibilityLabel={T.loading}
      style={[styles.group, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      {Array.from({ length: rows }, (_, n) => (
        <View
          key={n}
          style={[styles.skRow, n > 0 && { borderTopWidth: 1, borderTopColor: colors.border }]}
        >
          <View style={[styles.skIcon, { backgroundColor: colors.surface3 }]} />
          <View style={[styles.skLine, { backgroundColor: colors.surface3 }]} />
        </View>
      ))}
    </View>
  );
}

export function LicenseError({ onRetry }: { onRetry: () => void }) {
  return (
    <View style={styles.pad}>
      <MessageBox kind="err" icon="uyari" text={T.error} testID="licenses-error">
        <Button
          label={T.retry}
          variant="secondary"
          small
          icon="yenile"
          onPress={onRetry}
          testID="licenses-retry"
        />
      </MessageBox>
    </View>
  );
}

export const licenseStyles = StyleSheet.create({
  group: {
    marginHorizontal: spacing.lg,
    borderWidth: 1,
    borderRadius: radius.lg,
    overflow: 'hidden',
  },
});

const styles = StyleSheet.create({
  group: licenseStyles.group,
  pad: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRow,
    paddingVertical: 6,
    paddingLeft: spacing.lg,
    paddingRight: spacing.xs,
  },
  texts: { flex: 1, minWidth: 0 },
  name: { ...typography.body },
  small: { ...typography.small },
  chevron: { width: 32, alignItems: 'center' },
  skRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRow,
    paddingHorizontal: spacing.lg,
  },
  skIcon: { width: 24, height: 24, borderRadius: 6 },
  skLine: { flex: 1, maxWidth: 180, height: 16, borderRadius: radius.sm },
});
