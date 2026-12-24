// Kısa bildirim (README 6.5): altta, ters renk, 4 sn. Hata hiçbir zaman yalnız bununla verilmez.
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/theme.ts';
import { radius, spacing, typography } from '../theme/tokens.ts';

export const TOAST_MS = 4_000;

export function Toast({
  message,
  onHide,
  bottomOffset = 0,
  testID,
}: {
  message: string | null;
  onHide: () => void;
  /** Ek alt boşluk (kök yerleşimde: alt sekme çubuğu ve güvenli alan). */
  bottomOffset?: number;
  testID?: string;
}) {
  const { colors } = useTheme();
  useEffect(() => {
    if (message === null) return;
    const timer = setTimeout(onHide, TOAST_MS);
    return () => clearTimeout(timer);
  }, [message, onHide]);
  if (message === null) return null;
  return (
    <View
      pointerEvents="none"
      testID={testID}
      style={[styles.wrap, bottomOffset > 0 && { bottom: spacing.lg + bottomOffset }]}
    >
      <View
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={[styles.toast, { backgroundColor: colors.text }]}
      >
        <Text style={[styles.text, { color: colors.bg }]}>{message}</Text>
      </View>
    </View>
  );
}

/** Ekran içi kısa bildirim durumu. */
export function useToast() {
  const [message, setMessage] = useState<string | null>(null);
  const hide = useCallback(() => setMessage(null), []);
  return { message, show: setMessage, hide };
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
    bottom: spacing.lg,
    alignItems: 'center',
  },
  toast: { borderRadius: radius.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  text: { ...typography.small, fontWeight: '600' },
});
