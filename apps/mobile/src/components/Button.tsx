// Düğmeler (README 6.1): birincil (`primary`, 52), ikincil (çerçeveli `border-strong` 1,5),
// tehlikeli ikincil (`secondaryDanger`: `surface` zemin, `danger` yazı ve 1,5 çerçeve; maket
// `.btn-ds`, S-06), metin düğmesi (`primary`, 44; tehlikeli metin `danger`). `small`: 44
// yükseklik, içerik genişliği, 15/20 yazı (`.btn.sm`; birincil ve ikincilde). Basılı: bir ton koyu.
// Pasif: `surface-3` + `text-faint` (birincil), `text-faint` (metin). Yükleniyor (`busy`): genişlik
// sabit, dönen gösterge + yazı, ikinci dokunuş yok sayılır.
import { ActivityIndicator, Pressable, StyleSheet, Text, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { Icon, type IconName } from './Icon.tsx';

export type ButtonVariant =
  'primary' | 'danger' | 'secondary' | 'secondaryDanger' | 'text' | 'textDanger';

export interface ButtonProps {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  /** 44 yükseklik, içerik genişliği (README 6.1 "küçük"; birincil ve ikincil). */
  small?: boolean;
  icon?: IconName;
  disabled?: boolean;
  /** Gönderiliyor: gösterge + `busyLabel`; düğme basılamaz ama pasif renge dönmez. */
  busy?: boolean;
  busyLabel?: string;
  testID?: string;
  accessibilityHint?: string;
  /** Ekran okuyucu adı; listede aynı adlı düğmeler ayırt edilsin diye (ör. "Tekrar dene, …"). */
  accessibilityLabel?: string;
  /** Dışarı (tarayıcıya) götüren düğme ekran okuyucuda bağlantı okunur (ör. Y-10 "Tarayıcıda aç"). */
  accessibilityRole?: 'button' | 'link';
  /** Yalnız yerleşim (ör. `minWidth`); renk ve ölçü belirteçleri değişmez. */
  style?: ViewStyle;
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  small = false,
  icon,
  disabled = false,
  busy = false,
  busyLabel,
  testID,
  accessibilityHint,
  accessibilityLabel,
  accessibilityRole = 'button',
  style,
}: ButtonProps) {
  const { colors } = useTheme();
  // Dolu tehlikeli düğme (`danger`, README 6.1) birincil düğmenin ölçüleriyle çizilir.
  const isFilledDanger = variant === 'danger';
  const isPrimary = variant === 'primary' || isFilledDanger;
  const isOutlined = variant === 'secondary' || variant === 'secondaryDanger';
  const isDanger = variant === 'secondaryDanger' || variant === 'textDanger';
  const foreground = disabled
    ? colors.textFaint
    : isFilledDanger
      ? colors.onDanger
      : isPrimary
        ? colors.onPrimary
        : isDanger
          ? colors.danger
          : variant === 'secondary'
            ? colors.text
            : colors.primary;
  const shownLabel = busy && busyLabel ? busyLabel : label;
  const isSmall = small && (isPrimary || isOutlined);

  return (
    <Pressable
      testID={testID}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={busy ? shownLabel : (accessibilityLabel ?? shownLabel)}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        isPrimary ? styles.primary : isOutlined ? styles.secondary : styles.text,
        isSmall && styles.small,
        isPrimary && {
          backgroundColor: disabled
            ? colors.surface3
            : isFilledDanger
              ? pressed
                ? colors.dangerPressed
                : colors.danger
              : pressed
                ? colors.primaryPressed
                : colors.primary,
        },
        isOutlined && {
          backgroundColor: disabled ? colors.surface3 : pressed ? colors.surface2 : colors.surface,
          borderColor: disabled
            ? colors.surface3
            : variant === 'secondaryDanger'
              ? colors.danger
              : colors.borderStrong,
        },
        !isPrimary && !isOutlined && pressed && { backgroundColor: colors.surface2 },
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={foreground} size="small" testID={`${testID ?? 'button'}-busy`} />
      ) : icon ? (
        <Icon name={icon} color={foreground} size={sizes.iconSmall} />
      ) : null}
      <Text style={[styles.label, isSmall && styles.smallLabel, { color: foreground }]}>
        {shownLabel}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
  },
  primary: {
    minHeight: sizes.buttonPrimary,
    alignSelf: 'stretch',
  },
  secondary: {
    minHeight: sizes.buttonPrimary,
    alignSelf: 'stretch',
    borderWidth: sizes.borderStrongWidth,
  },
  small: {
    minHeight: sizes.buttonSecondary,
    alignSelf: 'center',
  },
  text: {
    minHeight: sizes.buttonSecondary,
    minWidth: sizes.minTouch,
    paddingHorizontal: spacing.sm,
  },
  label: {
    ...typography.bodyStrong,
  },
  smallLabel: {
    ...typography.buttonSmall,
  },
});
