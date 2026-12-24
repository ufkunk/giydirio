// Ayar satırı ve bölümleri (README 6.11 "ayar"; g6.mjs `.set-h`, `.arow`, `.val`, `.chev`, `grup`).
// - Bölüm başlığı: `label` yazısı, `text-muted`, 20/16/8 iç boşluk.
// - Grup: `surface` kart, 1 px `border`, köşe 16, yanlarda 16; satırlar arası 1 px çizgi.
// - Satır: en az 56, simge (24, `text-muted`) + ad (üstte isteğe bağlı küçük etiket) + değer
//   (`small`, `text-muted`, satırın en çok yarısı; uzunsa sarar) + ok (32 genişlik). Salt okunur
//   satır dokunulmaz, ok yerine boşluk. Tehlikeli satır `danger` yazı + kalın.
// - Pasif satır (hedef ekran sonraki sürümde): dokunulmaz, ok yok, yazı `text-faint`.
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CountBadge } from '../components/CountBadge.tsx';
import { Icon, type IconName } from '../components/Icon.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { SETTINGS_TEXTS as T } from './texts.ts';

export function SectionHeader({ title }: { title: string }) {
  const { colors } = useTheme();
  return (
    <Text accessibilityRole="header" style={[styles.header, { color: colors.textMuted }]}>
      {title}
    </Text>
  );
}

export function SettingGroup({ children, testID }: { children: ReactNode; testID?: string }) {
  const { colors } = useTheme();
  return (
    <View
      testID={testID}
      style={[styles.group, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      {children}
    </View>
  );
}

export interface SettingRowProps {
  icon: IconName;
  title: string;
  /** Adın üstündeki küçük etiket (ör. "E-posta"). */
  caption?: string;
  value?: string;
  /** Değerin solundaki öğe (ör. avatar küçük resmi). */
  valueLead?: ReactNode;
  badge?: number;
  onPress?: () => void;
  /** Salt okunur: dokunulmaz, ok yok (değer yazılır). */
  readOnly?: boolean;
  /** Pasif: hedef ekran henüz yok (M6b/M6c). */
  disabled?: boolean;
  danger?: boolean;
  /** Ok yerine boşluk (ör. Çıkış yap pencere açar). */
  noChevron?: boolean;
  /** Ad vurgusu (destek adresi `primary` 600). */
  titleColor?: 'primary';
  divider?: boolean;
  accessibilityLabel?: string;
  accessibilityRole?: 'button' | 'link';
  testID?: string;
}

export function SettingRow({
  icon,
  title,
  caption,
  value,
  valueLead,
  badge,
  onPress,
  readOnly = false,
  disabled = false,
  danger = false,
  noChevron = false,
  titleColor,
  divider = false,
  accessibilityLabel,
  accessibilityRole = 'button',
  testID,
}: SettingRowProps) {
  const { colors } = useTheme();
  const interactive = !readOnly && !disabled && onPress !== undefined;
  const showChevron = interactive && !noChevron;
  const iconColor = disabled ? colors.textFaint : danger ? colors.danger : colors.textMuted;
  const textColor = disabled
    ? colors.textFaint
    : danger
      ? colors.danger
      : titleColor === 'primary'
        ? colors.primary
        : colors.text;
  const label =
    accessibilityLabel ??
    [caption, title, badge ? T.pendingReports(badge) : null, value].filter(Boolean).join(', ');

  const content = (
    <>
      <Icon name={icon} color={iconColor} size={sizes.icon} />
      <View style={styles.texts}>
        {caption ? (
          <Text style={[styles.caption, { color: colors.textMuted }]}>{caption}</Text>
        ) : null}
        <Text
          style={[
            danger || titleColor === 'primary' ? styles.strong : styles.body,
            { color: textColor },
          ]}
        >
          {title}
        </Text>
      </View>
      {badge ? (
        <CountBadge count={badge} ring={false} testID={testID && `${testID}-badge`} />
      ) : null}
      {value || valueLead ? (
        <View style={styles.value}>
          {valueLead}
          {value ? (
            <Text style={[styles.valueText, { color: colors.textMuted }]}>{value}</Text>
          ) : null}
        </View>
      ) : null}
      {showChevron ? (
        <View style={styles.chevron}>
          <Icon name="ileri" color={colors.textMuted} size={sizes.iconSmall} />
        </View>
      ) : (
        <View style={styles.chevronSpace} />
      )}
    </>
  );

  const rowStyle = [styles.row, divider && { borderTopWidth: 1, borderTopColor: colors.border }];

  if (!interactive) {
    return (
      <View
        testID={testID}
        accessible
        accessibilityLabel={label}
        accessibilityHint={disabled ? T.comingSoon : undefined}
        accessibilityState={disabled ? { disabled: true } : undefined}
        accessibilityRole={disabled ? 'button' : undefined}
        style={rowStyle}
      >
        {content}
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [...rowStyle, pressed && { backgroundColor: colors.surface2 }]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: {
    ...typography.label,
    paddingTop: spacing.xl,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  group: {
    marginHorizontal: spacing.lg,
    borderWidth: 1,
    borderRadius: radius.lg,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.md,
    rowGap: 2,
    minHeight: sizes.listRow,
    paddingVertical: 6,
    paddingLeft: spacing.lg,
    paddingRight: spacing.xs,
  },
  texts: { flex: 1, minWidth: 96 },
  caption: { ...typography.small },
  body: { ...typography.body },
  strong: { ...typography.bodyStrong },
  value: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 1,
    maxWidth: '48%',
  },
  valueText: { ...typography.small, textAlign: 'right', flexShrink: 1 },
  chevron: { width: 32, alignItems: 'center' },
  chevronSpace: { width: spacing.md },
});
