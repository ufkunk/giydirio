// S-01 Açılış (g2-hesap-8; onaylı G2). Petrol zemin, askı + güneş, krem logo; temadan bağımsız.
// Açılış denetimleri 1 sn'yi geçerse logonun altında dönen gösterge (ekran okuyucu "Yükleniyor").
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { brandColors, spacing } from '../theme/tokens.ts';
import { HangerMark, Logo } from './Brand.tsx';

export const LAUNCH_SPINNER_DELAY_MS = 1000;
const MARK_WIDTH = 120;
const LOGO_HEIGHT = 38;
const MARK_LOGO_GAP = 14;
const INDICATOR_SLOT = 48;

export function LaunchScreen() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), LAUNCH_SPINNER_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <View testID="launch-screen" style={styles.screen}>
      <View style={styles.column}>
        <HangerMark width={MARK_WIDTH} />
        <Logo height={LOGO_HEIGHT} color={brandColors.cream} />
        <View style={styles.slot}>
          {slow ? (
            <ActivityIndicator
              testID="launch-spinner"
              color={brandColors.cream}
              accessibilityLabel="Yükleniyor"
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: brandColors.petrol,
    alignItems: 'center',
    justifyContent: 'center',
  },
  column: { alignItems: 'center', gap: MARK_LOGO_GAP },
  slot: { height: INDICATOR_SLOT, paddingTop: spacing.xxl, alignItems: 'center' },
});
