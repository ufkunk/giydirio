// Arka plan temizleme modelinin lisans satırı (KOMBIN-YASAL-06 "Arka plan temizleme modeli" bölümü,
// Y-09 en üst bölüm; mimari 6.7 "Lisans bildirimi").
//
// TODO(M1b / S-258): Model henüz seçilmedi (MagicTouch ölçümü ve kullanıcı kararı bekleniyor). Model
// pakete eklenince bu sabit doldurulur: ad, sürüm, SPDX lisans adı, telif, varsa NOTICE ve lisansın
// tam metni (modelle birlikte gelen lisans dosyasından birebir; `scripts/build-licenses.mjs` model
// dosyasını taramaz). `null` iken Y-09'da bölüm hiç çizilmez (g6-lisans-1 "model henüz seçilmemiş").
import type { LicenseComponent } from './catalog.ts';

export const CLEANUP_MODEL: Omit<LicenseComponent, 'key'> | null = null;
