// Y-09 Açık kaynak lisansları (g6-lisans-1, -360; akis.md Y-09; KOMBIN-YASAL-06, NFR-05).
// Yalnız Y-01 Ayarlar > Yasal son satırından açılır. Uygulamanın kendi ekranıdır, ağa istek atmaz:
// liste derlemede bağımlılıklardan üretilip pakete konur (`scripts/build-licenses.mjs`).
// - Açıklama cümlesi; "ARKA PLAN TEMİZLEME MODELİ" (en üstte, model seçilene kadar hiç çizilmez);
//   "KÜTÜPHANELER VE DİĞER BİLEŞENLER" (ada göre alfabetik, `@` ve harf büyüklüğüne duyarsız);
//   yalnız Android'de en sonda "GOOGLE BİLEŞENLERİ" + açıklama cümlesi (karar 55; satırda lisans
//   yerine şartların adı). Liste boşsa (iPhone, taranmamış derleme) bölüm çizilmez.
// - Satıra dokununca Y-10. Bağlantı yokken içerik tam; şeritte yalnız "Bağlantı yok." (kök yerleşim).
// - Boş liste hâli yok; okunamazsa genel hata + "Tekrar dene" (dosyayı yeniden okur).
import { useRouter } from 'expo-router';
import { useCallback, type ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TopBar } from '../components/TopBar.tsx';
import { useLicenseCatalog, type LicenseComponent } from '../licenses/catalog.ts';
import {
  LicenseError,
  LicenseRow,
  LicenseSkeleton,
  licenseStyles,
} from '../licenses/LicenseParts.tsx';
import { LICENSE_TEXTS as T } from '../licenses/texts.ts';
import { SectionHeader } from '../settings/SettingRow.tsx';
import { useSinglePush } from '../settings/useSinglePush.ts';
import { useTheme } from '../theme/theme.ts';
import { spacing, typography } from '../theme/tokens.ts';

export default function LicensesScreen() {
  const router = useRouter();
  const push = useSinglePush();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { state, retry } = useLicenseCatalog();

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/ayarlar');
  }, [router]);

  const open = (component: Pick<LicenseComponent, 'key'>) =>
    push({ pathname: '/lisans', params: { id: component.key } });

  let body: ReactNode = null;
  if (state.status === 'ready') {
    const { model, components, google } = state.catalog;
    body = (
      <>
        {model ? (
          <View testID="licenses-model">
            <SectionHeader title={T.sectionModel} />
            <View style={[licenseStyles.group, groupColors(colors)]}>
              <LicenseRow component={model} divider={false} onPress={() => open(model)} />
            </View>
          </View>
        ) : null}
        <SectionHeader title={T.sectionComponents} />
        <View style={[licenseStyles.group, groupColors(colors)]} testID="licenses-components">
          {components.map((component, index) => (
            <LicenseRow
              key={component.key}
              component={component}
              divider={index > 0}
              onPress={() => open(component)}
            />
          ))}
        </View>
        {google.length > 0 ? (
          <View testID="licenses-google">
            <SectionHeader title={T.sectionGoogle} />
            <Text style={[styles.googleNote, { color: colors.textMuted }]}>{T.googleNote}</Text>
            <View style={[licenseStyles.group, groupColors(colors)]}>
              {google.map((component, index) => (
                <LicenseRow
                  key={component.key}
                  component={component}
                  divider={index > 0}
                  onPress={() => open(component)}
                />
              ))}
            </View>
          </View>
        ) : null}
      </>
    );
  } else if (state.status === 'error') {
    body = <LicenseError onRetry={retry} />;
  } else if (state.showSkeleton) {
    body = <LicenseSkeleton />;
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]} testID="screen-licenses">
      <TopBar title={T.title} onBack={leave} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}>
        <Text style={[styles.intro, { color: colors.textMuted }]}>{T.intro}</Text>
        {body}
      </ScrollView>
    </View>
  );
}

function groupColors(colors: { surface: string; border: string }) {
  return { backgroundColor: colors.surface, borderColor: colors.border };
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  intro: { ...typography.small, paddingHorizontal: spacing.lg, paddingTop: spacing.xs },
  // g6.mjs `googleBolum`: açıklama `t-small muted pad`, üst 0, alt 8.
  googleNote: { ...typography.small, paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
});
