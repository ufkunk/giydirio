// Y-06 Yasal metin, bağlantı yok hâli (g6-ayarlar-3; akis.md 6/17 "uygulama içi tarayıcı açılmaz,
// uygulamanın kendi hata ekranı"). Metnin kendisi web sayfasıdır (W-02) ve uygulama içi tarayıcıda
// açılır (settings/legal.ts); bu ekran yalnız adres alınamadığında / bağlantı yokken görünür.
// "Tekrar dene" bağlantı varsa bu ekranı kapatıp tarayıcıyı açar; hâlâ yoksa kısa bildirim
// "Bağlantı yok." (Kugisaki M6a K-5; ekran değişmediği için kişi denemenin yapıldığını görür).
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { getMeta } from '../auth/legalLinks.ts';
import { Button } from '../components/Button.tsx';
import { Toast, useToast } from '../components/Toast.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { useIsOnline } from '../network/online.ts';
import { StateBlock } from '../outfit/StateBlock.tsx';
import { LEGAL_TITLES, isLegalDocument } from '../settings/legal.ts';
import { SETTINGS_TEXTS as T } from '../settings/texts.ts';
import { useTheme } from '../theme/theme.ts';
import * as WebBrowser from 'expo-web-browser';

export default function LegalOfflineScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const client = useQueryClient();
  const online = useIsOnline();
  const params = useLocalSearchParams<{ belge?: string }>();
  const doc = isLegalDocument(params.belge) ? params.belge : null;
  const [busy, setBusy] = useState(false);
  const { message: toast, show: showToast, hide: hideToast } = useToast();

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/ayarlar');
  }, [router]);

  const retry = useCallback(async () => {
    if (busy || doc === null) return;
    if (!online) {
      showToast(T.offline);
      return;
    }
    setBusy(true);
    const meta = await getMeta(client).catch(() => null);
    setBusy(false);
    const url = meta?.legal[doc]?.url;
    if (!url) {
      showToast(T.offline);
      return;
    }
    leave();
    await WebBrowser.openBrowserAsync(url).catch(() => undefined);
  }, [busy, online, doc, client, leave, showToast]);

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]} testID="screen-legal-offline">
      <TopBar title={doc ? LEGAL_TITLES[doc] : ''} onBack={leave} closeIcon />
      <View style={styles.fill} />
      <StateBlock
        icon="baglantiyok"
        tone="warning"
        title={T.legalOfflineTitle}
        body={T.legalOfflineBody}
      >
        <Button
          label={T.retry}
          variant="secondary"
          icon="yenile"
          busy={busy}
          onPress={() => void retry()}
          testID="legal-retry"
        />
      </StateBlock>
      <View style={styles.fill} />
      <Toast message={toast} onHide={hideToast} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  fill: { flex: 1 },
});
