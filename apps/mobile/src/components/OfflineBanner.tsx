// "Bağlantı yok" şeridi (S-03; README 6.5, mimari 8.5). Durum çubuğunun hemen altında, ters renk
// (`text` zemin, `bg` yazı), 40 yükseklik; bağlantı gelince kendiliğinden kalkar. Ana sekmelerde
// ikinci cümle eklenir (ekran son kaydedilmiş hâliyle açıktır); hesap ekranlarında yalnız
// "Bağlantı yok." yazar (g2-hesap-9 notu). İkinci cümle KOMBIN-GENEL-01 onaylı metnidir.
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/theme.ts';
import { sizes, spacing, typography } from '../theme/tokens.ts';
import { Icon } from './Icon.tsx';

export const OFFLINE_TEXT = 'Bağlantı yok.';
export const OFFLINE_CACHED_TEXT = 'Bağlantı yok. Son kaydedilen hâli görüyorsun.';

export interface OfflineBannerProps {
  /** `cached`: ana sekmeler (önbellekli ekran); `plain`: hesap ve sistem ekranları. */
  variant: 'cached' | 'plain';
}

export function OfflineBanner({ variant }: OfflineBannerProps) {
  const { colors } = useTheme();
  const text = variant === 'cached' ? OFFLINE_CACHED_TEXT : OFFLINE_TEXT;
  return (
    <View
      testID="offline-banner"
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      accessible
      accessibilityLabel={text}
      style={[styles.strip, { backgroundColor: colors.text }]}
    >
      <Icon name="baglantiyok" color={colors.bg} size={sizes.iconStrip} />
      <Text style={[styles.text, { color: colors.bg }]} numberOfLines={2}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    minHeight: sizes.offlineStrip,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
  },
  text: {
    ...typography.small,
    fontWeight: '600',
    flexShrink: 1,
  },
});
