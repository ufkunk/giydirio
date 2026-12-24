# Yasal metin dosyaları

Bu klasördeki dört dosya web sayfalarında (sözleşme 18, 18.1) yayınlanır:

| Dosya                     | Adres                         | Belge                  |
| ------------------------- | ----------------------------- | ---------------------- |
| `kullanici-sozlesmesi.md` | `/yasal/kullanici-sozlesmesi` | `TERMS_OF_USE`         |
| `topluluk-kurallari.md`   | `/yasal/topluluk-kurallari`   | `COMMUNITY_GUIDELINES` |
| `gizlilik.md`             | `/yasal/gizlilik`             | `PRIVACY_POLICY`       |
| `kvkk.md`                 | `/yasal/kvkk`                 | `KVKK_NOTICE`          |

- **İçerik** is-analistinindir (Maki Zenin); dosya biçimi ve yükleyici backend'indir. Hukuki kontrol kullanıcı adımıdır.
- **Sürüm ve yayın tarihi** dosyada değil, kodda sabittir: `apps/api/src/legal/documents.ts` (`LEGAL_DOCUMENT_VERSIONS`, `LEGAL_DOCUMENT_PUBLISHED_ON`). `GET /meta` aynı kaynaktan okur. Kabul gerektiren belgede (kullanıcı sözleşmesi, topluluk kuralları) **önemli değişiklikte** sürüm artırılır; kullanıcılar bir sonraki istekte yasal kabul ekranını görür (sözleşme 1.4, 6.4).

## Biçim (sade Markdown alt kümesi)

- İlk satır `# Başlık` olmalıdır (sayfanın `h1`'i ve `<title>`'ı).
- `## Ara başlık` → `h2`.
- `- madde` satırları → madde listesi.
- Boş satırla ayrılan öteki satırlar → paragraf. Paragraf içinde `**kalın**` kullanılabilir.
- HTML yazılmaz (yazılırsa düz metin olarak görünür). Bağlantı sözdizimi yoktur.
- Yer tutucular:
  - `{{SUPPORT_EMAIL}}` ve `{{DOMAIN}}`: sunucu çalışırken ortamdan doldurulur (`KOMBIN_SUPPORT_EMAIL`, `KOMBIN_DOMAIN`).
  - Başka her `{{AD}}` (ör. `{{DATA_CENTER_COUNTRY}}`) **doldurulmamış** sayılır: sayfada olduğu gibi görünür ve `cli check` uyarı verir. Maki metni kesinleştirirken bunları gerçek değerle değiştirir.
- **Taslak işareti:** Dosyanın herhangi bir satırı tam olarak `<!-- TASLAK -->` ise belge taslaktır: sayfanın başında sarı uyarı kutusu çıkar ("Bu metin taslaktır…") ve `cli check` uyarı verir. Kesin metinde bu satır silinir.

## Zorunlu cümleler

- Topluluk kuralları şu iki cümleyi aynen içerir (requirements KOMBIN-MODERASYON-03, karar 22): "Uygunsuz içeriğe ve diğer kullanıcıları taciz edenlere hiçbir şekilde tolerans gösterilmez." ve "3 farklı kişinin şikayet ettiği paylaşım, moderatör inceleyene kadar arkadaşlarından gizlenir." Testler bunu denetler.
