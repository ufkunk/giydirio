import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_VERSION_MAX,
  SAMPLE_ACCOUNT_EMAIL_DOMAIN,
  isSampleAccountEmail,
  userEmailSchema,
  PAGINATION,
  accountDeletionRequestSchema,
  captionSchema,
  clientErrorRequestSchema,
  codePointLength,
  compareAppVersions,
  displayNameSchema,
  emailSchema,
  hasForbiddenInvisibleChars,
  identifierSchema,
  legalAcceptancesRequestSchema,
  localDateSchema,
  locationConsentRequestSchema,
  loginRequestSchema,
  meResponseSchema,
  meSchema,
  metaResponseSchema,
  META_LIMITS,
  pageQuerySchema,
  passwordSchema,
  preferencesResponseSchema,
  registerRequestSchema,
  requiresAppUpdate,
  seasonFromTempMax,
  sessionResponseSchema,
  updatePreferencesRequestSchema,
  usernameSchema,
  uuidSchema,
  verifyEmailRequestSchema,
} from '../src/index.ts';
import type { Me } from '../src/index.ts';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

const UUID = '3b2f6c1e-8a51-4c6f-9d0e-2a7b5f4c1d90';
const TS = '2026-12-09T08:15:30.123Z';

function sampleMe(): Me {
  return {
    id: UUID,
    username: 'Ayse_K',
    displayName: 'Ayşe K.',
    email: 'ayse@ornek.com',
    role: 'USER',
    createdAt: TS,
    legal: { pendingDocuments: [], firstAcceptance: false },
    preferences: { cityId: null, lastActivity: null, avatarId: null },
    locationConsent: { status: 'NONE', textVersion: null, updatedAt: null },
    pendingAlerts: [],
    friendCount: 0,
  };
}

describe('6.5 PATCH /me/preferences (rev. 1.7 testleri)', () => {
  it('(a) avatarId 14 kabul', () => {
    expect(updatePreferencesRequestSchema.parse({ avatarId: 14 })).toEqual({ avatarId: 14 });
  });

  it('(d) 0, 21, 1.5, "14", null reddedilir', () => {
    for (const bad of [0, 21, 1.5, '14', null]) {
      expect(ok(updatePreferencesRequestSchema, { avatarId: bad })).toBe(false);
    }
  });

  it('(d) hata ayrıntısı değeri içermez, yalnız yolu', () => {
    const result = updatePreferencesRequestSchema.safeParse({ avatarId: 21 });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((i) => i.path)).toEqual([['avatarId']]);
      // Sorunların tamamında (mesaj, sınırlar, varsa `input`) girilen değer geçmez.
      expect(JSON.stringify(result.error.issues)).not.toContain('21');
    }
  });

  it('(e) geçersiz avatarId ile birlikte gelen cityId de reddedilir (istek bütünüyle)', () => {
    expect(ok(updatePreferencesRequestSchema, { avatarId: 21, cityId: 745044 })).toBe(false);
  });

  it('cityId ve lastActivity için null = sil; gönderilmeyen alan yok sayılır', () => {
    expect(updatePreferencesRequestSchema.parse({ cityId: null, lastActivity: null })).toEqual({
      cityId: null,
      lastActivity: null,
    });
    expect(
      updatePreferencesRequestSchema.parse({ cityId: 745044, lastActivity: 'WORK_SCHOOL' }),
    ).toEqual({ cityId: 745044, lastActivity: 'WORK_SCHOOL' });
    expect(ok(updatePreferencesRequestSchema, { lastActivity: 'PARTY' })).toBe(false);
  });

  it('bilinmeyen alan reddedilir (strict)', () => {
    expect(ok(updatePreferencesRequestSchema, { avatarBodyType: 1 })).toBe(false);
  });

  it('yanıtta avatarId null olabilir ("henüz seçilmedi")', () => {
    expect(
      ok(preferencesResponseSchema, {
        preferences: { cityId: null, lastActivity: null, avatarId: null },
      }),
    ).toBe(true);
    expect(
      ok(preferencesResponseSchema, {
        preferences: { cityId: null, lastActivity: null, avatarId: 21 },
      }),
    ).toBe(false);
  });
});

describe('Me (6.1) ve oturum yanıtı (5.2, 5.4)', () => {
  it('örnek Me geçer', () => {
    expect(meResponseSchema.parse({ me: sampleMe() })).toEqual({ me: sampleMe() });
  });

  it('fazladan alan reddedilir (strict yanıt şeması)', () => {
    expect(ok(meSchema, { ...sampleMe(), avatarUrl: 'x' })).toBe(false);
  });

  it('friendCount eksik veya negatifse reddedilir', () => {
    const { friendCount: _omit, ...withoutCount } = sampleMe();
    expect(ok(meSchema, withoutCount)).toBe(false);
    expect(ok(meSchema, { ...sampleMe(), friendCount: -1 })).toBe(false);
  });

  it('pendingDocuments yalnız kabul gerektiren belgeleri içerir', () => {
    const me = sampleMe();
    expect(
      ok(meSchema, {
        ...me,
        legal: {
          pendingDocuments: ['TERMS_OF_USE', 'COMMUNITY_GUIDELINES'],
          firstAcceptance: true,
        },
      }),
    ).toBe(true);
    expect(
      ok(meSchema, {
        ...me,
        legal: { pendingDocuments: ['PRIVACY_POLICY'], firstAcceptance: false },
      }),
    ).toBe(false);
  });

  it('jeton 43 karakter base64url', () => {
    const base = { expiresAt: TS, me: sampleMe() };
    expect(
      ok(sessionResponseSchema, { ...base, token: 'q3V8xM0d1n5hY9bS-2kLr6tPzA7cW4uE0fJgH1iKoQs' }),
    ).toBe(true);
    expect(ok(sessionResponseSchema, { ...base, token: 'kisa' })).toBe(false);
    expect(ok(sessionResponseSchema, { ...base, token: `${'a'.repeat(42)}=` })).toBe(false);
  });
});

describe('alan kuralları (1.5)', () => {
  it('e-posta: kırpılır, küçük harfe çevrilir, 3-254', () => {
    expect(emailSchema.parse('  Ayse@Ornek.COM ')).toBe('ayse@ornek.com');
    expect(ok(emailSchema, 'a@b')).toBe(true);
    expect(ok(emailSchema, 'ab')).toBe(false);
    expect(ok(emailSchema, 'ayse ornek.com')).toBe(false);
    expect(ok(emailSchema, `${'a'.repeat(250)}@b.co`)).toBe(false);
  });

  it('kullanıcı adı: ^[A-Za-z0-9_]{3,20}$, yazıldığı biçimde', () => {
    expect(usernameSchema.parse('Ayse_K')).toBe('Ayse_K');
    expect(ok(usernameSchema, 'ab')).toBe(false);
    expect(ok(usernameSchema, 'a'.repeat(20))).toBe(true);
    expect(ok(usernameSchema, 'a'.repeat(21))).toBe(false);
    expect(ok(usernameSchema, 'ayşe')).toBe(false);
    expect(ok(usernameSchema, 'ali.veli')).toBe(false);
  });

  it('identifier: @ içeriyorsa e-posta, yoksa kullanıcı adı kuralı', () => {
    expect(identifierSchema.parse(' Ayse_K ')).toBe('Ayse_K');
    expect(identifierSchema.parse('Ayse@Ornek.com')).toBe('Ayse@Ornek.com');
    expect(ok(identifierSchema, 'ay')).toBe(false);
    expect(ok(identifierSchema, '@')).toBe(false);
  });

  it('görünen ad: 1-40 code point, izinli karakterler, en az bir harf/rakam', () => {
    expect(displayNameSchema.parse('  Ayşe K. ')).toBe('Ayşe K.');
    expect(ok(displayNameSchema, "O'Neil-Smith_2")).toBe(true);
    expect(ok(displayNameSchema, 'ç'.repeat(40))).toBe(true);
    expect(ok(displayNameSchema, 'ç'.repeat(41))).toBe(false);
    expect(ok(displayNameSchema, '   ')).toBe(false);
    expect(ok(displayNameSchema, '...')).toBe(false);
    expect(ok(displayNameSchema, 'Ayşe​K')).toBe(false);
    expect(ok(displayNameSchema, 'Ayşe 😀')).toBe(false);
  });

  it('görünen ad NFC ile normalleştirilir', () => {
    const decomposed = 'Ayşe';
    expect(displayNameSchema.parse(decomposed)).toBe('Ayşe');
  });

  it('şifre: 8-128, kırpılmaz', () => {
    expect(ok(passwordSchema, '1234567')).toBe(false);
    expect(ok(passwordSchema, '12345678')).toBe(true);
    expect(passwordSchema.parse(' boşluklu şifre ')).toBe(' boşluklu şifre ');
    expect(ok(passwordSchema, 'x'.repeat(128))).toBe(true);
    expect(ok(passwordSchema, 'x'.repeat(129))).toBe(false);
  });

  it('caption: 0-2200, satır sonları \\n olur, görünmez karakter reddedilir (ZWJ serbest)', () => {
    expect(captionSchema.parse('a\r\nb\rc')).toBe('a\nb\nc');
    expect(ok(captionSchema, '')).toBe(true);
    expect(ok(captionSchema, 'x'.repeat(2200))).toBe(true);
    expect(ok(captionSchema, 'x'.repeat(2201))).toBe(false);
    expect(ok(captionSchema, 'a‮b')).toBe(false);
    expect(ok(captionSchema, '👩‍💻')).toBe(true);
    expect(hasForbiddenInvisibleChars('a\nb', { multiline: false })).toBe(true);
    expect(codePointLength('👩‍💻')).toBe(3);
  });

  it('tarih ve kimlik biçimleri', () => {
    expect(ok(localDateSchema, '2024-02-29')).toBe(true);
    expect(ok(localDateSchema, '2023-02-29')).toBe(false);
    expect(ok(localDateSchema, '2026-1-9')).toBe(false);
    expect(ok(uuidSchema, UUID)).toBe(true);
    expect(ok(uuidSchema, UUID.toUpperCase())).toBe(false);
    expect(ok(uuidSchema, '3b2f6c1e-8a51-1c6f-9d0e-2a7b5f4c1d90')).toBe(false);
  });
});

describe('hesap istekleri (bölüm 5)', () => {
  const register = {
    email: 'ayse@ornek.com',
    username: 'Ayse_K',
    displayName: 'Ayşe K.',
    password: 'uzun-bir-sifre',
    birthDate: '2001-04-17',
    timeZone: 'Europe/Istanbul',
    acceptedLegal: { TERMS_OF_USE: 1, COMMUNITY_GUIDELINES: 1 },
  };

  it('5.1 örnek istek geçer; doğum tarihi 1900 öncesi ve eksik kabul reddedilir', () => {
    expect(ok(registerRequestSchema, register)).toBe(true);
    expect(ok(registerRequestSchema, { ...register, birthDate: '1899-12-31' })).toBe(false);
    expect(ok(registerRequestSchema, { ...register, acceptedLegal: { TERMS_OF_USE: 1 } })).toBe(
      false,
    );
    expect(ok(registerRequestSchema, { ...register, extra: true })).toBe(false);
  });

  it('5.1/5.3/5.6 örnek hesap alanı reddedilir; alt alan geçer (rev. 1.12.7, K9 K-2)', () => {
    expect(SAMPLE_ACCOUNT_EMAIL_DOMAIN).toBe('ornek.invalid');
    expect(isSampleAccountEmail('a@ornek.invalid')).toBe(true);
    expect(ok(userEmailSchema, 'a@ornek.invalid')).toBe(false);
    expect(ok(userEmailSchema, ' A@ORNEK.Invalid ')).toBe(false);
    expect(ok(userEmailSchema, 'a@x.ornek.invalid')).toBe(true);
    expect(ok(registerRequestSchema, { ...register, email: 'a@ornek.invalid' })).toBe(false);
  });

  it('5.2 kod tam 6 rakam; şifre zorunlu (rev. 1.9.2)', () => {
    const pw = { password: 'uzun-bir-sifre' };
    expect(ok(verifyEmailRequestSchema, { challengeId: UUID, code: '481920', ...pw })).toBe(true);
    expect(ok(verifyEmailRequestSchema, { challengeId: UUID, code: '48192', ...pw })).toBe(false);
    expect(ok(verifyEmailRequestSchema, { challengeId: UUID, code: '48192a', ...pw })).toBe(false);
    expect(ok(verifyEmailRequestSchema, { challengeId: UUID, code: '481920' })).toBe(false);
    expect(
      ok(verifyEmailRequestSchema, { challengeId: UUID, code: '481920', password: 'kisa' }),
    ).toBe(false);
  });

  it('6.6 textVersion üst sınırı (rev. 1.9.2)', () => {
    expect(ok(locationConsentRequestSchema, { action: 'WITHDRAWN', textVersion: 1 })).toBe(true);
    expect(
      ok(locationConsentRequestSchema, {
        action: 'WITHDRAWN',
        textVersion: DOCUMENT_VERSION_MAX + 1,
      }),
    ).toBe(false);
    expect(ok(locationConsentRequestSchema, { action: 'WITHDRAWN', textVersion: 2 ** 31 })).toBe(
      false,
    );
  });

  it('5.4 giriş', () => {
    expect(ok(loginRequestSchema, { identifier: 'Ayse_K', password: 'uzun-bir-sifre' })).toBe(true);
  });

  it('5.8 confirm yalnız true', () => {
    const base = { identifier: 'ayse@ornek.com', password: 'uzun-bir-sifre' };
    expect(ok(accountDeletionRequestSchema, { ...base, confirm: true })).toBe(true);
    expect(ok(accountDeletionRequestSchema, { ...base, confirm: false })).toBe(false);
    expect(ok(accountDeletionRequestSchema, base)).toBe(false);
  });

  it('6.4 birthDate alanı reddedilir (S-226 = B)', () => {
    expect(ok(legalAcceptancesRequestSchema, { accepted: { TERMS_OF_USE: 2 } })).toBe(true);
    expect(
      ok(legalAcceptancesRequestSchema, {
        accepted: { TERMS_OF_USE: 2 },
        birthDate: '2001-04-17',
      }),
    ).toBe(false);
  });
});

describe('sistem ve istemci hata kaydı', () => {
  it('4.2 GET /meta örnek yanıt', () => {
    const meta = {
      minAppVersion: '1.0.0',
      legal: {
        TERMS_OF_USE: { version: 1, url: 'https://x/yasal/kullanici-sozlesmesi' },
        COMMUNITY_GUIDELINES: { version: 1, url: 'https://x/yasal/topluluk-kurallari' },
        PRIVACY_POLICY: { version: 1, url: 'https://x/yasal/gizlilik' },
        KVKK_NOTICE: { version: 1, url: 'https://x/yasal/kvkk' },
      },
      locationConsentTextVersion: 1,
      supportEmail: 'destek@ornek.com',
      accountDeletionUrl: 'https://x/hesap/sil',
      passwordResetUrl: 'https://x/sifre-sifirla',
      weatherAttribution: 'Hava verisi: MET Norway',
      limits: META_LIMITS,
      registrationOpen: true,
      uploadsOpen: true,
    };
    expect(ok(metaResponseSchema, meta)).toBe(true);
    const { KVKK_NOTICE: _omit, ...threeDocs } = meta.legal;
    expect(ok(metaResponseSchema, { ...meta, legal: threeDocs })).toBe(false);
  });

  it('17.1 alan sınırları', () => {
    const base = {
      message: 'TypeError: x',
      stack: 'at render (app/feed.tsx:120:14)',
      appVersion: '1.0.3',
      osVersion: 'iOS 17.5',
      screen: 'feed/index',
    };
    expect(ok(clientErrorRequestSchema, base)).toBe(true);
    expect(ok(clientErrorRequestSchema, { ...base, message: '' })).toBe(false);
    expect(ok(clientErrorRequestSchema, { ...base, message: 'x'.repeat(501) })).toBe(false);
    expect(ok(clientErrorRequestSchema, { ...base, stack: 'x'.repeat(6001) })).toBe(false);
    expect(ok(clientErrorRequestSchema, { ...base, screen: 'Feed/Index' })).toBe(false);
    expect(ok(clientErrorRequestSchema, { ...base, screen: 'x'.repeat(65) })).toBe(false);
    expect(ok(clientErrorRequestSchema, { ...base, appVersion: 'x'.repeat(33) })).toBe(false);
  });

  it('17.1 uzunluklar code point olarak sayılır (1.5)', () => {
    const base = { message: 'x', appVersion: '1.0.3', osVersion: 'iOS 17.5', screen: 'feed' };
    // 300 emoji = 300 code point, 600 UTF-16 birimi: 500 sınırının altında kabul edilir.
    expect(ok(clientErrorRequestSchema, { ...base, message: '😀'.repeat(300) })).toBe(true);
    expect(ok(clientErrorRequestSchema, { ...base, message: '😀'.repeat(500) })).toBe(true);
    expect(ok(clientErrorRequestSchema, { ...base, message: '😀'.repeat(501) })).toBe(false);
    expect(ok(clientErrorRequestSchema, { ...base, stack: '😀'.repeat(6000) })).toBe(true);
    expect(ok(clientErrorRequestSchema, { ...base, stack: '😀'.repeat(6001) })).toBe(false);
    expect(ok(clientErrorRequestSchema, { ...base, stack: '' })).toBe(true);
    expect(ok(clientErrorRequestSchema, { ...base, osVersion: 'ö'.repeat(32) })).toBe(true);
    expect(ok(clientErrorRequestSchema, { ...base, osVersion: '😀'.repeat(32) })).toBe(true);
    expect(ok(clientErrorRequestSchema, { ...base, osVersion: '😀'.repeat(33) })).toBe(false);
    expect(ok(clientErrorRequestSchema, { ...base, appVersion: '' })).toBe(false);
  });

  it('sayfalama sorgusu (1.8)', () => {
    const q = pageQuerySchema(PAGINATION.default);
    expect(q.parse({})).toEqual({ limit: 20 });
    expect(q.parse({ limit: '50', cursor: 'abc' })).toEqual({ limit: 50, cursor: 'abc' });
    expect(ok(q, { limit: '0' })).toBe(false);
    expect(ok(q, { limit: '51' })).toBe(false);
    expect(ok(q, { limit: 'abc' })).toBe(false);
    const w = pageQuerySchema(PAGINATION.wardrobe);
    expect(w.parse({})).toEqual({ limit: 60 });
    expect(ok(w, { limit: '100' })).toBe(true);
    expect(ok(w, { limit: '101' })).toBe(false);
  });
});

describe('yardımcılar', () => {
  it('mevsim eşikleri: ≥22 Yaz, 12..21.9 İlkbahar/Sonbahar, <12 Kış', () => {
    expect(seasonFromTempMax(22)).toBe('SUMMER');
    expect(seasonFromTempMax(21.9)).toBe('SPRING_AUTUMN');
    expect(seasonFromTempMax(12)).toBe('SPRING_AUTUMN');
    expect(seasonFromTempMax(11.9)).toBe('WINTER');
    expect(seasonFromTempMax(-5)).toBe('WINTER');
  });

  it('sürüm kontrolü (1.3): başlık yoksa veya bozuksa denetim yok', () => {
    expect(compareAppVersions('1.4.0', '1.10.0')).toBe(-1);
    expect(compareAppVersions('2.0.0', '1.99.99')).toBe(1);
    expect(compareAppVersions('1.0.0', '1.0.0')).toBe(0);
    expect(requiresAppUpdate('1.0.0', '1.0.1')).toBe(true);
    expect(requiresAppUpdate('1.0.1', '1.0.1')).toBe(false);
    expect(requiresAppUpdate(undefined, '9.9.9')).toBe(false);
    expect(requiresAppUpdate('1.0', '9.9.9')).toBe(false);
    expect(requiresAppUpdate('0.0.1', '0.0.0')).toBe(false);
    expect(() => compareAppVersions('1.0', '1.0.0')).toThrow(RangeError);
  });
});
