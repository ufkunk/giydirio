// Boş / durum bloğu (README 6.13): 88'lik daire içinde simge + başlık + kısa açıklama + eylemler.
// G4'te: gardırop boş, parçaların hazırlanıyor, K-04 yetersizlik mesajları (g4-oneri-4, -8).
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Icon, type IconName } from '../components/Icon.tsx';
import { useTheme } from '../theme/theme.ts';
import { spacing, typography } from '../theme/tokens.ts';

/** `success`: M-01 sonuç ekranı (g6-ayarlar-6 `daire('onay', 'success')`). */
export type CircleTone = 'primary' | 'warning' | 'success';

export function IconCircle({
  icon,
  tone = 'primary',
  size = 88,
}: {
  icon: IconName;
  tone?: CircleTone;
  size?: number;
}) {
  const { colors } = useTheme();
  const bg = {
    primary: colors.primarySoft,
    warning: colors.warningSoft,
    success: colors.successSoft,
  }[tone];
  const fg = {
    primary: colors.primary,
    warning: colors.warningStrong,
    success: colors.successStrong,
  }[tone];
  return (
    <View
      style={[
        styles.circle,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: bg },
      ]}
    >
      <Icon name={icon} color={fg} size={size / 2} strokeWidth={1.4} />
    </View>
  );
}

export function StateBlock({
  icon,
  tone = 'primary',
  title,
  titleStyle = 'h2',
  body,
  children,
  testID,
}: {
  icon: IconName;
  tone?: CircleTone;
  title: string;
  /** K-04 mesaj bloğunda başlık `h3` (g4-oneri-8 `mesajBlok`). */
  titleStyle?: 'h2' | 'h3';
  body?: string;
  children?: ReactNode;
  testID?: string;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.block} testID={testID}>
      <IconCircle icon={icon} tone={tone} />
      <Text
        accessibilityRole="header"
        style={[titleStyle === 'h2' ? styles.h2 : styles.h3, styles.center, { color: colors.text }]}
      >
        {title}
      </Text>
      {body ? (
        <Text style={[styles.body, styles.center, { color: colors.textMuted }]}>{body}</Text>
      ) : null}
      {children ? <View style={styles.actions}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  circle: { alignItems: 'center', justifyContent: 'center' },
  block: {
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.xxl,
    paddingVertical: spacing.xxl,
  },
  h2: { ...typography.h2, marginTop: spacing.xs },
  h3: { ...typography.h3, marginTop: spacing.xs },
  body: { ...typography.body },
  center: { textAlign: 'center' },
  actions: { alignSelf: 'stretch', gap: spacing.sm, marginTop: spacing.sm },
});
