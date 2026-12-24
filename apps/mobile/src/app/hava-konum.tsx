// Y-04 Hava ve konum (g6-ayarlar-3; akis.md Y-04, 6/17; KOMBIN-YASAL-02, HAVA-02; sözleşme 6.5, 6.6).
// - "Konumumu kullan" anahtarı uygulamanın konum rızasıdır (`me.locationConsent.status`), telefonun
//   izni değil. Kapatınca onaysız 6.6 `WITHDRAWN`; konum bir daha istenmez, kayıtlı şehir kullanılır.
//   Açınca anahtar hemen açılmaz: K-01 rıza ekranı (`konum-rizasi`) açılır; "Konumumu kullan"
//   denirse `GRANTED` yazılır ve anahtar açık döner.
// - Kaydedilirken satırda "Kaydediliyor" + dönen gösterge. Bağlantı yoksa anahtar eski konumunda
//   kalır, kutu + "Tekrar dene".
// - Rıza var ama telefonun izni kapalı: üstte uyarı + "Ayarları aç" (telefonun uygulama ayarları);
//   izin uygulama öne gelince yeniden okunur.
// - Kayıtlı şehir: "Değiştir" → K-02 (kalıcı kaydeder), "Sil" onaysız 6.5 `cityId: null` + kısa
//   bildirim "Kayıtlı şehir silindi."; şehir yoksa "Kayıtlı şehir yok" + "Şehir seç".
import type { MetaResponse } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, NetworkError } from '../api/errors.ts';
import { useMe } from '../api/me.ts';
import { META_QUERY_KEY, fetchMeta, useMeta } from '../api/meta.ts';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { Toast, useToast } from '../components/Toast.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { putLocationConsent, updatePreferences } from '../outfit/api.ts';
import { cityName } from '../outfit/citySearch.ts';
import { useLocationPermission } from '../outfit/location.ts';
import { LOCATION_CONSENT_TEXT_VERSION } from '../outfit/plan.ts';
import { SectionHeader, SettingGroup } from '../settings/SettingRow.tsx';
import { SETTINGS_TEXTS as T } from '../settings/texts.ts';
import { useSinglePush } from '../settings/useSinglePush.ts';
import { useTheme } from '../theme/theme.ts';
import { sizes, spacing, typography } from '../theme/tokens.ts';
import { errorText } from '../wardrobe/errorText.ts';

type Pending = 'consent' | 'city' | null;
type Failure = { action: 'consent' | 'city'; network: boolean; text: string } | null;

export default function WeatherSettingsScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const client = useQueryClient();
  const insets = useSafeAreaInsets();
  const me = useMe(true);
  // Güncel rıza metni sürümü (6.6) ve `minAppVersion` uygulaması için.
  useMeta();
  const { permission } = useLocationPermission();
  const { message: toast, show: showToast, hide: hideToast } = useToast();
  const [pending, setPendingState] = useState<Pending>(null);
  const [failure, setFailure] = useState<Failure>(null);
  const push = useSinglePush();
  // Kugisaki M6a K-a: kilit durumda değil eşzamanlı ref'te; aynı çizimdeki iki dokunuş tek istek.
  const pendingRef = useRef<Pending>(null);
  const setPending = useCallback((value: Pending) => {
    pendingRef.current = value;
    setPendingState(value);
  }, []);

  const consentOn = me.data?.locationConsent?.status === 'GRANTED';
  const cityId = me.data?.preferences?.cityId ?? null;
  const city = cityName(cityId);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/ayarlar');
  }, [router]);

  // Sözleşme 6.6 (rev. 1.12.7): `WITHDRAWN` 409'u (gönderilen sürüm güncelden büyük) sonrası
  // `/meta` yeniden çekilir; geri alma yalnız kişinin dokunuşuyla, güncel sürümle yinelenir.
  // `true` iken önbellekteki sürüm 409 almış eski sürümdür; o sürümle istek gönderilmez.
  const metaRefreshNeeded = useRef(false);
  // TanStack'in yeniden deneyicisi bağlantısızken duraklar (Kugisaki M7 Ö-1); `/meta` doğrudan
  // `fetchMeta` ile çekilir: kendi süre sınırı (10 sn) var, bağlantı yoksa hemen NetworkError.
  const refreshMeta = useCallback(async () => {
    const fresh = await fetchMeta();
    client.setQueryData(META_QUERY_KEY, fresh);
    metaRefreshNeeded.current = false;
  }, [client]);

  const withdraw = useCallback(async () => {
    if (pendingRef.current) return;
    setFailure(null);
    setPending('consent');
    try {
      // 409 sonrası arka plan yenilemesi henüz bitmediyse (veya başarısızsa) önce o yapılır.
      if (metaRefreshNeeded.current) await refreshMeta();
      // Sürüm dokunuş anında önbellekten okunur.
      const version =
        client.getQueryData<MetaResponse>(META_QUERY_KEY)?.locationConsentTextVersion ??
        LOCATION_CONSENT_TEXT_VERSION;
      await putLocationConsent(client, 'WITHDRAWN', version);
    } catch (error) {
      // Kutu ve "Tekrar dene" hemen görünür; `/meta` arka planda yenilenir. Kendiliğinden
      // yineleme yok.
      if (error instanceof ApiError && error.code === 'LEGAL_VERSION_MISMATCH') {
        metaRefreshNeeded.current = true;
        void refreshMeta().catch(() => undefined);
      }
      setFailure({
        action: 'consent',
        network: error instanceof NetworkError,
        text: errorText(error),
      });
    } finally {
      setPending(null);
    }
  }, [setPending, client, refreshMeta]);

  const removeCity = useCallback(async () => {
    if (pendingRef.current) return;
    setFailure(null);
    setPending('city');
    try {
      await updatePreferences(client, { cityId: null });
      showToast(T.cityDeleted);
    } catch (error) {
      setFailure({
        action: 'city',
        network: error instanceof NetworkError,
        text: errorText(error),
      });
    } finally {
      setPending(null);
    }
  }, [setPending, client, showToast]);

  const onToggle = (next: boolean) => {
    if (pendingRef.current) return;
    if (next) {
      setFailure(null);
      push('/konum-rizasi');
    } else {
      void withdraw();
    }
  };

  const retry = () => {
    if (failure?.action === 'consent') void withdraw();
    else if (failure?.action === 'city') void removeCity();
  };

  const pickCity = () => push({ pathname: '/sehir-sec', params: { ayar: '1' } });

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]} testID="screen-weather-settings">
      <TopBar title={T.weatherTitle} onBack={leave} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}>
        {consentOn && permission === 'denied' ? (
          <View style={styles.pad}>
            <MessageBox
              kind="warn"
              icon="uyari"
              text={T.permissionOff}
              testID="weather-permission-off"
            >
              <Button
                label={T.openPhoneSettings}
                variant="secondary"
                small
                onPress={() => void Linking.openSettings().catch(() => undefined)}
                testID="weather-open-settings"
              />
            </MessageBox>
          </View>
        ) : null}
        {failure ? (
          <View style={styles.pad}>
            <MessageBox
              kind="err"
              icon={failure.network ? 'baglantiyok' : 'uyari'}
              text={failure.text}
              testID="weather-error"
            >
              <Button
                label={T.retry}
                variant="secondary"
                small
                icon="yenile"
                onPress={retry}
                testID="weather-retry"
              />
            </MessageBox>
          </View>
        ) : null}

        <SectionHeader title={T.sectionLocation} />
        <SettingGroup>
          <View style={styles.row}>
            <Icon name="konum" color={colors.textMuted} size={sizes.icon} />
            <View style={styles.grow}>
              <Text style={[styles.body, { color: colors.text }]}>{T.useLocation}</Text>
              <Text style={[styles.small, { color: colors.textMuted }]} testID="consent-state">
                {pending === 'consent' ? T.saving : consentOn ? T.on : T.off}
              </Text>
            </View>
            {pending === 'consent' ? (
              <ActivityIndicator color={colors.primary} testID="consent-saving" />
            ) : (
              <Switch
                testID="consent-switch"
                accessibilityLabel={T.useLocation}
                value={consentOn}
                disabled={pending !== null || !me.data}
                onValueChange={onToggle}
                trackColor={{ false: colors.surface3, true: colors.primary }}
                thumbColor={colors.surface}
                ios_backgroundColor={colors.surface3}
              />
            )}
          </View>
        </SettingGroup>
        <Text style={[styles.help, { color: colors.textMuted }]}>
          {T.locationHelp}
          {consentOn ? '' : T.locationHelpOff}
        </Text>

        <SectionHeader title={T.sectionCity} />
        <SettingGroup>
          <View style={[styles.row, styles.cityRow]}>
            <Icon name="konum" color={colors.textMuted} size={sizes.icon} />
            <Text
              style={[styles.body, styles.grow, { color: city ? colors.text : colors.textMuted }]}
              testID="saved-city"
            >
              {city ?? T.noCity}
            </Text>
            {pending === 'city' ? (
              <ActivityIndicator color={colors.primary} testID="city-saving" />
            ) : city ? (
              <>
                <Button
                  label={T.changeCity}
                  variant="text"
                  onPress={pickCity}
                  testID="city-change"
                />
                <Button
                  label={T.deleteCity}
                  variant="textDanger"
                  onPress={() => void removeCity()}
                  testID="city-delete"
                />
              </>
            ) : (
              <Button label={T.pickCity} variant="text" onPress={pickCity} testID="city-pick" />
            )}
          </View>
        </SettingGroup>
        <Text style={[styles.help, { color: colors.textMuted }]}>{T.cityHelp}</Text>
      </ScrollView>
      <Toast message={toast} onHide={hideToast} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  pad: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRow,
    paddingVertical: 6,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
  },
  cityRow: { paddingRight: spacing.sm, flexWrap: 'wrap' },
  grow: { flex: 1 },
  body: { ...typography.body },
  small: { ...typography.small },
  help: { ...typography.caption, paddingHorizontal: spacing.lg, marginTop: spacing.sm },
});
