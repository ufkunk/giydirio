# Android Studio kurulumu ve emülatör (Giydirio, Android)

> Sahibi: Kinji Hakari (mobil). Plan A1, karar 59 (S-266: "Ben kurarım"). Durum
> (2026-12-25): Android Studio ekibin çalıştığı bilgisayarda **kurulu değil**, SDK yok. S-273'teki
> "kurdum" cevabı ve S-279'daki SDK yolu başka bir bilgisayara (kullanıcının kuzeninin) aittir
> (S-281, karar 65); burada kullanılmaz. Ekibin bilgisayarına kurulum **ertelendi, kullanıcı
> isteyince** yapılır (S-285, 2026-12-25: "Sonra"). Bölüm 1 **ekibin çalıştığı bilgisayarda**
> yapılır; o bitmeden bölüm 2 yapılamaz.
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

1. **SDK yolu:** `%LOCALAPPDATA%\Android\Sdk` var mı bakılır. Bu bilgisayarda oturumun
   `ANDROID_HOME` değeri zaten bu yoldur; varsayılan kurulumda ek ayar gerekmez. SDK başka yere
   kurulduysa o yol `ANDROID_HOME` olarak oturuma verilir.
   **Yazma izni:** SDK Platform 37, Build-Tools 37.0.0 ve NDK 27.1.12297006 yoksa ilk Gradle
   koşusu bunları SDK klasörünün **içine** indirir. Bu yüzden komutu çalıştıran Windows hesabının
   klasöre yazma izni olmalıdır (kendi profilindeki varsayılan yerde vardır) ve SDK lisansları
   kabul edilmiş olmalıdır (sihirbaz, bölüm 1 madde 4). İnmezse parçalar SDK Manager'dan eklenir
   (kullanıcıya sorularak); klasör izinleri değiştirilmez.
2. **JDK:** Android Studio'nun JBR'ı `JAVA_HOME` olarak kullanılır
   (`C:\Program Files\Android\Android Studio\jbr`). RN Gradle eklentisi `jvmToolchain(17)` ister;
   JDK 17 yoksa Gradle foojay ile indirir (`@react-native/gradle-plugin/settings.gradle.kts`).
3. **Emülatör var mı, çalışıyor mu** (iki ayrı liste):
   - `"$ANDROID_HOME/emulator/emulator" -list-avds` → **oluşturulmuş** emülatörlerin (AVD)
     adları; kapalı olanlar da görünür. Boşsa emülatör oluşturulmamıştır (bölüm 1 madde 5).
   - `"$ANDROID_HOME/platform-tools/adb" devices` → yalnız **şu an çalışan** emülatörler ve
     bağlı telefonlar; beklenen satır `emulator-5554  device`. Boş olması emülatörün olmadığını
     göstermez, kapalı olabilir: Device Manager'dan ▶ ile ya da
     `"$ANDROID_HOME/emulator/emulator" -avd <ad>` ile başlatılır.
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
  `npx expo run:android` bu klasörü bulamıyor ("ANDROID_HOME is set to a non-existing path"):
  bu bilgisayarda SDK kurulu değil (S-281).
  Lisans taraması da aynı nedenle Gradle'ın "SDK location not found" hatasında durdu; `:app`
  bağımlılıkları çözülemedi, `nativeLicenseData.json` hâlâ `"android": null`.
- Prebuild ve Gradle 9.4.1 bu bilgisayarda çalışıyor (Gradle eklentileri derlendi); kullanılan
  JDK'nın yolu ve sürümü ayrıca doğrulanmadı.
- Lisans betiği Windows'ta `gradlew.bat`'ı bulamıyordu; `.\gradlew.bat` ile düzeltildi.
- `expo prebuild` `package.json`'daki `android` / `ios` komutlarını `expo run:*` yapar; lisans
  betiği bu değişikliği geri alır (Ctrl+C ile kesilince de). Prebuild elle ya da
  `expo run:android` ile koşarsa bu değişiklik ayrıca geri alınmalıdır.
- **Lisans betiği koşarken `package.json` düzenlemeyin.** Betik, geçerli JSON olarak kaydedilmiş
  başka düzenlemeleri korumaya çalışır (dosya yeniden biçimlenebilir), ama dosyayı boş ya da
  yarım (geçersiz JSON) bulursa koşudan önceki içeriği geri yazar; o sıradaki düzenleme kaybolur.
  Prebuild de dosyayı kendisi yazdığı için aynı anda yapılan düzenlemeyi ezebilir.

**İkinci deneme (S-279 yolu) geçersiz:** komut izin istediği için başlamadı; verilen yol da başka
bir bilgisayara ait olduğundan yinelenmez (S-281, karar 65). `nativeLicenseData.json` hâlâ
`"android": null`; sıradaki deneme bu bilgisayara kurulumdan sonradır (ertelendi, S-285).

Ajanlar bu adımlarda program kurmaz, mağazaya ve hesaplara bağlanmaz, commit atmaz.

## 3. Bitince bize nasıl haber verirsin

Panelden veya Telegram'dan **"ekibin çalıştığı bilgisayara kurdum"** yazman yeterli. Varsa ekle:

- Seçtiğin sistem imajı API 36 değilse hangisi olduğu,
- SDK yeri varsayılandan farklıysa o yol,
- bir uyarı veya hata çıktıysa ekran görüntüsü.
