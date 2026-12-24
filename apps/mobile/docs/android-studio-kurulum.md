# Android Studio kurulumu ve emülatör (Giydirio, Android)

> Sahibi: Kinji Hakari (mobil). Plan A1, karar 59 (S-266: "Ben kurarım"). Durum
> (2026-12-23): kullanıcı "kurdum" dedi (S-273) ve SDK yerini yazdı (S-279):
> `C:\Users\<kullanıcı>\AppData\Local\Android\Sdk`. Bu yol, ekibin çalıştığı Windows hesabında
> değil, başka bir Windows hesabındadır; ekibin hesabından açılabildiği **doğrulanmadı** (deneme
> komutu izin bekliyor, bölüm 2 sonu). Bölüm 1 madde 5 (emülatör oluşturma) için kullanıcıdan bilgi yok. Bölüm 2'nin
> 3-6. maddeleri henüz yapılamadı.
> Bu belge yalnız bilgisayarda deneme ortamı içindir. Mağaza, imza ve yükleme adımları
> [play-kapali-test.md](play-kapali-test.md) içindedir; bu kurulum onların hiçbirini yapmaz.

## 1. Senin adımların (yaklaşık 1 saat, çoğu indirme beklemesi)

Hiçbir yerde şifre, hesap veya kart bilgisi istenmez. Biri isterse durup bize yaz.

1. **Yer aç:** C: sürücüsünde en az **30 GB** boş yer olsun (program + Android dosyaları +
   emülatör).
2. **İndir:** <https://developer.android.com/studio> → "Download Android Studio" → lisans
   kutusunu işaretle → indir (Windows, `.exe`).
3. **Kur:** İndirilen dosyayı aç, her ekranda **varsayılanı bırak** ve "Next" / "Install" de.
   Kurulum yerini değiştirme. Sonunda "Finish".
4. **İlk açılış sihirbazı:**
   1. "Import settings" sorulursa "Do not import settings".
   2. Kullanım verisi paylaşımı sorulursa istediğini seç (bizim için fark etmez).
   3. Gemini veya Google hesabıyla giriş önerilirse **atla / Skip** (ekranlar sürüme göre
      değişebilir; hesap girmen gerekmez).
   4. Kurulum türü: **Standard**.
   5. Tema: istediğin.
   6. "License Agreement" ekranında soldaki **her** lisansı tek tek seçip **Accept** de
      (birini atlarsan "Finish" açılmaz).
   7. **Finish** → dosyalar iner (uzun sürebilir), sonra "Finish" ile kapat.
5. **Emülatör (sanal telefon) oluştur:**
   1. Karşılama ekranında "More Actions" → **Virtual Device Manager** (proje açıksa:
      sağ kenardaki telefon simgesi "Device Manager").
   2. **+** (Create Virtual Device) → Phone → **Medium Phone** (yoksa **Pixel 7**) → Next.
   3. Sistem imajı: **API 36 "Baklava" (Android 16)**, adında **Google Play** geçeni seç.
      - Bilgisayarın Intel/AMD ise **x86_64**, Snapdragon (ARM) ise **arm64-v8a** olanı.
      - Yanında indirme oku varsa ona bas, lisansı kabul et, inmesini bekle.
      - API 36 listede yoksa en yüksek "Google Play" imajını seç ve bize hangisi olduğunu yaz.
   4. Next → ad olduğu gibi kalsın → **Finish**.
   5. Listede emülatörün yanındaki **▶** ile bir kez başlat. Ana ekran açılırsa tamamdır,
      kapatabilirsin.
6. **SDK yerini kontrol et (değiştirme):** Android Studio → Settings (karşılama ekranında
   "Customize" → "All settings") → Languages & Frameworks → **Android SDK** → en üstteki
   "Android SDK Location". Varsayılan şudur: `C:\Users\<adın>\AppData\Local\Android\Sdk`.
   Farklıysa bize o satırı yaz. **ANDROID_HOME ortam değişkenini senin ayarlaman gerekmez**;
   gerekirse ekip ayarlar.

**Bilgisayar yavaşsa (8 GB RAM veya daha az):**

- Emülatör çalışırken tarayıcı sekmelerini ve diğer programları kapat.
- Device Manager → emülatörün yanındaki kalem (Edit) → "Show Advanced Settings" → RAM'i
  **2048 MB** yap. Bize yaz; ayarı birlikte düşürürüz.
- "Hızlandırma (acceleration / hypervisor) yok" gibi bir uyarı çıkarsa BIOS'a girme, ayar
  değiştirme; uyarının ekran görüntüsünü gönder.
- Emülatör hiç açılmazsa sorun değil, bize yaz: telefonla deneme ayrıca sorulur (karar 59).
  Süre ölçümü (KOMBIN-NFR-03) zaten yalnız orta seviye gerçek Android telefonda geçerlidir
  (mimari 6.7); telefona APK kurulması ölçüm zamanı gelince ekip tarafından ayrıca sorulur.
- Bilgisayarın Snapdragon (ARM) işlemcili Windows ise emülatör desteği sınırlı olabilir;
  emülatör açılmazsa uğraşma, bize yaz.

## 2. Kurulum bitince ekibin yapacakları (Kinji Hakari)

Neden bu imaj: proje `targetSdk = 36`, `compileSdk = 37`, `minSdk = 24` kullanır
(`node_modules/react-native/gradle/libs.versions.toml`, RN 0.88.2; Expo modülleri de 36/24,
`expo-modules-core/android/ExpoModulesCorePlugin.gradle`). Play şartı API 36 (Android 16)
([play-kapali-test.md](play-kapali-test.md) bölüm 3, `test/storeRelease.test.ts`). Emülatör
hedefle aynı sürümde çalışır. **Google Play** imajı, `expo-location` Google Play Hizmetleri
(`play-services-location`) ile çalıştığı için gerekir.

1. **SDK yolu:** `%LOCALAPPDATA%\Android\Sdk` var mı; yoksa kullanıcının yazdığı yol
   `ANDROID_HOME` olarak oturuma verilir. Expo CLI varsayılan yolu kendisi bulur; Gradle'ı
   doğrudan çağıran lisans betiği için `ANDROID_HOME` verilir. S-279 yolu varsayılandan farklı
   (başka Windows hesabının profili) olduğu için iki komutta da verilir; önceki denemede oturumun
   `ANDROID_HOME` değeri, ekibin çalıştığı Windows hesabının var olmayan yoluydu. SDK Platform 37, Build-Tools
   37.0.0 ve NDK 27.1.12297006 yoksa ilk Gradle koşusu indirir (lisanslar sihirbazda kabul
   edildi); inmezse SDK Manager'dan eklenir (kullanıcıya sorularak).
2. **JDK:** Android Studio'nun JBR'ı `JAVA_HOME` olarak kullanılır
   (`C:\Program Files\Android\Android Studio\jbr`). RN Gradle eklentisi `jvmToolchain(17)` ister;
   JDK 17 yoksa Gradle foojay ile indirir (`@react-native/gradle-plugin/settings.gradle.kts`).
3. **Cihaz görünüyor mu:** emülatör açıkken `"$ANDROID_HOME/platform-tools/adb" devices` →
   `emulator-5554  device` satırı. Emülatör (AVD) varsayılan olarak onu oluşturan Windows
   kullanıcısının `.android\avd` klasöründedir; başka Windows hesabında oluşturulan
   emülatörün, ekibin çalıştığı Windows hesabının listesinde kendiliğinden görünmesi beklenmez.
4. **M1 açılış denemesi (geliştirme derlemesi):** `kombin/apps/mobile` içinde
   `npx expo run:android`. Yerel API (`http://localhost:3100`, `src/config.ts`) için
   `adb reverse tcp:3100 tcp:3100` ya da `EXPO_PUBLIC_API_URL=http://10.0.2.2:3100`.
   Release/üretim paketi https adres ister, bilerek çöker; bu deneme debug ile yapılır.
   Oluşan `android/` klasörü `.gitignore`'dadır. **Uyarı:** bu komut prebuild koşturursa
   `package.json`'daki `android` / `ios` komutlarını `expo run:*` yapar ve geri almaz; koşudan
   sonra iki satır elle `expo start --android` / `expo start --ios` yapılır. Bakılacaklar: açılış, giriş, açık/koyu tema,
   kamera/galeri/konum izin metinleri, TalkBack ile birkaç ekran (S-257'de bekleyen notlar).
5. **Y1c gerçek lisans taraması:** `kombin/` kökünden `npm run licenses:native -w @kombin/mobile`
   (expo prebuild ve Gradle `releaseRuntimeClasspath`) → `src/licenses/nativeLicenseData.json`
   (`docs/kombin/deploy.md` 3.1, Tomodachi deposunda). Sonra `licenses:native:check` yeşil
   olmalı. Yerel koşu depodaki `src/licenses/nativeLicenseData.json` dosyasını değiştirir;
   CI'ın ürettiği dosyayla fark çıkarsa CI'ın ürettiği esas alınır (`docs/kombin/deploy.md` 3.1,
   "nativeLicenseData.json'un ilk üretimi" sonundaki yerel koşu notu; Tomodachi deposunda). Bu yerel ön koşudur; mağaza öncesi kapı yine GitHub Actions'taki _Mobil lisanslar_
   → `denetle`.
6. **M1b MagicTouch ölçümü:** emülatörde yalnız **kalite** (16/20 ölçütü) ve modelin
   çalışıp çalışmadığı denenir. **Süre** ölçümü (KOMBIN-NFR-03) emülatörde geçerli sayılmaz,
   orta seviye gerçek Android telefon ister (mimari 6.7 "Ölçüm planı" 1, 5). Ölçüm ayrıca
   **~20 kıyafet fotoğrafı** kullanıcı adımını bekler; o istek ayrıca gelir.

**2026-12-23 denemesinde öğrenilenler:**

- `ANDROID_HOME` oturumda zaten `$env:LOCALAPPDATA\Android\Sdk` klasörüne ayarlı, ama
  `npx expo run:android` bu klasörü bulamıyor ("ANDROID_HOME is set to a non-existing path").
  Lisans taraması da aynı nedenle Gradle'ın "SDK location not found" hatasında durdu; `:app`
  bağımlılıkları çözülemedi, `nativeLicenseData.json` hâlâ `"android": null`.
- Prebuild ve Gradle 9.4.1 bu bilgisayarda çalışıyor (Gradle eklentileri derlendi); kullanılan
  JDK'nın yolu ve sürümü ayrıca doğrulanmadı.
- Lisans betiği Windows'ta `gradlew.bat`'ı bulamıyordu; `.\gradlew.bat` ile düzeltildi.
- `expo prebuild` `package.json`'daki `android` / `ios` komutlarını `expo run:*` yapar; lisans
  betiği yalnız bu değişikliği geri alır (Ctrl+C ile kesilince de; koşu sırasında dosyada yapılan
  başka düzenlemeler korunur). Prebuild elle ya da `expo run:android` ile koşarsa bu değişiklik
  ayrıca geri alınmalıdır.

**2026-12-23, S-279 yoluyla ikinci deneme:**

- `ANDROID_HOME` ve `ANDROID_SDK_ROOT` S-279 yoluyla verilen `npx expo run:android`
  **başlamadı**: Claude Code komut için izin istedi ("requires approval"). Expo ve Gradle
  çalışmadığı için yolun varlığı, erişim, emülatör, JDK ve SDK parçaları hakkında yeni bilgi yok.
  `licenses:native` aynı yolu gerektirdiği için koşulmadı; `nativeLicenseData.json` hâlâ
  `"android": null`.
- Beklenen risk (gözlenmedi): Windows'ta bir kullanıcının `AppData` klasörü genellikle başka
  standart kullanıcıya kapalıdır. İzin verildikten sonra erişim hatası çıkarsa klasör izinleri
  değiştirilmez; SDK'nın ve emülatörün ekibin çalıştığı Windows hesabında kurulması istenir.

Ajanlar bu adımlarda program kurmaz, mağazaya ve hesaplara bağlanmaz, commit atmaz.

## 3. Bitince bize nasıl haber verirsin

Panelden veya Telegram'dan **"kurdum"** yazman yeterli. Varsa ekle:

- Seçtiğin sistem imajı API 36 değilse hangisi olduğu,
- SDK yeri varsayılandan farklıysa o yol,
- bir uyarı veya hata çıktıysa ekran görüntüsü.
