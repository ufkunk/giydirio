// K-01 Konum rızası, Y-04'ten açılan hâli (akis.md Y-04 "yeniden açmak K-01'i gösterir"; g4-oneri-1).
// Kombin sekmesindeki K-01 ile aynı görünüm (ConsentView) ve aynı işlev (outfit/consent.ts):
// - "Konumumu kullan": 6.6 `GRANTED` (kişinin gördüğü gömülü metnin sürümü), sonra telefonun izni
//   istenir; Y-04'e dönülür (anahtar açık).
// - "Şehir seçerek devam et": rıza yazılmaz; K-02 (kalıcı şehir) açılır, oradan Y-04'e dönülür.
// - Güncel rıza metni bu uygulama sürümünde yoksa (meta sürümü gömülüden büyük ya da 409 sonrası
//   öyle çıktı): eski metin gösterilmez; açıklama kutusu + "Şehir seç" (Kugisaki M6a K-3; metin
//   Y1j onaylı).
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMeta } from '../api/meta.ts';
import { Button } from '../components/Button.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { ConsentView, type ConsentNotice } from '../outfit/ConsentView.tsx';
import { grantLocationConsent } from '../outfit/consent.ts';
import { LOCATION_CONSENT_TEXT_VERSION } from '../outfit/plan.ts';
import { useFocusedRef } from '../outfit/useFocusedRef.ts';
import { SETTINGS_TEXTS as T } from '../settings/texts.ts';
import { useTheme } from '../theme/theme.ts';
import { spacing } from '../theme/tokens.ts';

export default function LocationConsentScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const client = useQueryClient();
  const insets = useSafeAreaInsets();
  const focused = useFocusedRef();
  const meta = useMeta();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<ConsentNotice>(null);
  const [unavailable, setUnavailable] = useState(false);
  const metaVersion = meta.data?.locationConsentTextVersion ?? LOCATION_CONSENT_TEXT_VERSION;
  const textMissing = unavailable || metaVersion > LOCATION_CONSENT_TEXT_VERSION;

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/hava-konum');
  }, [router]);

  const pickCity = useCallback(
    () => router.replace({ pathname: '/sehir-sec', params: { ayar: '1' } }),
    [router],
  );

  const grant = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const outcome = await grantLocationConsent(client);
    setBusy(false);
    if (outcome.kind === 'notice') {
      setNotice(outcome.notice);
      return;
    }
    if (outcome.kind === 'unavailable') {
      setUnavailable(true);
      return;
    }
    if (focused.current) leave();
  }, [busy, client, focused, leave]);

  return (
    <View
      style={[styles.screen, { backgroundColor: colors.bg, paddingBottom: insets.bottom }]}
      testID="screen-location-consent"
    >
      <TopBar title={T.weatherTitle} onBack={busy ? () => undefined : leave} />
      {textMissing ? (
        <View style={styles.pad}>
          <MessageBox
            kind="warn"
            icon="uyari"
            text={T.consentUnavailable}
            testID="consent-unavailable"
          >
            <Button
              label={T.pickCity}
              variant="secondary"
              small
              onPress={pickCity}
              testID="consent-unavailable-city"
            />
          </MessageBox>
        </View>
      ) : (
        <ConsentView
          busy={busy}
          notice={notice}
          onUseLocation={() => void grant()}
          onPickCity={pickCity}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  pad: { padding: spacing.lg },
});
