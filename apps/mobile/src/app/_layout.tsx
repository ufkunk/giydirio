// Kök yerleşim: sağlayıcılar, açılış (S-01), sürüm kapısı (S-02), "Bağlantı yok" şeridi (S-03).
//
// Açılış sırası (akis.md bölüm 2, g2-hesap-8 S-01 notu):
// 1. iPhone'da yeni kurulumsa güvenli depo okunmadan boşaltılır (S-301). Sonra jeton okunur;
//    etiketsiz kalıcı önbellek atılır, biten oturumun kalanları silinir (mimari 8.5, S-300).
// 2. Kalıcı sorgu önbelleği geri yüklenir, `GET /meta` çağrılır. `meta` alınamazsa (bağlantı yok)
//    beklenmez: oturum varsa önbellekle sekmeler + şerit.
// 3. Sürüm eskiyse (meta veya `426`) yalnız "Güncelle" ekranı.
// 4. Tek dal açıktır (`Stack.Protected`; akis.md bölüm 2, g2-hesap-8 S-01 notu):
//    - oturum yok + girişte `403 ACCOUNT_SUSPENDED` → S-06 Askı (`askida`);
//    - oturum yok → hesap yığını `(hesap)` (alt sekme yok; H-01, bekleyen doğrulama varsa H-03);
//    - oturum var + `me.legal.pendingDocuments` dolu → S-05 Yasal kabul (`yasal-kabul`);
//    - oturum var → ana sekmeler `(tabs)` (önce varsa S-07 penceresi, (tabs)/_layout.tsx).
//    Oturum `401` ile düşerse yığın kendiliğinden H-01'e döner ve "Oturumun sona erdi" kutusu (S-04)
//    görünür.
import { focusManager, useIsRestoring, useQueryClient } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { Stack, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAccountActions } from '../account/accountActions.ts';
import { AccountDeletionHost } from '../account/AccountDeletionHost.tsx';
import { restoreDeletionAttempt } from '../account/deletion.ts';
import { SignOutDialogHost } from '../account/SignOutDialog.tsx';
import { onLegalAcceptanceRequired } from '../api/client.ts';
import { pendingDocumentsOf, useMe } from '../api/me.ts';
import { useMeta } from '../api/meta.ts';
import { useUpdateGate } from '../api/updateGate.ts';
import { LaunchScreen } from '../components/LaunchScreen.tsx';
import { OfflineBanner } from '../components/OfflineBanner.tsx';
import { APP_VERSION } from '../config.ts';
import {
  installGlobalErrorHandler,
  installUnhandledRejectionHandler,
  setCurrentRouteSegments,
} from '../errors/clientErrors.ts';
// Yalnız yan etkisi için: görsel temizleyicisi her açılışta kaydolur (A18 K1).
import '../media/imageCache.ts';
import { BlockDialogHost } from '../moderation/BlockDialog.tsx';
import { markLaunchDone, useLaunchDone } from '../navigation/launch.ts';
import { connectOnlineManager, useIsOnline } from '../network/online.ts';
import {
  loadPendingVerification,
  markOpenVerificationOnLaunch,
} from '../auth/pendingVerification.ts';
import {
  PERSIST_BUSTER,
  PERSIST_DEHYDRATE_OPTIONS,
  PERSIST_MAX_AGE_MS,
  appQueryClient,
  queryPersister,
} from '../query/queryClient.ts';
import { prepareInstall } from '../session/installMarker.ts';
import { getSessionState, useSession } from '../session/session.ts';
import { useSuspension } from '../session/suspension.ts';
import { ME_QUERY_KEY, checkUnsentDeadline, openStoredSession } from '../session/userData.ts';
import { useTheme } from '../theme/theme.ts';
import { UpdateRequiredScreen } from '../update/UpdateRequiredScreen.tsx';
import { connectUploadQueue, uploadQueue } from '../upload/queue.ts';
import { connectShareQueue, shareQueue } from '../share/queue.ts';
import { openStore, storeLinks } from '../update/storeLink.ts';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);
installGlobalErrorHandler();
installUnhandledRejectionHandler();

const persistOptions = {
  persister: queryPersister,
  maxAge: PERSIST_MAX_AGE_MS,
  buster: PERSIST_BUSTER,
  dehydrateOptions: PERSIST_DEHYDRATE_OPTIONS,
};

async function bootstrap(): Promise<void> {
  await prepareInstall();
  const owner = await openStoredSession(appQueryClient);
  await restoreDeletionAttempt();
  const pending = await loadPendingVerification();
  // Kalıcı yükleme kuyruğu güvenli depodaki sahiple açılır; etiketsiz veya başka kullanıcının
  // kuyruğu silinir (mimari 8.5). Etiket okunamadıysa kuyruklara dokunulmaz.
  await uploadQueue.load(owner).catch(() => undefined);
  await shareQueue.load(owner).catch(() => undefined);
  if (getSessionState().status !== 'signedIn' && pending !== null) markOpenVerificationOnLaunch();
}

export default function RootLayout() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    void bootstrap()
      .catch(() => undefined)
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <SafeAreaProvider>
      <View
        style={styles.fill}
        onLayout={() => void SplashScreen.hideAsync().catch(() => undefined)}
      >
        {ready ? (
          <PersistQueryClientProvider client={appQueryClient} persistOptions={persistOptions}>
            <AppShell />
          </PersistQueryClientProvider>
        ) : (
          <LaunchOverlay />
        )}
      </View>
    </SafeAreaProvider>
  );
}

function LaunchOverlay() {
  return (
    <View style={StyleSheet.absoluteFill}>
      <StatusBar style="light" />
      <LaunchScreen />
    </View>
  );
}

function useAppLifecycle(): void {
  const client = useQueryClient();
  const segments = useSegments();

  useEffect(() => connectOnlineManager(), []);
  useEffect(() => connectUploadQueue(), []);
  useEffect(() => connectShareQueue(), []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (status) => {
      focusManager.setFocused(status === 'active');
      // Arka plana geçerken bekleyen önbellek yazması hemen yapılır.
      if (status !== 'active') void queryPersister.flush();
      else void checkUnsentDeadline(client);
    });
    return () => subscription.remove();
  }, [client]);

  useEffect(() => {
    setCurrentRouteSegments(segments);
  }, [segments]);
}

/** Ana daldaki, "Son kaydedilen hâli görüyorsun." yazmayan ekranlar (M6c). */
const PLAIN_OFFLINE_ROUTES = new Set([
  'lisanslar',
  'lisans',
  'sikayetler',
  'sikayet-kaydi',
  'askidakiler',
]);

/** Oturuma göre açık olan tek dal (akis.md bölüm 2 sırası; sürüm kapısı ayrıca en üstte). */
type RootBranch = '(hesap)' | 'askida' | 'yasal-kabul' | '(tabs)';

function AppShell() {
  useAppLifecycle();
  const client = useQueryClient();
  const { colors, scheme } = useTheme();
  const insets = useSafeAreaInsets();
  const isRestoring = useIsRestoring();
  const meta = useMeta();
  const gate = useUpdateGate();
  const session = useSession();
  const suspension = useSuspension();
  const online = useIsOnline();
  const actions = useAccountActions();
  const signedIn = session.status === 'signedIn';
  const me = useMe(signedIn);
  const segments = useSegments();

  // Oturum açıkken sözleşme sürümü değişirse (403 LEGAL_ACCEPTANCE_REQUIRED) `me` yeniden çekilir;
  // bekleyen belge gelince S-05 açılır.
  useEffect(
    () =>
      onLegalAcceptanceRequired(() => {
        void client.invalidateQueries({ queryKey: ME_QUERY_KEY });
      }),
    [client],
  );

  // Açılış (S-01) yalnız ilk denemeleri bekler: `meta` (süre sınırı META_TIMEOUT_MS) ve oturum varsa
  // `me` (yasal kabul ana sekmelerden önce açılsın). Bağlantı yoksa sorgular duraklar (`paused`) veya
  // hata verir; yeniden denemeler açılışı tutmaz, önbellekle devam edilir (mimari 8.5). Açılış bir kez
  // bitince yeniden gösterilmez (girişten sonraki `me` yenilemesi açılış perdesi açmaz).
  const waitingForMeta =
    meta.isPending && meta.fetchStatus === 'fetching' && meta.failureCount === 0;
  const waitingForMe =
    signedIn && me.fetchStatus === 'fetching' && !me.isFetchedAfterMount && me.failureCount === 0;
  const launchDone = useLaunchDone();
  const launching = !launchDone && (isRestoring || waitingForMeta || waitingForMe);
  useEffect(() => {
    if (!launching) markLaunchDone();
  }, [launching]);

  const links = storeLinks();
  const legalPending = signedIn && pendingDocumentsOf(me.data).length > 0;
  const branch: RootBranch = !signedIn
    ? suspension
      ? 'askida'
      : '(hesap)'
    : legalPending
      ? 'yasal-kabul'
      : '(tabs)';

  return (
    <View style={[styles.fill, { backgroundColor: colors.bg }]}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <View style={{ height: insets.top, backgroundColor: colors.bg }} />
      {/* Hesap ekranlarında önbellek yok: şeritte yalnız "Bağlantı yok." (g2-hesap-9). Önbellekten
          gösterilmeyen G6 ekranlarında da (Y-09/Y-10 içerik paketten, g6-lisans-1; moderatör
          listeleri önbelleğe yazılmaz, g6-ayarlar-9) ikinci cümle yazılmaz. */}
      {!online ? (
        <OfflineBanner
          variant={
            branch === '(tabs)' && !PLAIN_OFFLINE_ROUTES.has(segments[0] ?? '') ? 'cached' : 'plain'
          }
        />
      ) : null}
      <View style={styles.fill}>
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
          <Stack.Protected guard={branch === '(tabs)'} redirectTo={branch}>
            <Stack.Screen name="(tabs)" />
            {/* G3 alt ekranları (sekmelerin üstünde, alt sekme çubuğu yok). */}
            <Stack.Screen name="yukleme" />
            <Stack.Screen name="etiketleme" />
            <Stack.Screen name="parca/[id]" />
            {/* G3 G-10 ve G4 alt ekranları (K-02, K-04, K-06). */}
            <Stack.Screen name="avatar-sec" />
            <Stack.Screen name="sehir-sec" />
            <Stack.Screen name="oneriler" />
            <Stack.Screen name="kombin-parca/[id]" />
            {/* G-09 Beğendiğim kombinler (M4b). */}
            <Stack.Screen name="begendiklerim" />
            {/* G5 (M5a): P-11 Paylaşım oluştur, P-02 ayrıntı, P-05 açıklamayı düzenle. */}
            <Stack.Screen name="paylas" />
            <Stack.Screen name="paylasim/[id]" />
            <Stack.Screen name="aciklama/[id]" />
            {/* G5 (M5b): P-21 kullanıcı arama, P-22 kişi profili, P-40 bildirimler. */}
            <Stack.Screen name="arkadas-ara" />
            <Stack.Screen name="kisi/[id]" />
            <Stack.Screen name="bildirimler" />
            {/* G6 (M6a): Y-01 Ayarlar ve alt ekranları. */}
            <Stack.Screen name="ayarlar" />
            <Stack.Screen name="gorunen-ad" />
            <Stack.Screen name="sifre-degistir" />
            <Stack.Screen name="hava-konum" />
            <Stack.Screen name="konum-rizasi" />
            <Stack.Screen name="yasal-metin" />
            <Stack.Screen name="hesap-sil" />
            {/* G6 (M6b): Y-05 Engellediklerim, M-01 Şikayet et (tam ekran pencere). */}
            <Stack.Screen name="engellediklerim" />
            <Stack.Screen name="sikayet" />
            {/* G6 (M6c): M-03..M-05 moderatör ekranları, Y-09 / Y-10 açık kaynak lisansları. */}
            <Stack.Screen name="sikayetler" />
            <Stack.Screen name="sikayet-kaydi/[id]" />
            <Stack.Screen name="askidakiler" />
            <Stack.Screen name="lisanslar" />
            <Stack.Screen name="lisans" />
          </Stack.Protected>
          <Stack.Protected guard={branch === 'yasal-kabul'} redirectTo={branch}>
            <Stack.Screen name="yasal-kabul" options={{ gestureEnabled: false }} />
          </Stack.Protected>
          <Stack.Protected guard={branch === 'askida'} redirectTo={branch}>
            <Stack.Screen name="askida" options={{ gestureEnabled: false }} />
          </Stack.Protected>
          <Stack.Protected guard={branch === '(hesap)'} redirectTo={branch}>
            <Stack.Screen name="(hesap)" />
          </Stack.Protected>
        </Stack>
      </View>
      {gate.required ? (
        <View
          style={[StyleSheet.absoluteFill, { paddingTop: insets.top, backgroundColor: colors.bg }]}
        >
          <UpdateRequiredScreen
            currentVersion={APP_VERSION}
            minAppVersion={gate.minAppVersion}
            signedIn={signedIn}
            onUpdate={links ? () => void openStore(links) : null}
            onSignOut={actions.confirmSignOut}
            onDeleteAccount={actions.deleteAccount}
          />
        </View>
      ) : null}
      {launching && !gate.required ? <LaunchOverlay /> : null}
      {/* Y-07 ve Y-08 pencereleri: S-02 / S-05 / S-06 ve Y-01 "Çıkış yap" buradan açılır. */}
      {signedIn ? <SignOutDialogHost /> : null}
      {/* M-02 Engelle onayı ve "{ad} engellendi." bildirimi (P-04, P-22, M-01'den açılır). */}
      {signedIn ? <BlockDialogHost /> : null}
      <AccountDeletionHost />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
