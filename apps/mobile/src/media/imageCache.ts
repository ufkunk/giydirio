// Görsel önbelleğinin (disk + bellek) temizleyicisi. Kök yerleşim (app/_layout.tsx) içe alır:
// görsel gösteren hiçbir ekran yüklenmeden (soğuk açılışta giriş, askı, yasal kabul) yapılan
// çıkış, hesap silme ve kullanıcı değişimi de önceki kullanıcının görsellerini siler (A18 K1).
import { Image } from 'expo-image';
import { registerUserDataCleaner } from '../session/userData.ts';

registerUserDataCleaner(async () => {
  await Promise.all([
    Image.clearDiskCache().catch(() => false),
    Image.clearMemoryCache().catch(() => false),
  ]);
});
