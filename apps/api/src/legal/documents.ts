// Yasal metin sürümleri ve web sayfası yolları (mimari 4.4: "sürüm numarası ve yayın tarihi kodda
// sabittir"; sözleşme 4.2, 18). Metin dosyalarının içeriği is-analistinindir (K4'te eklenir).
import type { MetaLegalDocument } from '@kombin/contract';

/**
 * Güncel sürümler. Kabul gerektiren belgede artış "önemli değişiklik"tir (sözleşme 1.4). Metinler
 * TASLAK iken içerik değişikliği sürümü artırmaz; kesin metin yayınlanırken sürüm ve
 * `LEGAL_DOCUMENT_PUBLISHED_ON` birlikte güncellenir (sözleşme rev. 1.12.6, Y1f K-5).
 */
export const LEGAL_DOCUMENT_VERSIONS: Readonly<Record<MetaLegalDocument, number>> = {
  TERMS_OF_USE: 1,
  COMMUNITY_GUIDELINES: 1,
  PRIVACY_POLICY: 1,
  KVKK_NOTICE: 1,
};

/**
 * Yayın tarihleri (`YYYY-MM-DD`; W-02 sayfasında "Yayın tarihi"). Sürüm artınca tarih de değişir.
 * K4: metinler TASLAK; kesin metin yayınlanınca tarih güncellenir (is-analisti bildirir).
 */
export const LEGAL_DOCUMENT_PUBLISHED_ON: Readonly<Record<MetaLegalDocument, string>> = {
  TERMS_OF_USE: '2026-12-14',
  COMMUNITY_GUIDELINES: '2026-12-14',
  PRIVACY_POLICY: '2026-12-14',
  KVKK_NOTICE: '2026-12-14',
};

/** Metin dosyaları (`src/web/legal/`, biçim: aynı klasördeki README). */
export const LEGAL_DOCUMENT_FILES: Readonly<Record<MetaLegalDocument, string>> = {
  TERMS_OF_USE: 'kullanici-sozlesmesi.md',
  COMMUNITY_GUIDELINES: 'topluluk-kurallari.md',
  PRIVACY_POLICY: 'gizlilik.md',
  KVKK_NOTICE: 'kvkk.md',
};

export const LEGAL_DOCUMENT_PATHS: Readonly<Record<MetaLegalDocument, string>> = {
  TERMS_OF_USE: '/yasal/kullanici-sozlesmesi',
  COMMUNITY_GUIDELINES: '/yasal/topluluk-kurallari',
  PRIVACY_POLICY: '/yasal/gizlilik',
  KVKK_NOTICE: '/yasal/kvkk',
};

/**
 * Konum rızası metninin sürümü (sözleşme 4.2, 6.6). 2: konum ~2 km'ye kabalaştırıldı (KOMBIN-HAVA-01
 * rev. 16.23, karar 56; metin "yaklaşık 2 km"). Eski sürüme verilmiş GRANTED konumla hava için
 * geçersizdir (10.1 → 403 LOCATION_CONSENT_REQUIRED); uygulama rıza ekranını yeniden gösterir.
 */
export const LOCATION_CONSENT_TEXT_VERSION = 2;

export const WEB_PATHS = {
  accountDeletion: '/hesap/sil',
  passwordReset: '/sifre-sifirla',
} as const;

/** MET Norway kullanım şartı gereği gösterilen kaynak satırı (sözleşme 4.2). */
export const WEATHER_ATTRIBUTION = 'Hava verisi: MET Norway';
