// Sözleşmedeki sayısal sınırlar. Kaynak: docs/kombin/api-contract.md (bölüm numaraları
// her sabitin yanında). Değer değişirse önce sözleşme, sonra bu dosya değişir.

/**
 * `GET /api/v1/meta` yanıtındaki `limits` nesnesi (sözleşme 4.2), alan adları ve değerleri birebir.
 * Sunucu bu nesneyi olduğu gibi döner; telefon eşikleri buradan değil yanıttan okur.
 */
export const META_LIMITS = {
  wardrobeItems: 300,
  batchSelect: 50,
  originalBytes: 26_214_400,
  uploadBytes: 10_485_760,
  uploadMaxSide: 2048,
  captionChars: 2200,
  reportDescriptionChars: 500,
  minAge: 16,
  shareItemCopies: 10,
  cutoutBytes: 2_097_152,
  cutoutMaxSide: 1080,
  cutoutCoverage: { min: 0.05, max: 0.95 },
} as const;

/** Gövde ve dosya sınırları (sözleşme 1.5, 17.1). KB = 1024 bayt. */
export const BODY_LIMITS = {
  jsonBytes: 32_768,
  clientErrorBytes: 8_192,
  multipartTextBytes: 16_384,
  webFormBytes: 8_192,
  /** Sunucuya gönderilen fotoğraf (8.1, 12.3) = META_LIMITS.uploadBytes */
  uploadBytes: META_LIMITS.uploadBytes,
  /** Kesik görüntü (8.10) = META_LIMITS.cutoutBytes */
  cutoutBytes: META_LIMITS.cutoutBytes,
} as const;

/** Sunucudaki görsel sınırları (sözleşme 1.5, 8.1 adım 7; mimari 3.3 `limitInputPixels`). */
export const IMAGE_LIMITS = {
  maxSide: 4096,
  maxPixels: 16_777_216,
  /** Kesik görüntü en-boy toleransı: %1 veya ±1 px, hangisi büyükse (8.10, rev. 1.8.1). */
  cutoutAspectTolerance: { ratio: 0.01, pixels: 1 },
} as const;

/** Alan kuralları (sözleşme 1.5 tablo, 6.5, 12.3, 17.1). Uzunluklar Unicode code point. */
export const FIELD_LIMITS = {
  email: { min: 3, max: 254 },
  username: { min: 3, max: 20 },
  displayName: { min: 1, max: 40 },
  password: { min: 8, max: 128 },
  caption: { min: 0, max: META_LIMITS.captionChars },
  reportDescription: { min: 0, max: META_LIMITS.reportDescriptionChars },
  /** Etiketli parçada 1-2 renk (KOMBIN-GARDIROP-02, şema `colors`). */
  itemColors: { min: 1, max: 2 },
  /** Paylaşımda gösterilecek parça kimlikleri (12.3, N-34 (3)). */
  shareItemIds: { max: META_LIMITS.shareItemCopies },
  /** Doğum tarihi alt sınırı; üst sınır istekteki saat dilimine göre "bugün"dür (5.1). */
  birthDateMin: '1900-01-01',
  avatarId: { min: 1, max: 20 },
  clientError: {
    message: { min: 1, max: 500 },
    stack: { min: 0, max: 6000 },
    appVersion: { min: 1, max: 32 },
    osVersion: { min: 1, max: 32 },
    screen: { min: 1, max: 64 },
  },
} as const;

/** Sayfalama (sözleşme 1.8, 7.1, 8.3). */
export const PAGINATION = {
  default: { min: 1, max: 50, defaultLimit: 20 },
  wardrobe: { min: 1, max: 100, defaultLimit: 60 },
  /** `GET /users/search` sayfasızdır, en çok 20 sonuç. */
  userSearchMaxResults: 20,
  /** Okuma anında süzülen listelerde tek istekte taranan satır: limit × 3. */
  filteredScanFactor: 3,
} as const;

/** Oturum jetonu (sözleşme 1.2). */
export const SESSION = {
  /** 256 bit, base64url dolgusuz. */
  tokenLength: 43,
  /** Normal hesap: son kullanımdan itibaren kayan süre. */
  slidingDays: 90,
  /** Moderatör ve sahip: girişten itibaren mutlak süre. */
  privilegedAbsoluteDays: 14,
} as const;

/** Doğrulama ve sıfırlama kodları (sözleşme 5.0, 5.3). */
export const CODES = {
  digits: 6,
  emailVerifyTtlSeconds: 900,
  passwordResetTtlSeconds: 3600,
  resendSeconds: 60,
  maxWrongAttempts: 5,
} as const;

/** Hız sınırları (sözleşme 1.9; mimari 4.3). Pencere adı alan adındadır. */
export const RATE_LIMITS = {
  unauthenticatedPerMinutePerIp: 60,
  registerPerHourPerIp: 10,
  registerPerHourPerInstall: 5,
  registerStrictModePerDayPerIp: 2,
  registerStrictModePerDayPerInstall: 2,
  codeEmailsPerDayPerTargetIp: 5,
  codesPerHourPerTargetIp: 3,
  codesPerDayPerTarget: 10,
  activeCodesPerTarget: 3,
  passwordResetPerHourPerTargetIp: 3,
  passwordResetPerHourPerIp: 10,
  wrongCodesPerHourPerIp: 20,
  lockedCodesBeforeIpLockout: 3,
  codeIpLockoutHours: 24,
  loginFailuresBeforeLock: 5,
  loginLockMinutes: 15,
  loginFailuresPerHourPerIp: 30,
  loginFailuresPerHourPerAccountAlert: 50,
  wrongCurrentPasswordPerHourPerUser: 10,
  userSearchPerMinute: 30,
  userSearchPerDay: 300,
  weatherPerHourPerUser: 30,
  weatherUpstreamPerSecond: 10,
  weatherUpstreamPerMinute: 300,
  friendRequestsPer24h: 50,
  reportsPer24h: 20,
  reportsPer24hNewAccount: 5,
  newAccountDays: 7,
  uploadFilesPerMinute: 120,
  uploadBytesPerHour: 524_288_000,
  uploadFailuresPerDay: 20,
  uploadProcessingMax: 20,
  uploadProcessingRetryAfterSeconds: 30,
  sharesPerHour: 30,
  authenticatedPerMinutePerUser: 600,
  mediaReadsPerMinutePerUser: 1500,
  opsStatusPerMinutePerIp: 10,
  clientErrorsPerHourPerIp: 20,
  /** `503 UPLOADS_PAUSED` ve `503 REGISTRATION_UNAVAILABLE` `Retry-After` değeri. */
  capacityRetryAfterSeconds: 3600,
} as const;
