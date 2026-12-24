// Enum değerleri şemadaki adlarla birebir aynıdır (sözleşme 1.6, bölüm 2; şema bölüm 2).
// Türkçe karşılıklar yalnız burada tutulur; ekranda istemci çevirir.
import { z } from 'zod';

export const ROLES = ['USER', 'MODERATOR', 'OWNER'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

/** KOMBIN-GARDIROP-02 kategori (tek seçim). */
export const ITEM_CATEGORIES = [
  'TOP',
  'BOTTOM',
  'ONE_PIECE',
  'OUTERWEAR',
  'SHOES',
  'ACCESSORY',
] as const;
export const itemCategorySchema = z.enum(ITEM_CATEGORIES);
export type ItemCategory = z.infer<typeof itemCategorySchema>;

export const ITEM_CATEGORY_LABELS_TR: Readonly<Record<ItemCategory, string>> = {
  TOP: 'Üst',
  BOTTOM: 'Alt',
  ONE_PIECE: 'Tek parça',
  OUTERWEAR: 'Dış giyim',
  SHOES: 'Ayakkabı',
  ACCESSORY: 'Aksesuar',
};

/** KOMBIN-GARDIROP-02 sabit renk listesi (1-2 seçim). Sıra sözleşme bölüm 2 ile aynıdır. */
export const ITEM_COLORS = [
  'BLACK',
  'WHITE',
  'GRAY',
  'NAVY',
  'BLUE',
  'RED',
  'GREEN',
  'YELLOW',
  'BROWN',
  'BEIGE',
  'PINK',
  'PURPLE',
  'ORANGE',
  'PATTERNED',
] as const;
export const itemColorSchema = z.enum(ITEM_COLORS);
export type ItemColor = z.infer<typeof itemColorSchema>;

/** Ekran adları: docs/tasarim/kombin/README.md renk örnekleri ("API `ItemColor` ile birebir"). */
export const ITEM_COLOR_LABELS_TR: Readonly<Record<ItemColor, string>> = {
  BLACK: 'Siyah',
  WHITE: 'Beyaz',
  GRAY: 'Gri',
  NAVY: 'Lacivert',
  BLUE: 'Mavi',
  RED: 'Kırmızı',
  GREEN: 'Yeşil',
  YELLOW: 'Sarı',
  BROWN: 'Kahverengi',
  BEIGE: 'Bej',
  PINK: 'Pembe',
  PURPLE: 'Mor',
  ORANGE: 'Turuncu',
  PATTERNED: 'Desenli',
};

/** KOMBIN-GARDIROP-02 mevsim/sıcaklık (çoklu seçim). */
export const SEASONS = ['SUMMER', 'SPRING_AUTUMN', 'WINTER'] as const;
export const seasonSchema = z.enum(SEASONS);
export type Season = z.infer<typeof seasonSchema>;

export const SEASON_LABELS_TR: Readonly<Record<Season, string>> = {
  SUMMER: 'Yaz',
  SPRING_AUTUMN: 'İlkbahar/Sonbahar',
  WINTER: 'Kış',
};

/** KOMBIN-AKTIVITE-01 sabit aktivite listesi. */
export const ACTIVITIES = ['CASUAL', 'WORK_SCHOOL', 'SPORT', 'EVENT', 'MEETUP', 'HOME'] as const;
export const activitySchema = z.enum(ACTIVITIES);
export type Activity = z.infer<typeof activitySchema>;

export const ACTIVITY_LABELS_TR: Readonly<Record<Activity, string>> = {
  CASUAL: 'Günlük',
  WORK_SCHOOL: 'İş/Okul',
  SPORT: 'Spor',
  EVENT: 'Davet/Özel gün',
  MEETUP: 'Buluşma',
  HOME: 'Evde',
};

export const PROCESSING_STATUSES = ['PROCESSING', 'READY', 'FAILED'] as const;
export const processingStatusSchema = z.enum(PROCESSING_STATUSES);
export type ProcessingStatus = z.infer<typeof processingStatusSchema>;

/** Rev. 1.8, KOMBIN-GARDIROP-05: temizleme durumu parça durumundan ayrıdır. */
export const CLEANUP_STATUSES = ['PENDING', 'DONE', 'FAILED'] as const;
export const cleanupStatusSchema = z.enum(CLEANUP_STATUSES);
export type CleanupStatus = z.infer<typeof cleanupStatusSchema>;

export const CLEANUP_STATUS_LABELS_TR: Readonly<Record<CleanupStatus, string>> = {
  PENDING: 'Temizleniyor',
  DONE: 'Temizlendi',
  FAILED: 'Temizlenemedi',
};

/** Rev. 1.8: kesik görüntü / arka planı temizlenmemiş görüntü. */
export const ITEM_VIEWS = ['CUTOUT', 'ORIGINAL'] as const;
export const itemViewSchema = z.enum(ITEM_VIEWS);
export type ItemView = z.infer<typeof itemViewSchema>;

/** Kabul gerektiren yasal belgeler (şema `LegalDocument`, sözleşme 1.4, 6.4). */
export const ACCEPTANCE_DOCUMENTS = ['TERMS_OF_USE', 'COMMUNITY_GUIDELINES'] as const;
export const acceptanceDocumentSchema = z.enum(ACCEPTANCE_DOCUMENTS);
export type AcceptanceDocument = z.infer<typeof acceptanceDocumentSchema>;

/** `GET /meta` `legal` alanındaki bütün belgeler (sözleşme 4.2); son ikisi bilgilendirmedir. */
export const META_LEGAL_DOCUMENTS = [
  'TERMS_OF_USE',
  'COMMUNITY_GUIDELINES',
  'PRIVACY_POLICY',
  'KVKK_NOTICE',
] as const;
export const metaLegalDocumentSchema = z.enum(META_LEGAL_DOCUMENTS);
export type MetaLegalDocument = z.infer<typeof metaLegalDocumentSchema>;

export const LOCATION_CONSENT_STATUSES = ['NONE', 'GRANTED', 'WITHDRAWN'] as const;
export const locationConsentStatusSchema = z.enum(LOCATION_CONSENT_STATUSES);
export type LocationConsentStatus = z.infer<typeof locationConsentStatusSchema>;

/** 6.6 isteğindeki eylem (şema `ConsentAction`). */
export const CONSENT_ACTIONS = ['GRANTED', 'WITHDRAWN'] as const;
export const consentActionSchema = z.enum(CONSENT_ACTIONS);
export type ConsentAction = z.infer<typeof consentActionSchema>;

export const RELATIONSHIP_STATUSES = [
  'NONE',
  'FRIEND',
  'REQUEST_SENT',
  'REQUEST_RECEIVED',
] as const;
export const relationshipStatusSchema = z.enum(RELATIONSHIP_STATUSES);
export type RelationshipStatus = z.infer<typeof relationshipStatusSchema>;

export const SHARE_VISIBILITIES = ['NORMAL', 'AUTO_HIDDEN', 'SUSPENSION_HIDDEN'] as const;
export const shareVisibilitySchema = z.enum(SHARE_VISIBILITIES);
export type ShareVisibility = z.infer<typeof shareVisibilitySchema>;

export const MEDIA_SIZES = ['small', 'large'] as const;
export const mediaSizeSchema = z.enum(MEDIA_SIZES);
export type MediaSize = z.infer<typeof mediaSizeSchema>;

export const WEATHER_SOURCES = ['LOCATION', 'CITY'] as const;
export const weatherSourceSchema = z.enum(WEATHER_SOURCES);
export type WeatherSource = z.infer<typeof weatherSourceSchema>;
