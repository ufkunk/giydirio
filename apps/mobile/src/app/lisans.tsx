// Y-10 Lisans ayrıntısı (g6-lisans-2, -360; akis.md Y-10; KOMBIN-YASAL-06). Y-09 satırından açılır
// (`?id=ad@sürüm`); geri ile listeye dönülür.
// - Üst çubuk liste başlığını taşır; ad gövdede büyük başlık (uzun ad kırılır, kesilmez).
// - Sırayla: ad, "Sürüm … · lisans", TELİF BİLDİRİMİ, NOTICE METNİ (yalnız varsa), LİSANS METNİ.
//   Metinler bileşenin dosyasından birebir, çevrilmeden; satır sonları korunur, sarar, dikey kayar.
//   Metin seçilip kopyalanabilir (`selectable`, işletim sisteminin menüsü); adresler bağlantı değil.
// - Google bileşeni (`?id=google:ad@sürüm`, yalnız Android; karar 55): `GoogleDetail`.
// - Ağa istek yok. Okunamazsa genel hata + "Tekrar dene"; anahtar listede yoksa bilgi kutusu +
//   "Listeye dön".
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, type ReactNode } from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '../components/Button.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { TopBar } from '../components/TopBar.tsx';
import {
  findGoogleComponent,
  findLicense,
  useLicenseCatalog,
  type GoogleComponent,
} from '../licenses/catalog.ts';
import { LicenseError, LicenseSkeleton } from '../licenses/LicenseParts.tsx';
import { LICENSE_TEXTS as T } from '../licenses/texts.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, spacing, typography } from '../theme/tokens.ts';

export default function LicenseDetailScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const key = typeof params.id === 'string' ? params.id : '';
  const router = useRouter();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { state, retry } = useLicenseCatalog();

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/lisanslar');
  }, [router]);

  let body: ReactNode = null;
  const google = state.status === 'ready' ? findGoogleComponent(state.catalog, key) : null;
  if (google) {
    body = <GoogleDetail component={google} />;
  } else if (state.status === 'ready') {
    const component = findLicense(state.catalog, key);
    body = component ? (
      <View testID="license-detail">
        <View style={styles.head}>
          <Text accessibilityRole="header" style={[styles.name, { color: colors.text }]}>
            {component.name}
          </Text>
          <Text style={[styles.small, { color: colors.textMuted }]}>
            {T.versionLine(component.version, component.license)}
          </Text>
        </View>
        <View style={styles.pad}>
          {component.copyright ? (
            <TextCard label={T.copyright} text={component.copyright} testID="license-copyright" />
          ) : null}
          {component.notice ? (
            <TextCard label={T.notice} text={component.notice} testID="license-notice" />
          ) : null}
          <TextCard label={T.licenseText} text={component.text} testID="license-text" />
        </View>
      </View>
    ) : (
      // Anahtar listede yok (eski bağlantı; beklenmez): yeniden okumak işe yaramaz, listeye dönülür.
      <View style={[styles.pad, styles.skPad]}>
        <MessageBox kind="info" icon="bilgi" text={T.notFound} testID="license-not-found">
          <Button
            label={T.backToList}
            variant="secondary"
            small
            onPress={leave}
            testID="license-back"
          />
        </MessageBox>
      </View>
    );
  } else if (state.status === 'error') {
    body = <LicenseError onRetry={retry} />;
  } else if (state.showSkeleton) {
    body = (
      <View style={styles.skPad}>
        <LicenseSkeleton />
      </View>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]} testID="screen-license">
      <TopBar title={T.title} onBack={leave} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}>
        {body}
      </ScrollView>
    </View>
  );
}

/**
 * Google bileşeni hâli (g6-lisans-2 "Google bileşeni (Android)"; karar 55): ad, "Sürüm … · şartlar",
 * açıklama, "ŞARTLAR" kartı (şartların adı, adres düz metin ve seçilebilir, "Tarayıcıda aç").
 * Ekrandaki tek ağ eylemi telefonun tarayıcısıdır; bağlantı yokken düğme pasifleşmez, tarayıcı kendi
 * hatasını gösterir. Telif, NOTICE ve lisans metni yok.
 */
function GoogleDetail({ component }: { component: GoogleComponent }) {
  const { colors } = useTheme();
  const openTerms = () => {
    void Linking.openURL(component.termsUrl).catch(() => undefined);
  };
  return (
    <View testID="license-google-detail">
      <View style={styles.head}>
        <Text accessibilityRole="header" style={[styles.name, { color: colors.text }]}>
          {component.name}
        </Text>
        <Text style={[styles.small, { color: colors.textMuted }]}>
          {T.versionLine(component.version, component.license)}
        </Text>
      </View>
      <View style={styles.pad}>
        <Text style={[styles.text, styles.googleNote, { color: colors.textMuted }]}>
          {T.googleNote}
        </Text>
        <Text accessibilityRole="header" style={[styles.label, { color: colors.textMuted }]}>
          {T.terms}
        </Text>
        <View
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          <Text selectable style={[styles.termsName, { color: colors.text }]}>
            {component.license}
          </Text>
          <Text
            selectable
            testID="license-terms-url"
            style={[styles.text, styles.termsUrl, { color: colors.textMuted }]}
          >
            {component.termsUrl}
          </Text>
          <Button
            label={T.openInBrowser}
            variant="secondary"
            accessibilityRole="link"
            accessibilityLabel={T.openInBrowserLabel(component.license)}
            onPress={openTerms}
            style={styles.openButton}
            testID="license-terms-open"
          />
        </View>
      </View>
    </View>
  );
}

function TextCard({ label, text, testID }: { label: string; text: string; testID: string }) {
  const { colors } = useTheme();
  return (
    <>
      <Text accessibilityRole="header" style={[styles.label, { color: colors.textMuted }]}>
        {label}
      </Text>
      <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Text selectable testID={testID} style={[styles.text, { color: colors.text }]}>
          {text}
        </Text>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  head: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  pad: { paddingHorizontal: spacing.lg },
  skPad: { paddingTop: spacing.lg },
  name: { ...typography.h2 },
  small: { ...typography.small, marginTop: 2 },
  label: { ...typography.label, marginTop: spacing.xl, marginBottom: spacing.sm },
  // `.lis-kart`: 12 / 14 iç boşluk; metin `small`, satır sonları korunur (pre-wrap).
  card: {
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingVertical: spacing.md,
    paddingHorizontal: 14,
  },
  text: { ...typography.small },
  // Google bileşeni (g6.mjs `y10GoogleGovde`): açıklama üst 12; kartta ad `t-body`, adres üst 4,
  // düğme üst 12, tam genişlik ikincil (52; dokunma alanı ≥ 48).
  googleNote: { marginTop: spacing.md },
  termsName: { ...typography.body },
  termsUrl: { marginTop: spacing.xs },
  openButton: { marginTop: spacing.md },
});
