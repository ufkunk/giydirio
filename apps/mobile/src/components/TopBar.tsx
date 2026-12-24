// Alt ekran üst barı (README 6.6): 56 yükseklik, ortada başlık (`h3`), solda geri simge düğmesi
// (44 × 44, "Geri"). iOS kenardan kaydırma ve Android geri tuşu yığının kendi davranışıdır.
// `closeIcon`: soldaki düğme × "Kapat" olur (ör. G-04 ön denetim). `right`: sağdaki simge düğmesi
// (ör. G-08 ⋯); yoksa başlığı ortalamak için boşluk.
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { Icon, type IconName } from './Icon.tsx';

export interface TopBarProps {
  title: string;
  onBack?: () => void;
  closeIcon?: boolean;
  right?: ReactNode;
}

export function TopBar({ title, onBack, closeIcon = false, right }: TopBarProps) {
  const { colors } = useTheme();
  return (
    <View style={styles.bar}>
      {onBack ? (
        <IconButton
          icon={closeIcon ? 'kapat' : 'geri'}
          label={closeIcon ? 'Kapat' : 'Geri'}
          onPress={onBack}
        />
      ) : (
        <View style={styles.spacer} />
      )}
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        style={[styles.title, { color: colors.text }]}
      >
        {title}
      </Text>
      {right ?? <View style={styles.spacer} />}
    </View>
  );
}

/** Üst bar simge düğmesi (44 × 44). */
export function IconButton({
  icon,
  label,
  onPress,
  testID,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  testID?: string;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.iconButton, pressed && { backgroundColor: colors.surface2 }]}
    >
      <Icon name={icon} color={colors.text} size={sizes.icon} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: sizes.topBar,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: sizes.topBarPad,
  },
  iconButton: {
    width: sizes.iconButton,
    height: sizes.iconButton,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  spacer: { width: sizes.iconButton },
  title: { ...typography.h3, flex: 1, textAlign: 'center' },
});
