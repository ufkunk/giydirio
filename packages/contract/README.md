# @kombin/contract

Giydirio API sözleşmesinin (`docs/kombin/api-contract.md`, Tomodachi çalışma alanında) zod şemaları, ortak tipleri ve sabitleri. API (`apps/api`) ve mobil uygulama (`apps/mobile`) aynı şemaları kullanır; sözleşme değişirse önce belge, sonra bu paket değişir.

Paket hem Node'da hem React Native'de çalışır: `src/` altında Node modülü (`node:*`) kullanılamaz (ESLint kuralı), `tsconfig.json` `types: []` ve DOM'suz `lib` ile derlenir.

## İçerik (K1)

| Dosya                             | İçerik                                                                                                                                                                                             | Sözleşme                                                    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `src/enums.ts`                    | Rol, kategori, renk listesi (14), mevsim, aktiviteler (6), işleme/temizleme durumu, görünüm, yasal belgeler, konum rızası, ilişki, görünürlük; Türkçe etiketler                                    | 1.6, 2; requirements KOMBIN-GARDIROP-02, KOMBIN-AKTIVITE-01 |
| `src/limits.ts`                   | `META_LIMITS` (`GET /meta` `limits` birebir), gövde/görsel/alan sınırları, sayfalama, oturum, kodlar, hız sınırları                                                                                | 1.2, 1.5, 1.8, 1.9, 4.2, 5.0, 17.1                          |
| `src/errors.ts`                   | 53 hata kodu (HTTP durumu + Türkçe mesaj), hata gövdesi şeması, `VALIDATION_ERROR` ayrıntısı                                                                                                       | 1.7, 3                                                      |
| `src/avatars.ts`                  | Avatar kimlikleri 1..20 ve grup eşlemesi (Erkek 1-10 → 1-10, Kadın 1-10 → 11-20), görünen ad                                                                                                       | 6.5; KOMBIN-AVATAR-01 "Kimlik ve sıra"                      |
| `src/primitives.ts`               | Metin normalleştirme (NFC, kırpma, satır sonu), görünmez karakter kuralı, UUID/zaman/tarih, alan şemaları (e-posta, kullanıcı adı, görünen ad, şifre, doğum tarihi, açıklama, kod, jeton)          | 1.2, 1.5, 1.6                                               |
| `src/http.ts`                     | `/api/v1`, başlık adları, `X-App-Version` semver karşılaştırması ve `426` kararı                                                                                                                   | 1.1, 1.3; mimari 8.7                                        |
| `src/types.ts`                    | Bölüm 2 ortak tipleri (`Me`, `Preferences`, `MediaRef`, `WardrobeItem`, `OutfitItem`, `Share`, `Weather`, `Conditions` ...), mevsim eşiği, sayfa sorgusu/yanıtı                                    | 1.8, 2                                                      |
| `src/endpoints/system.ts`         | 4.1 sağlık, 4.2 `meta` yanıtı                                                                                                                                                                      | 4                                                           |
| `src/endpoints/account.ts`        | 5.1-5.8 ve 6.1-6.8 istek/yanıt şemaları (`avatarId` `null` reddi dahil)                                                                                                                            | 5, 6                                                        |
| `src/endpoints/client-errors.ts`  | 17.1 istemci hata kaydı                                                                                                                                                                            | 17                                                          |
| `src/endpoints/wardrobe.ts`       | K5: 8.1 `sourceHash`, 8.2-8.9 istek/yanıt şemaları, 8.3 sorgu (virgüllü süzgeçler, `ids` en çok 50), 9.1 medya yolu (8.1/8.10 multipart ve 8.11 gövdesizdir, şema yok)                             | 8, 9                                                        |
| `src/endpoints/outfits.ts`        | K6: 10.1 hava, 11.1 öneri, 11.2-11.4 geri bildirim, 12.1-12.2 Giydiklerim istek/yanıt şemaları                                                                                                     | 10, 11, 12.1, 12.2                                          |
| `src/endpoints/social.ts`         | K7: 7.1-7.11 kullanıcı ve arkadaşlık, 12.3 metin parçaları (`itemIds` JSON dizi) ve 12.4-12.6, 13.1-13.4 akış ve beğeni, 14.1-14.2 bildirimler (`type`'a göre ayrık birleşim), 15.2-15.4 engelleme | 7, 12.3-12.6, 13, 14, 15.2-15.4                             |
| `src/cities.ts`, `cities-data.ts` | K6: şehir listesi (GeoNames kimliği), `cityIdSchema` (üst sınır `CITY_ID_MAX`, K-6), `findCity`; `CITY_LIST_COMPLETE` şimdilik `false` (aşağıda)                                                   | 6.5, 10.1; mimari 5.1                                       |
| `src/outfit-rules.ts`             | K6: öneri motoru sabitleri (dış giyim eşiği, en çok 3 kombin, "Beğenmedim" kilidi, renk uyumu, puan ağırlıkları); değerler Maki onayına sunuldu                                                    | 11.0; mimari 5.3                                            |

Yanıt ve istek şemaları `strict`tir (bilinmeyen alan reddedilir); başkasının yanıtına `avatarId` veya `friendCount` sızması testte yakalanır.

## Sonraki adımlarda eklenecekler

Kalan uç şemaları K8'de bu pakete eklenir: 6.7 oturumdaki hesap silme isteği `account.ts`'te hazırdır (uç K8'de), şikayet (15.1; "Engellediklerim"den kullanıcı şikayeti dahil, karar 29), moderasyon (16), panel durumu (4.3). Ortak tipler (bölüm 2), gardırop/medya (8, 9; K5), 6.5 tercihler, hava, öneri, geri bildirim ve Giydiklerim (10, 11, 12.1, 12.2; K6), arkadaşlık, paylaşım, akış, beğeni, bildirim ve engelleme (7, 12.3-12.6, 13, 14, 15.2-15.4; K7) hazırdır.

**Şehir listesi (K6, açık):** `cities-data.ts` şimdilik yalnız birkaç il merkezi içerir (`CITY_LIST_COMPLETE = false`; sunucunun `cli check` komutu uyarı yazar). 81 il ve ilçe merkezinin tam listesi GeoNames `TR.txt` dökümünden `scripts/build-cities.mjs` ile üretilir; döküm indirilip lisans gösterimi (CC BY 4.0) doğrulanınca liste üretilir ve bayrak `true` olur. Yayından önce kapanmalıdır.

## Sonraki adımlara notlar (Kugisaki K1 incelemesi)

- **K-2 (K4/K5'te yapıldı):** Sunucu `Idempotency-Key` ve `X-Install-Id` başlıklarını doğrulamadan önce küçük harfe çevirir (Gojo kararı; `apps/api/src/wardrobe/headers.ts`); `uuidSchema` küçük harf ister, büyük harfli UUID gönderen istemci reddedilmez.
- **K-3 (sözleşme revizyonu):** 6.4 ve 6.5'te boş istek (`{}`) kabulü bilinçli seçimdir; sözleşmenin sonraki revizyonuna yazılır.
- **K-4 (K3'te yapıldı):** `KOMBIN_MIN_APP_VERSION` sunucu açılışında semver olarak doğrulanır; bozuksa sunucu başlamaz.
- **K-6 (K6'da yapıldı):** `cityIdSchema` üst sınırı `CITY_ID_MAX` (int4); 6.5 ve 10.1'de `UNKNOWN_CITY` denetimi listeden, veritabanı sorgusundan önce yapılır.
- **K-8 (API tarafı K3'te kapandı, Metro M1'de):** API üretimi `kombin-dist` koşuluyla derlenmiş çıktıyı kullanır (aşağıda "Kullanım").

## Testler

- `test/constants.test.ts`: sabitlerin sözleşmedeki değerleri.
- `test/avatars.test.ts`: avatar eşlemesi ve `avatarId` sınırları.
- `test/schemas.test.ts`: zod sınır testleri (6.5 testleri (a), (d), (e) dahil).
- `test/social.test.ts`: K7 şemaları (7.2'de `friendCount` sızmaz, 12.3 `itemIds`, 14.1 bildirim türleri, 14.2 iki biçim).
- `test/doc-sync.test.ts`: sabitleri belgelerin kendisinden okuyarak karşılaştırır (sözleşme bölüm 2, 3, 4.2; şema Prisma enumları; requirements etiketleri; tasarım renk listesi ve avatar tablosu). Yalnız `docs/kombin/` klasörü hiç yoksa (Kombin deposu tek başına klonlandığında) atlanır; klasör varken eksik belge testi düşürür. `KOMBIN_REQUIRE_DOCS=1` iken hiç atlanmaz. Başka konum için `KOMBIN_DOCS_ROOT`.
- `test/docs-gate.test.ts`: atlama kuralı; varlık denetimi enjekte edilerek `akis.md` yokmuş gibi davranılır (gerçek dosyaya dokunulmaz).

## Kullanım

Paket varsayılan olarak TypeScript kaynağı dağıtır (`exports` → `src/index.ts`; içe aktarımlar `.ts` uzantılı, `rewriteRelativeImportExtensions`). Geliştirme, testler (Vitest, tsx) ve Metro bunu kullanır.

API üretimi derlenmiş çıktıyı kullanır (K3, K-8 kapandı): `npm run build` (`tsconfig.build.json`) `dist/` üretir; `exports` içindeki `kombin-dist` koşulu `dist/index.js`'i gösterir ve API `node --conditions=kombin-dist dist/server.js` ile başlatılır. `npm run build -w @kombin/api` bu paketi de derler. Metro'daki tüketim M1'de denenir.
