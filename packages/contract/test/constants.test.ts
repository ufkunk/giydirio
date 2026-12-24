import { describe, expect, it } from 'vitest';
import {
  ACCEPTANCE_DOCUMENTS,
  ACTIVITIES,
  ACTIVITY_LABELS_TR,
  BODY_LIMITS,
  CLEANUP_STATUSES,
  CLEANUP_STATUS_LABELS_TR,
  CODES,
  ERROR_CODES,
  ERROR_CODE_LIST,
  FIELD_LIMITS,
  IMAGE_LIMITS,
  ITEM_CATEGORIES,
  ITEM_CATEGORY_LABELS_TR,
  ITEM_COLORS,
  ITEM_COLOR_LABELS_TR,
  ITEM_VIEWS,
  META_LEGAL_DOCUMENTS,
  META_LIMITS,
  PAGINATION,
  PROCESSING_STATUSES,
  RATE_LIMITS,
  ROLES,
  SEASONS,
  SEASON_LABELS_TR,
  SESSION,
  apiErrorBodySchema,
  makeErrorBody,
  metaLimitsSchema,
} from '../src/index.ts';

describe('enum değerleri (sözleşme bölüm 2, şema bölüm 2)', () => {
  it('renk listesi 14 değer, sözleşmedeki sırayla', () => {
    expect(ITEM_COLORS).toEqual([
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
    ]);
  });

  it('aktiviteler, kategoriler, mevsimler ve durumlar', () => {
    expect(ACTIVITIES).toEqual(['CASUAL', 'WORK_SCHOOL', 'SPORT', 'EVENT', 'MEETUP', 'HOME']);
    expect(ITEM_CATEGORIES).toEqual([
      'TOP',
      'BOTTOM',
      'ONE_PIECE',
      'OUTERWEAR',
      'SHOES',
      'ACCESSORY',
    ]);
    expect(SEASONS).toEqual(['SUMMER', 'SPRING_AUTUMN', 'WINTER']);
    expect(PROCESSING_STATUSES).toEqual(['PROCESSING', 'READY', 'FAILED']);
    expect(CLEANUP_STATUSES).toEqual(['PENDING', 'DONE', 'FAILED']);
    expect(ITEM_VIEWS).toEqual(['CUTOUT', 'ORIGINAL']);
    expect(ROLES).toEqual(['USER', 'MODERATOR', 'OWNER']);
    expect(ACCEPTANCE_DOCUMENTS).toEqual(['TERMS_OF_USE', 'COMMUNITY_GUIDELINES']);
    expect(META_LEGAL_DOCUMENTS).toEqual([
      'TERMS_OF_USE',
      'COMMUNITY_GUIDELINES',
      'PRIVACY_POLICY',
      'KVKK_NOTICE',
    ]);
  });
});

describe('Türkçe etiketler (requirements KOMBIN-GARDIROP-02, KOMBIN-AKTIVITE-01)', () => {
  it('her enum değerinin etiketi var ve etiketler benzersiz', () => {
    const cases: [readonly string[], Readonly<Record<string, string>>][] = [
      [ITEM_COLORS, ITEM_COLOR_LABELS_TR],
      [ACTIVITIES, ACTIVITY_LABELS_TR],
      [ITEM_CATEGORIES, ITEM_CATEGORY_LABELS_TR],
      [SEASONS, SEASON_LABELS_TR],
      [CLEANUP_STATUSES, CLEANUP_STATUS_LABELS_TR],
    ];
    for (const [values, labels] of cases) {
      expect(Object.keys(labels)).toEqual([...values]);
      const texts = Object.values(labels);
      expect(new Set(texts).size).toBe(texts.length);
      for (const text of texts) expect(text.length).toBeGreaterThan(0);
    }
  });

  it('aktivite etiketleri requirements sırasıyla', () => {
    expect(Object.values(ACTIVITY_LABELS_TR)).toEqual([
      'Günlük',
      'İş/Okul',
      'Spor',
      'Davet/Özel gün',
      'Buluşma',
      'Evde',
    ]);
  });

  it('renk etiketleri tasarım listesiyle aynı', () => {
    expect(Object.values(ITEM_COLOR_LABELS_TR)).toEqual([
      'Siyah',
      'Beyaz',
      'Gri',
      'Lacivert',
      'Mavi',
      'Kırmızı',
      'Yeşil',
      'Sarı',
      'Kahverengi',
      'Bej',
      'Pembe',
      'Mor',
      'Turuncu',
      'Desenli',
    ]);
  });
});

describe('sınırlar (sözleşme 1.5, 1.8, 1.9, 4.2)', () => {
  it('GET /meta limits nesnesi sözleşme 4.2 ile birebir', () => {
    expect(META_LIMITS).toEqual({
      wardrobeItems: 300,
      batchSelect: 50,
      originalBytes: 26214400,
      uploadBytes: 10485760,
      uploadMaxSide: 2048,
      captionChars: 2200,
      reportDescriptionChars: 500,
      minAge: 16,
      shareItemCopies: 10,
      cutoutBytes: 2097152,
      cutoutMaxSide: 1080,
      cutoutCoverage: { min: 0.05, max: 0.95 },
    });
    expect(metaLimitsSchema.parse(META_LIMITS)).toEqual(META_LIMITS);
  });

  it('bayt sınırları ikili katlardır (25 MB, 10 MB, 2 MB, 500 MB)', () => {
    expect(META_LIMITS.originalBytes).toBe(25 * 1024 * 1024);
    expect(META_LIMITS.uploadBytes).toBe(10 * 1024 * 1024);
    expect(META_LIMITS.cutoutBytes).toBe(2 * 1024 * 1024);
    expect(RATE_LIMITS.uploadBytesPerHour).toBe(500 * 1024 * 1024);
    expect(BODY_LIMITS).toEqual({
      jsonBytes: 32 * 1024,
      clientErrorBytes: 8 * 1024,
      multipartTextBytes: 16 * 1024,
      webFormBytes: 8 * 1024,
      uploadBytes: 10_485_760,
      cutoutBytes: 2_097_152,
    });
  });

  it('görsel, alan, sayfalama, oturum ve kod sınırları', () => {
    expect(IMAGE_LIMITS.maxSide).toBe(4096);
    expect(IMAGE_LIMITS.maxPixels).toBe(4096 * 4096);
    expect(FIELD_LIMITS.email).toEqual({ min: 3, max: 254 });
    expect(FIELD_LIMITS.username).toEqual({ min: 3, max: 20 });
    expect(FIELD_LIMITS.displayName).toEqual({ min: 1, max: 40 });
    expect(FIELD_LIMITS.password).toEqual({ min: 8, max: 128 });
    expect(FIELD_LIMITS.caption.max).toBe(2200);
    expect(FIELD_LIMITS.reportDescription.max).toBe(500);
    expect(FIELD_LIMITS.avatarId).toEqual({ min: 1, max: 20 });
    expect(PAGINATION.default).toEqual({ min: 1, max: 50, defaultLimit: 20 });
    expect(PAGINATION.wardrobe).toEqual({ min: 1, max: 100, defaultLimit: 60 });
    expect(SESSION).toEqual({ tokenLength: 43, slidingDays: 90, privilegedAbsoluteDays: 14 });
    expect(CODES).toEqual({
      digits: 6,
      emailVerifyTtlSeconds: 900,
      passwordResetTtlSeconds: 3600,
      resendSeconds: 60,
      maxWrongAttempts: 5,
    });
  });

  it('başlıca hız sınırları (1.9)', () => {
    expect(RATE_LIMITS.unauthenticatedPerMinutePerIp).toBe(60);
    expect(RATE_LIMITS.authenticatedPerMinutePerUser).toBe(600);
    expect(RATE_LIMITS.mediaReadsPerMinutePerUser).toBe(1500);
    expect(RATE_LIMITS.uploadFilesPerMinute).toBe(120);
    expect(RATE_LIMITS.uploadFailuresPerDay).toBe(20);
    expect(RATE_LIMITS.uploadProcessingMax).toBe(20);
    expect(RATE_LIMITS.loginFailuresBeforeLock).toBe(5);
    expect(RATE_LIMITS.loginLockMinutes).toBe(15);
    expect(RATE_LIMITS.clientErrorsPerHourPerIp).toBe(20);
  });
});

describe('hata kodları (sözleşme bölüm 3)', () => {
  it('kod sayısı ve benzersizlik', () => {
    expect(ERROR_CODE_LIST).toHaveLength(53);
    expect(new Set(ERROR_CODE_LIST).size).toBe(ERROR_CODE_LIST.length);
  });

  it('her kodun HTTP durumu geçerli ve mesajı Türkçe metin (ORIGIN_REJECTED hariç)', () => {
    const allowed = new Set([400, 401, 403, 404, 409, 413, 415, 422, 426, 429, 500, 503]);
    for (const code of ERROR_CODE_LIST) {
      const def = ERROR_CODES[code];
      expect(allowed.has(def.status)).toBe(true);
      if (code === 'ORIGIN_REJECTED') expect(def.message).toBeNull();
      else expect(typeof def.message).toBe('string');
    }
  });

  it('örnek kodlar sözleşme metniyle', () => {
    expect(ERROR_CODES.WARDROBE_FULL).toEqual({
      status: 409,
      message: 'Gardırobun dolu (300 parça). Yeni eklemek için kullanmadığın parçaları sil.',
    });
    expect(ERROR_CODES.APP_UPDATE_REQUIRED.status).toBe(426);
    expect(ERROR_CODES.CUTOUT_INVALID.status).toBe(422);
    expect(ERROR_CODES.UPLOAD_PROCESSING_LIMIT.status).toBe(429);
  });

  it('hata gövdesi (1.7) üretilir ve şemadan geçer', () => {
    const body = makeErrorBody('WARDROBE_FULL', { limit: 300 });
    expect(body).toEqual({
      error: {
        code: 'WARDROBE_FULL',
        message: 'Gardırobun dolu (300 parça). Yeni eklemek için kullanmadığın parçaları sil.',
        details: { limit: 300 },
      },
    });
    expect(apiErrorBodySchema.parse(body)).toEqual(body);
    expect(makeErrorBody('NOT_FOUND')).toEqual({
      error: { code: 'NOT_FOUND', message: 'Bulunamadı.' },
    });
  });

  it('bilinmeyen kod veya fazladan alan hata gövdesinde reddedilir', () => {
    expect(
      apiErrorBodySchema.safeParse({ error: { code: 'EMAIL_NOT_VERIFIED', message: 'x' } }).success,
    ).toBe(false);
    expect(
      apiErrorBodySchema.safeParse({ error: { code: 'NOT_FOUND', message: 'x', stack: 'y' } })
        .success,
    ).toBe(false);
  });
});
