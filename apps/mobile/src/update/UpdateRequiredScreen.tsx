// S-02 "Güncelle" (g2-hesap-8; onaylı G2). Sürüm eski (`426` veya `meta.minAppVersion`). Başka
// hiçbir ekran açılmaz; Android geri tuşu uygulamayı kapatır (yığında başka ekran yok).
// Tek birincil düğme "Güncelle" mağaza sayfasını açar. Eski sürümde de çalışan iki metin düğmesi
// (mağaza şartı, sözleşme 1.3): "Çıkış yap" (yalnız oturum varken) ve "Hesabımı sil".
// "Güncelle" düğme adı ve sürüm satırı Y1j ile onaylıdır.
import { useEffect } from 'react';
import { BackHandler, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon } from '../components/Brand.tsx';
import { Button } from '../components/Button.tsx';
import { useTheme } from '../theme/theme.ts';
import { spacing, typography } from '../theme/tokens.ts';

export const UPDATE_TITLE = 'Uygulamanın yeni sürümünü yükle.';
// "Çıkış yap" Y-07, "Hesabımı sil" Y-08 penceresini açar (account/accountActions.ts).
const APP_ICON_SIZE = 96;

export function versionLine(current: string, minimum: string | null): string {
  return minimum ? `Sürüm ${current} · Gereken en düşük sürüm ${minimum}` : `Sürüm ${current}`;
}

export interface UpdateRequiredScreenProps {
  currentVersion: string;
  minAppVersion: string | null;
  signedIn: boolean;
  /** `null`: mağaza adresi henüz yok (iOS App Store kaydı öncesi); düğme pasif. */
  onUpdate: (() => void) | null;
  onSignOut: () => void;
  onDeleteAccount: () => void;
}

export function UpdateRequiredScreen({
  currentVersion,
  minAppVersion,
  signedIn,
  onUpdate,
  onSignOut,
  onDeleteAccount,
}: UpdateRequiredScreenProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  // Android geri tuşu: altta açık sekmelere dönülmez, uygulama kapanır (maket notu).
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      BackHandler.exitApp();
      return true;
    });
    return () => subscription.remove();
  }, []);

  return (
    <View testID="update-required" style={[styles.screen, { backgroundColor: colors.bg }]}>
      <View style={styles.center}>
        <AppIcon size={APP_ICON_SIZE} />
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
          {UPDATE_TITLE}
        </Text>
        <Text style={[styles.version, { color: colors.textMuted }]}>
          {versionLine(currentVersion, minAppVersion)}
        </Text>
      </View>
      <View style={[styles.actions, { paddingBottom: insets.bottom + spacing.lg }]}>
        <Button
          testID="update-button"
          label="Güncelle"
          icon="yukle"
          onPress={onUpdate ?? (() => undefined)}
          disabled={onUpdate === null}
        />
        <View style={styles.row}>
          {signedIn ? (
            <Button
              testID="update-sign-out"
              label="Çıkış yap"
              icon="cikis"
              variant="text"
              onPress={onSignOut}
            />
          ) : null}
          <Button
            testID="update-delete-account"
            label="Hesabımı sil"
            icon="sil"
            variant="textDanger"
            onPress={onDeleteAccount}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.lg,
  },
  title: { ...typography.h2, textAlign: 'center' },
  version: { ...typography.small, textAlign: 'center' },
  actions: {
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: spacing.sm,
  },
});
