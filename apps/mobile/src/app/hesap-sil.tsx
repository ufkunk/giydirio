// Y-08 Hesabımı sil, Y-01'den (yığın ekranı; form account/AccountDeletionView.tsx). Siliniyorken
// iOS kenardan kaydırma ve Android geri tuşu yok sayılır (yarıda kalmasın).
import { useNavigation, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { BackHandler } from 'react-native';
import { AccountDeletionView } from '../account/AccountDeletionView.tsx';
import { useMe } from '../api/me.ts';

export default function DeleteAccountScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  // İstisna cümlesindeki "(@kullanıcı_adı)" (gereksinim rev. 16.9.5) `me`'den gelir. Önbellekte yoksa
  // burada çekilir (sorgu açık); yanıt gelene kadar cümle adsız ama eksiksiz gösterilir, form
  // beklemez (silme `/me`'ye bağlı kalmasın). Kugisaki M6a K-b, test settings.test.tsx.
  const me = useMe(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    navigation.setOptions({ gestureEnabled: !busy });
    if (!busy) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => subscription.remove();
  }, [busy, navigation]);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/ayarlar');
  }, [router]);

  return (
    <AccountDeletionView
      mode="session"
      username={me.data?.username ?? null}
      onBack={leave}
      onBusyChange={setBusy}
    />
  );
}
