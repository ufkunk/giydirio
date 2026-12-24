# Google Play kapalı test kontrol listesi (Giydirio, Android)

> Sahibi: Kinji Hakari (mobil). Plan Y1c, mimari 8.3 (karar 19). Durum: hazırlık, 2026-12-17.
> Y1d (2026-12-17): Google ve Expo kuralları Mei Mei tarafından güncel belgelerden doğrulandı;
> kaynaklar ilgili maddelerde.
> **Mağazaya gönderim ⛔ kullanıcı onayıyla yapılır.** Bu listedeki hiçbir adım (Play Console
> hesabı, EAS'a yetki verme, AAB yükleme, test kullanıcısı davet etme, inceleme için gönderme)
> kullanıcı onayı olmadan yapılmaz. Ajanlar mağazaya bağlanmaz, imzalamaz, yüklemez.
> iOS / TestFlight bu listede yok: Apple üyeliği sonraya kaldı (S-255, karar 50). iOS için şimdilik
> yalnız gizlilik manifesti hazır (`app.json` → `expo.ios.privacyManifests`).

İşaretler: **[Kullanıcı]** kullanıcı adımı (hesap, yetki, ücret, onay), **[Doğrulandı 2026-12-17]**
Mei Mei'nin güncel Google/Expo belgesinden teyit ettiği bilgi (kaynak adresi yanında). Kurallar
değişebilir; gönderimden hemen önce kaynak sayfalara bir kez daha bakılır.

## 0. Ön koşullar (yayın öncesi açık işler)

- [ ] Alan adı alındı ve API yayında (mimari 8.6). `EXPO_PUBLIC_API_URL=https://<kombin-alan-adi>`
      EAS'ta **production** ortam değişkeni olarak tanımlı (`eas env:create`; gizli değil ama
      repoya yazılmaz, `eas.json` yalnız `"environment": "production"` der). **[Kullanıcı]**
- [ ] Gizlilik politikası ve KVKK metni tam (gizlilik beyanı Ç-1); yayın adresi
      `https://<kombin-alan-adi>/yasal/gizlilik` açılıyor.
- [ ] Web hesap silme sayfası açılıyor: `https://<kombin-alan-adi>/hesap/sil` (W-04).
- [ ] Sahibin yedek uyarısı (deploy.md A11) yayında.

## 1. Hesap ve EAS hazırlığı **[Kullanıcı]**

- [ ] Google Play geliştirici hesabı (kişisel; tek seferlik kayıt ücreti, [Ücret]) ve kimlik doğrulaması.
- [ ] Play Console'da uygulama kaydı: paket adı `com.giydirio.app` (sonradan değişmez).
- [ ] Expo hesabı, `eas init` ile proje bağlantısı (`app.json`'a `extra.eas.projectId` yazılır;
      gizli değil, commit edilebilir).
- [ ] Android yükleme anahtarı EAS'ta üretilir (`eas credentials`); yedeği kullanıcının şifre
      yöneticisinde (mimari 8.2). Play App Signing açık.
- [ ] Play hizmet hesabı (Google Cloud) oluşturulur, Play Console'da "Sürümler" izni verilir ve
      JSON anahtarı **EAS'a yüklenir** (EAS panelinden ya da `eas credentials --platform android`
      → Google Service Account). **[Kullanıcı]** Expo Submit bu anahtarı şart koşar ("Expo Submit
      requires a Google Service Account key"). `--non-interactive` gönderimde anahtar EAS'ta
      önceden atanmış olmalıdır. Anahtar dosyası repoya girmez: `eas.json`'da
      `serviceAccountKeyPath` yoktur (`test/storeRelease.test.ts` denetler); `.gitignore`
      `*service-account*.json` ve `.secrets/` dışlar.
- [ ] İlk AAB için **elle yükleme zorunlu değil**: uygulama Play Console'da oluşturulmuş ve hizmet
      hesabı anahtarı EAS'ta tanımlıysa ilk `eas submit` iç test kanalında ilk sürümü kendisi
      oluşturur ("If this is your app's first submission, the default `eas submit` command works
      out of the box and creates your app's first release on the internal testing track").
      Gönderim profillerimiz taslaktır (`releaseStatus: draft`; Expo: "Set `releaseStatus` to
      `draft` in the submission profile in eas.json"). İstenirse ilk AAB Play Console'a elle de
      yüklenebilir; bu bir seçenektir, şart değildir. Expo'nun belgesi ilk gönderimi iç test
      kanalı için anlatır; bu yüzden ilk gönderim `ic-test` profiliyle (`internal`) yapılır,
      kapalı test (`alpha`) gönderimleri ondan sonra. İlk gönderimin doğrudan `alpha`'ya
      yapılıp yapılamayacağı belgede yazmıyor, doğrulanamadı. **[Doğrulandı 2026-12-17]**
      Kaynak: https://docs.expo.dev/submit/android/

## 2. Derleme öncesi kapılar (her AAB için)

- [ ] **Lisans kapısı** (deploy.md 3.1 "Mağaza derlemesi öncesi kural"): aynı commit'te
      Actions → _Mobil lisanslar_ → `denetle` **yeşil** (`licenses:check` + `licenses:native:check`).
      Yeşil değilse AAB üretilmez ve yüklenmez.
- [ ] `npm run typecheck`, `npm run lint`, `npm test` yeşil.
- [ ] `app.json` `version` artırıldı (sürüm kodu EAS'ta otomatik artar: `appVersionSource: remote`,
      `autoIncrement: true`).
- [ ] Sunucudaki `KOMBIN_MIN_APP_VERSION` yeni sürümle uyumlu (mimari 8.7).

## 3. Derleme ve 16 KB denetimi

- [ ] Derleme: `eas build --platform android --profile kapali-test` (AAB; EAS bulutu, ücretsiz plan
      kotası, mimari 8.2). ⛔ **[Kullanıcı onayıyla]**
- [ ] AAB indirilir (`*.aab` `.gitignore`'da) ve **16 KB denetimi** koşar:
      `npm run check:16kb -w @kombin/mobile -- <indirilen.aab>` (göreli yol komutun yazıldığı
      klasöre göre) → `GEÇTİ` ve çıkış 0 olmalı.
      Betik her 64 bit `lib/<abi>/*.so` dosyasının bütün ELF LOAD segmentlerinin hizasının
      ≥ 16384 olduğunu denetler; uygun 64 bit kütüphane hiç yoksa da kalır. Tür içerikten
      anlaşılır; APK verilirse saklanan `.so`'ların zip hizasına da bakar.
      `UYGUN DEĞİL` çıkan kütüphane hangi pakettense o paket güncellenir; yüklenmez.
- [ ] Play Console → sürüm → "App bundle gezgini"nde 16 KB uyumluluk uyarısı yok (Google'ın kendi
      denetimi esastır; betik erken uyarıdır).
- [ ] Hedef SDK: React Native 0.88 (kurulu 0.88.2) varsayılanı `targetSdk = 36`, `compileSdk = 37`
      (`react-native/gradle/libs.versions.toml`; `test/storeRelease.test.ts` ≥ 36 denetler).
      Play şartı: 31 Ağustos 2026'dan itibaren yeni uygulamalar ve güncellemeler Android 16
      (API 36) veya üstünü hedeflemelidir ("Starting August 31, 2026 ... must target Android 16
      (API level 36) or higher"); mevcut uygulamaların yeni kullanıcılara görünür kalması için
      API 35 ("Existing apps must target Android 15 (API level 35) or higher to remain available
      to new users"). İki kaynak sayfada sonraki eşik yazmıyordu (2026-12-17).
      Varsayılan şartı karşıladığı için `expo-build-properties` ile ayrıca ayar gerekmez.
      Not: bu değer RN kataloğunun varsayılanıdır; AAB'deki gerçek `targetSdk` Expo prebuild
      şablonundan gelir ve ilk EAS derlemesinde aşağıdaki maddeyle doğrulanır.
      **[Doğrulandı 2026-12-17]**
      Kaynaklar: https://support.google.com/googleplay/android-developer/answer/11926878,
      https://developer.android.com/google/play/requirements/target-sdk
- [ ] İlk EAS derlemesinden sonra: AAB'deki `targetSdk` ≥ 36 (Play Console → App bundle explorer
      ya da `aapt2 dump badging`; `aapt2` APK okur, AAB için eşdeğeri
      `bundletool dump manifest --bundle <indirilen.aab>`). 36'nın altındaysa `expo-build-properties` ile
      `android.targetSdkVersion` ayarlanır ve yüklenmez.

Not (16 KB desteği, yerelde doğrulanamadı): RN 0.88'in Gradle eklentisi uygulamanın CMake
derlemesine `-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON` ekler, ReactAndroid ve Hermes da aynı
bayrakla derlenir (NDK 27.1). Expo modüllerinin ve üçüncü taraf paketlerin (react-native-screens,
react-native-svg, expo-image vb.) `.so` çıktıları gerçek AAB'de bu betikle görülecek. Yerelde
Android SDK yok (S-257), ilk gerçek denetim ilk EAS derlemesinde.

## 4. Play Console içerik formları **[Kullanıcı]**

- [ ] **Veri güvenliği** formu: `docs/kombin/magaza-gizlilik-beyani.md` bölüm 1 (Tomodachi
      deposunda). Önce bölüm 1.5'teki doğrulamalar (Mei Mei) tamamlanır.
- [ ] **Uygulama erişimi**: deneme hesabı ve inceleyici talimatı (bölüm 5 aşağıda).
- [ ] **Hedef kitle ve içerik**: 16 yaş ve üzeri (KOMBIN-YASAL-03).
- [ ] **Reklamlar**: reklam yok. **İçerik derecelendirmesi** anketi. **Haber uygulaması**: hayır.
- [ ] Hesap silme bağlantısı: `https://<kombin-alan-adi>/hesap/sil`.
- [ ] Gizlilik politikası adresi: `https://<kombin-alan-adi>/yasal/gizlilik`.
- [ ] Mağaza kaydı: kısa/uzun açıklama, simge, ekran görüntüleri (Panda'nın onaylı görselleri;
      başka uygulamanın görsel kimliği kullanılmaz).

## 5. Deneme hesabı ve inceleyici notu

- [ ] Sunucuda `create-review-account` bir kez çalıştırılır (api-contract 19.1, karar 49;
      ⛔ sunucu komutu kullanıcı onayıyla, Megumi). Kullanıcı adı/şifre hiçbir belgeye yazılmaz,
      yalnız Play Console "Uygulama erişimi" alanına girilir.
- [ ] İnceleyici talimatı: gizlilik beyanı bölüm 5'teki Türkçe/İngilizce metin.
- [ ] Gönderimden önce moderatörlere haber verilir: inceleyicinin şikayeti gerçek moderasyon kaydı
      açar (K8b).

## 6. Kapalı test

- [ ] Kapalı test kanalı (Play API adı `alpha`) ve test kullanıcısı listesi (e-posta veya Google
      grubu) oluşturulur. **[Kullanıcı]**
- [ ] **13 Kasım 2023'ten sonra açılmış kişisel geliştirici hesaplarında üretime başvurmadan önce
      kapalı test zorunludur: en az 12 test kullanıcısı en az 14 gün kesintisiz katılımda
      (opted in) kalmalıdır** ("personal developer accounts created after November 13, 2023 ...
      must run a closed test for their app with a minimum of 12 testers who have been opted in
      continuously for at least 14 days"). **[Doğrulandı 2026-12-17]** Sayılan, teste
      **katılmış** (opt-in) kullanıcıdır; 14 günden önce ayrılan sayılmaz. Davet edilip
      katılmayan kişinin sayılmadığını sayfa **açıkça söylemiyor**; sayfa her yerde "opted in"
      der, bu yüzden esas katılımdır (davet tek başına yeterli sayılmaz). Bu ayrıntı açık
      metinle doğrulanamadı. Kaynak:
      https://support.google.com/googleplay/android-developer/answer/14151465
- [ ] Gönderim: `eas submit --platform android --profile kapali-test` → `alpha` kanalına
      **taslak** (`releaseStatus: draft`). Yayına alma (rollout) Play Console'da kullanıcı onayıyla
      elle yapılır. ⛔
- [ ] Hızlı deneme için `ic-test` profili (`internal` kanal, taslak). İç test isteğe bağlıdır ve
      12/14 şartını karşılamaz: üretim başvurusu için kapalı test gerekir ("You must run a closed
      test before applying to publish your app to production"; "Internal testing is optional, but
      recommended"). **[Doğrulandı 2026-12-17]** Kaynak: answer/14151465 (yukarıda).
- [ ] 14 gün sonunda Play Console → "Üretime erişim başvurusu" (test sürecine dair sorular). ⛔
      İnceleme genelde 7 gün veya daha kısa sürer (review usually takes "seven days or less").
      **[Doğrulandı 2026-12-17]** Kaynak:
      https://support.google.com/googleplay/android-developer/answer/14151465
- [ ] Üretim: `eas submit --platform android --profile production` (taslak) ve Play Console'dan
      kademeli yayın. ⛔

## 7. iOS (sonra, S-255)

- Gizlilik manifesti hazır: `app.json` → `expo.ios.privacyManifests` (beyan bölüm 3;
  `test/privacyManifest.test.ts` beyanla ve bağımlılık manifestleriyle tutarlılığı denetler).
- İlk EAS iOS derlemesinde doğrulanacak: birleşmiş `PrivacyInfo.xcprivacy` pakette, Xcode
  "Privacy Report"ta SDWebImage (expo-image) dahil bütün pod manifestleri görünüyor.
- iOS lisans kapısı henüz yok (deploy.md 3.1, A16); TestFlight derlemesi ondan önce yapılmaz.
