// Hesap yığını (akis.md bölüm 2): alt sekme yok. Giriş (H-01) ⇄ Kayıt (H-02) → Doğrulama (H-03);
// Giriş → Kodu yeniden gönder (H-04) → H-03; Giriş → Şifremi unuttum (H-05) → Kod + yeni şifre
// (H-06) → Giriş. Kök H-01'dir; Android geri tuşu H-01'de uygulamayı kapatır, iOS'ta kenardan
// kaydırma geri gider (yığının kendi davranışı).
import { Stack } from 'expo-router';
import { useTheme } from '../../theme/theme.ts';

export const unstable_settings = { initialRouteName: 'giris' };

export default function AccountLayout() {
  const { colors } = useTheme();
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }} />
  );
}
