# @kombin/mobile

Giydirio telefon uygulaması (Expo SDK 58, React Native 0.88, `expo-router`). Mimari: `docs/kombin/architecture.md` bölüm 8; tasarım: `docs/tasarim/kombin/` (Tomodachi çalışma alanında).

## Komutlar

| Komut                                                 | Ne yapar                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------- |
| `npm start -w @kombin/mobile`                         | Metro geliştirme sunucusu                                           |
| `npm run export:android -w @kombin/mobile`            | Android JS paketini `dist/`e derler (cihazsız derleme denetimi)     |
| `npm run typecheck -w @kombin/mobile`                 | `tsc` (uygulama + testler)                                          |
| `npm run lint -w @kombin/mobile`                      | ESLint (kök kurallar + React kancaları)                             |
| `npm test -w @kombin/mobile`                          | Jest + React Native Testing Library                                 |
| `npm run check:16kb -w @kombin/mobile -- <dosya.aab>` | AAB/APK içindeki `.so` dosyalarının 16 KB sayfa hizası (mimari 8.3) |

Derleme ayarları `env.example`'da (kopyası `.env`, repoya girmez). Gizli bilgi yoktur; imza ve mağaza bilgileri EAS'ta durur.
`check:16kb` dosya yolunu komutun yazıldığı klasöre göre çözer (`npm` `INIT_CWD`; betik doğrudan `node` ile çağrılırsa çalışma klasörü): `kombin/` içinde `npm run check:16kb -w @kombin/mobile -- ./indirilen.aab` `kombin/indirilen.aab`'ı okur. Tür uzantıdan değil içerikten anlaşılır (AAB/APK değilse çıkış 2).
Mağaza derlemesi ve Play kapalı test adımları: `docs/play-kapali-test.md` (gönderim kullanıcı onayıyla).

## Yapı (M1 iskeleti)

| Yer               | İçerik                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| `src/app/`        | Rotalar: kök yerleşim (açılış S-01, "Güncelle" S-02, "Bağlantı yok" şeridi S-03), `(tabs)/` 5 alt sekme (yer tutucu) |
| `src/theme/`      | G1 belirteçleri (açık/koyu; `tokenlar.mjs` ile birebir, test denetler)                                               |
| `src/components/` | Simge, logo, düğme, şerit, sekme çubuğu, açılış                                                                      |
| `src/api/`        | Oturumlu istemci (`X-App-Version`, `401`, `426`), `GET /meta`, sürüm kapısı, çıkış                                   |
| `src/errors/`     | Jetonsuz hata gönderici (`POST /client-errors`) ve maskeleme                                                         |
| `src/session/`    | Güvenli depo (jeton, önbellek sahibi, kurulum kimliği), oturum durumu, kullanıcıya bağlı önbellek temizliği          |
| `src/query/`      | TanStack Query istemcisi ve kalıcı önbellek (AsyncStorage; jeton girmez)                                             |
| `src/network/`    | Bağlantı durumu (`expo-network` → `onlineManager`)                                                                   |
