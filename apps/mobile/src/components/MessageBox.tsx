// Bilgi / uyarı / hata / başarı kutusu (README 6.5): `*-soft` zemin + simge + metin, köşe 12.
// Hata kutusu ekran okuyucuya hemen duyurulur (g2-hesap-12 notu); diğerleri nazikçe.
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { Icon, type IconName } from './Icon.tsx';

export type MessageKind = 'info' | 'warn' | 'err' | 'ok';

export interface MessageBoxProps {
  kind: MessageKind;
  icon: IconName;
  text: string;
  /** Metnin başındaki kalın cümle (ör. Y-08 "Bu işlem geri alınamaz."). */
  boldLead?: string;
  children?: ReactNode;
  /** `false`: metin değişince kendiliğinden duyurulmaz (duyuruyu çağıran yapar). */
  live?: boolean;
  testID?: string;
}

export function MessageBox({
  kind,
  icon,
  text,
  boldLead,
  children,
  live = true,
  testID,
}: MessageBoxProps) {
  const { colors } = useTheme();
  const palette = {
    info: { bg: colors.primarySoft, fg: colors.primaryStrong },
    warn: { bg: colors.warningSoft, fg: colors.warningStrong },
    err: { bg: colors.dangerSoft, fg: colors.dangerStrong },
    ok: { bg: colors.successSoft, fg: colors.successStrong },
  }[kind];
  return (
    <View testID={testID} style={[styles.box, { backgroundColor: palette.bg }]}>
      <Icon name={icon} color={palette.fg} size={sizes.iconSmall} />
      <View style={styles.body}>
        <Text
          accessibilityRole={kind === 'err' ? 'alert' : 'text'}
          accessibilityLiveRegion={!live ? 'none' : kind === 'err' ? 'assertive' : 'polite'}
          style={[styles.text, { color: palette.fg }]}
        >
          {boldLead ? <Text style={styles.bold}>{boldLead}</Text> : null}
          {text}
        </Text>
        {children ? <View style={styles.extra}>{children}</View> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: 'row',
    gap: sizes.boxGap,
    padding: spacing.md,
    borderRadius: radius.md,
  },
  body: { flex: 1 },
  text: { ...typography.small },
  bold: { fontWeight: '700' },
  extra: { marginTop: spacing.sm, alignItems: 'flex-start' },
});
