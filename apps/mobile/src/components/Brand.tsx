// Logo ve uygulama simgesi (README 7; logo küçük harf "giydirio", karar 33 / S-231). Yollar
// docs/tasarim/kombin/_kaynak/ortak.mjs `LOGO_YOLLAR`, `LOGO_NOKTALAR`, `SIMGE_ON` ile birebir.
import Svg, { Circle, G, Path, Rect } from 'react-native-svg';
import { brandColors } from '../theme/tokens.ts';

const LOGO_VIEWBOX_WIDTH = 246;
const LOGO_VIEWBOX_HEIGHT = 92;
const LOGO_DOTS_X = [44, 142, 186];

export interface LogoProps {
  /** Yükseklik (px); en küçük 16 (README 7). */
  height: number;
  /** Çizgi rengi: açık zeminde `text`, petrol zeminde krem. */
  color: string;
  /** i noktaları (safran düğme). */
  dotColor?: string;
}

export function Logo({ height, color, dotColor = brandColors.saffron }: LogoProps) {
  const width = Math.round((height * LOGO_VIEWBOX_WIDTH) / LOGO_VIEWBOX_HEIGHT);
  return (
    <Svg
      width={width}
      height={height}
      viewBox={`-8 0 ${LOGO_VIEWBOX_WIDTH} ${LOGO_VIEWBOX_HEIGHT}`}
      accessible
      accessibilityRole="image"
      accessibilityLabel="Giydirio"
    >
      <G fill="none" stroke={color} strokeWidth={7.4} strokeLinecap="round" strokeLinejoin="round">
        <Circle cx="15" cy="45" r="15" />
        <Path d="M30 30 V67 A14 14 0 0 1 16 81 H11" />
        <Path d="M44 31 V60" />
        <Path d="M58 30 L72 60" />
        <Path d="M86 30 L65 81" />
        <Circle cx="113" cy="45" r="15" />
        <Path d="M128 8 V60" />
        <Path d="M142 31 V60" />
        <Path d="M156 31 V60" />
        <Path d="M156 45 A15 15 0 0 1 171 30 H172" />
        <Path d="M186 31 V60" />
        <Circle cx="215" cy="45" r="15" />
      </G>
      <G fill={dotColor}>
        {LOGO_DOTS_X.map((x) => (
          <Circle key={x} cx={x} cy="17" r="5.2" />
        ))}
      </G>
    </Svg>
  );
}

/**
 * Askı + güneş işareti (zeminsiz; açılış ekranında petrol zemin üstünde). Maket `ASKI`
 * (g2.mjs): viewBox 160 220 704 560, en-boy 704:560.
 */
export function HangerMark({ width }: { width: number }) {
  return (
    <Svg
      width={width}
      height={Math.round((width * 560) / 704)}
      viewBox="160 220 704 560"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <G
        fill="none"
        stroke={brandColors.cream}
        strokeWidth={60}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <Path d="M440 318 A72 72 0 1 1 512 390 V452" />
        <Path d="M512 452 L232 652 Q206 672 238 690 H786 Q818 672 792 652 Z" />
      </G>
      <Circle cx="742" cy="300" r="66" fill={brandColors.saffron} />
    </Svg>
  );
}

/** Uygulama simgesi (iOS köşeli kare): S-02 Güncelle ekranındaki 96 px görsel. */
export function AppIcon({ size }: { size: number }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Rect width="1024" height="1024" rx="230" fill={brandColors.petrol} />
      <G transform="translate(0 40)">
        <G
          fill="none"
          stroke={brandColors.cream}
          strokeWidth={60}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <Path d="M440 318 A72 72 0 1 1 512 390 V452" />
          <Path d="M512 452 L232 652 Q206 672 238 690 H786 Q818 672 792 652 Z" />
        </G>
        <Circle cx="742" cy="300" r="66" fill={brandColors.saffron} />
      </G>
    </Svg>
  );
}
