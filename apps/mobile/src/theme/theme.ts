// Tema: uygulama telefonun açık/koyu ayarını izler (README 1, "Tema"); uygulama içinde tema
// seçimi yoktur. Ayar okunamazsa (`null`/`unspecified`) açık tema kullanılır.
import { useColorScheme } from 'react-native';
import { darkColors, lightColors, type ColorPalette } from './tokens.ts';

export type Scheme = 'light' | 'dark';

export interface Theme {
  readonly scheme: Scheme;
  readonly colors: ColorPalette;
}

const LIGHT: Theme = { scheme: 'light', colors: lightColors };
const DARK: Theme = { scheme: 'dark', colors: darkColors };

export function themeFor(scheme: string | null | undefined): Theme {
  return scheme === 'dark' ? DARK : LIGHT;
}

export function useTheme(): Theme {
  return themeFor(useColorScheme());
}
