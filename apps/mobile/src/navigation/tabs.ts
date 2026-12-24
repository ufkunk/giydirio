// Ana sekmeler (akis.md bölüm 2, README 6.6): soldan sağa Akış · Kombin · Gardırop · Arkadaşlar ·
// Profil. İlk sekme Akış'tır (KOMBIN-PAYLASIM-02).
import type { IconName } from '../components/Icon.tsx';

export interface TabDefinition {
  /** expo-router rota adı (`src/app/(tabs)/<name>.tsx`). */
  readonly name: string;
  readonly title: string;
  readonly icon: IconName;
}

export const TABS: readonly TabDefinition[] = [
  { name: 'index', title: 'Akış', icon: 'akis' },
  { name: 'kombin', title: 'Kombin', icon: 'kombin' },
  { name: 'gardirop', title: 'Gardırop', icon: 'gardirop' },
  { name: 'arkadaslar', title: 'Arkadaşlar', icon: 'arkadas' },
  { name: 'profil', title: 'Profil', icon: 'profil' },
];
