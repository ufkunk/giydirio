// Avatar çizimi (README 6.15): katmanlar ayrı (saç arkası + gövde + iç katman → [giysiler] → baş).
// Çizim renkleri sabittir; yalnız kontur temadan gelir (`avatarLine`, SvgXml `color` → currentColor).
// Ekran okuyucudan gizlidir; adı çevreleyen öğe verir (seçim kutusu tarifi, "Önizleme: …").
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { useTheme } from '../theme/theme.ts';
import { AVATAR_PLACEHOLDER, FULL_BODY_VIEWBOX, svgDocument, type AvatarArt } from './avatars.ts';

/** Kırpılmış tam boy (seçim kutusu, önizleme): genişlikten yükseklik. */
export function fullBodyHeight(width: number): number {
  return (width * FULL_BODY_VIEWBOX[3]) / FULL_BODY_VIEWBOX[2];
}

/** Seçim kutusu ve önizleme: yalnız nötr iç katmanla, kırpılmış tam boy. */
export function AvatarFull({ art, width }: { art: AvatarArt; width: number }) {
  const { colors } = useTheme();
  const xml = useMemo(() => svgDocument(`${art.base}${art.head}`, FULL_BODY_VIEWBOX), [art]);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width, height: fullBodyHeight(width) }}
    >
      <SvgXml xml={xml} width={width} height={fullBodyHeight(width)} color={colors.avatarLine} />
    </View>
  );
}

/** Seçim yokken önizlemenin kesik çizgili, yazısız yer tutucusu. */
export function AvatarPlaceholder({ width }: { width: number }) {
  const { colors } = useTheme();
  const xml = useMemo(() => svgDocument(AVATAR_PLACEHOLDER, FULL_BODY_VIEWBOX), []);
  return (
    <View
      testID="avatar-placeholder"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <SvgXml xml={xml} width={width} height={fullBodyHeight(width)} color={colors.borderStrong} />
    </View>
  );
}

/** Ayarlar satırı küçük resmi (32 px daire; baş + omuzlar). M6'da Y-01'de kullanılır. */
export function AvatarBust({ art, size = 32 }: { art: AvatarArt; size?: number }) {
  const { colors } = useTheme();
  const xml = useMemo(() => svgDocument(`${art.base}${art.head}`, art.bustViewBox), [art]);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.bust,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: colors.surface2,
          borderColor: colors.border,
        },
      ]}
    >
      <SvgXml xml={xml} width={size} height={size} color={colors.avatarLine} />
    </View>
  );
}

/**
 * Giydirme için iki katman: `layer="base"` (arka + gövde + iç katman) ve `layer="head"` (baş).
 * Çizim kutusunun tamamı (150 × 300) `width` × 2·`width` alana çizilir; giysiler ikisinin arasına
 * aynı koordinatlarla yerleştirilir (AvatarScene).
 */
export function AvatarLayer({
  art,
  layer,
  width,
}: {
  art: AvatarArt;
  layer: 'base' | 'head';
  width: number;
}) {
  const { colors } = useTheme();
  const xml = useMemo(
    () => svgDocument(layer === 'base' ? art.base : art.head, [0, 0, 150, 300]),
    [art, layer],
  );
  return (
    <SvgXml
      xml={xml}
      width={width}
      height={width * 2}
      color={colors.avatarLine}
      pointerEvents="none"
    />
  );
}

const styles = StyleSheet.create({
  bust: { overflow: 'hidden', borderWidth: 1 },
});
