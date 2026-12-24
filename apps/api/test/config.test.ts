import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ConfigError, isPlaceholderSecret, loadConfig } from '../src/config.ts';

const KEY_A = 'Zq8vN3xL0pR7tW2yB5mC9dF4gH6jK1sQ';
const KEY_B = 'Pf3Lk9Qw2Er7Ty5Ui8Op1As4Df6Gh0Jz';
const KEY_C = 'Mn7Bv4Cx1Zl9Kj2Hg5Fd8Sa3Qw6Er0Ty';

const VALID: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://kombin:sifre@kombin-postgres:5432/kombin',
  KOMBIN_DOMAIN: 'giydirio.example.net',
  KOMBIN_IP_HMAC_KEY: KEY_A,
  KOMBIN_CODE_HMAC_KEY: KEY_B,
  KOMBIN_EMAIL_BLOCK_HMAC_KEY: KEY_C,
  TRUST_PROXY: '172.30.20.10',
  KOMBIN_SUPPORT_EMAIL: 'destek@giydirio.net',
  KOMBIN_EMAIL_TRANSPORT: 'disabled',
};

function problems(env: NodeJS.ProcessEnv): string[] {
  try {
    loadConfig(env);
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return (err as ConfigError).problems;
  }
  throw new Error('ConfigError bekleniyordu');
}

describe('yapılandırma doğrulama (K3)', () => {
  it('geçerli ortamı okur ve varsayılanları uygular', () => {
    const config = loadConfig(VALID);
    expect(config).toMatchObject({
      nodeEnv: 'production',
      host: '0.0.0.0',
      port: 3000,
      logLevel: 'info',
      trustProxy: ['172.30.20.10'],
      domain: 'giydirio.example.net',
      publicBaseUrl: 'https://giydirio.example.net',
      panelKey: null,
      supportEmail: 'destek@giydirio.net',
      emailDailyLimit: 300,
      emailDayTz: 'UTC',
      mediaQuotaBytes: 23_622_320_128,
      minFreePercent: 10,
      minAppVersion: '0.0.0',
    });
  });

  it('eksik zorunlu değişkenleri adıyla listeler, değer yazmaz', () => {
    const list = problems({ KOMBIN_IP_HMAC_KEY: 'kisa-gizli-deger' });
    const names = list.map((p) => p.split(':')[0]);
    expect(names).toEqual(
      expect.arrayContaining([
        'NODE_ENV',
        'DATABASE_URL',
        'KOMBIN_DOMAIN',
        'KOMBIN_IP_HMAC_KEY',
        'KOMBIN_CODE_HMAC_KEY',
        'KOMBIN_EMAIL_BLOCK_HMAC_KEY',
      ]),
    );
    expect(list.join('\n')).not.toContain('kisa-gizli-deger');
  });

  it("DATABASE_URL 'options' parametresi içeremez; diğer parametreler serbest (Y1o K-3)", () => {
    const base = VALID.DATABASE_URL!;
    for (const url of [
      `${base}?options=-c%20TimeZone%3DEurope%2FIstanbul`,
      `${base}?sslmode=disable&OPTIONS=-c%20x%3Dy`,
      `${base}?options=`,
    ]) {
      const list = problems({ ...VALID, DATABASE_URL: url });
      expect(list).toHaveLength(1);
      expect(list[0]).toMatch(/^DATABASE_URL:.*options/);
    }
    expect(loadConfig({ ...VALID, DATABASE_URL: `${base}?sslmode=disable` }).databaseUrl).toBe(
      `${base}?sslmode=disable`,
    );
  });

  it('KOMBIN_MIN_APP_VERSION açılışta semver olarak doğrulanır (K-4)', () => {
    expect(problems({ ...VALID, KOMBIN_MIN_APP_VERSION: 'v1.2' })[0]).toMatch(
      /^KOMBIN_MIN_APP_VERSION:/,
    );
    expect(problems({ ...VALID, KOMBIN_MIN_APP_VERSION: '1.02.0' })[0]).toMatch(
      /^KOMBIN_MIN_APP_VERSION:/,
    );
    expect(loadConfig({ ...VALID, KOMBIN_MIN_APP_VERSION: '1.4.0' }).minAppVersion).toBe('1.4.0');
  });

  it('KOMBIN_MEDIA_DIR (K5): varsayılan /data/media, göreli yol reddedilir', () => {
    expect(loadConfig(VALID).mediaDir).toBe('/data/media');
    expect(problems({ ...VALID, KOMBIN_MEDIA_DIR: 'medya' })[0]).toMatch(/^KOMBIN_MEDIA_DIR:/);
    expect(loadConfig({ ...VALID, KOMBIN_MEDIA_DIR: '/srv/medya' }).mediaDir).toBe('/srv/medya');
  });

  it('boş KOMBIN_SUPPORT_EMAIL ve KOMBIN_PANEL_KEY "verilmedi" sayılır', () => {
    const config = loadConfig({ ...VALID, KOMBIN_SUPPORT_EMAIL: '', KOMBIN_PANEL_KEY: '' });
    expect(config.supportEmail).toBeNull();
    expect(config.panelKey).toBeNull();
    expect(problems({ ...VALID, KOMBIN_SUPPORT_EMAIL: '<destek-adresi>' })[0]).toMatch(
      /^KOMBIN_SUPPORT_EMAIL:/,
    );
    expect(problems({ ...VALID, KOMBIN_PANEL_KEY: 'kisa' })[0]).toMatch(/^KOMBIN_PANEL_KEY:/);
  });

  it('üretimde yer tutucu ve birbirinin aynı anahtarlar reddedilir', () => {
    const placeholder = '<rastgele-anahtar>-<rastgele-anahtar>-x';
    expect(problems({ ...VALID, KOMBIN_CODE_HMAC_KEY: placeholder })).toEqual([
      expect.stringMatching(/^KOMBIN_CODE_HMAC_KEY:/),
    ]);
    expect(problems({ ...VALID, KOMBIN_CODE_HMAC_KEY: KEY_A })[0]).toMatch(/farklı olmalı/);
    // Geliştirmede yer tutucu kontrolü yapılmaz (uzunluk yine zorunlu).
    expect(
      loadConfig({ ...VALID, NODE_ENV: 'development', KOMBIN_CODE_HMAC_KEY: KEY_A }).codeHmacKey,
    ).toBe(KEY_A);
    expect(isPlaceholderSecret('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')).toBe(true);
    expect(isPlaceholderSecret(KEY_A)).toBe(false);
  });

  it('TRUST_PROXY, KOMBIN_DOMAIN, KOMBIN_EMAIL_DAY_TZ ve sayılar doğrulanır', () => {
    expect(problems({ ...VALID, TRUST_PROXY: 'caddy' })[0]).toMatch(/^TRUST_PROXY:/);
    expect(problems({ ...VALID, KOMBIN_DOMAIN: 'https://giydirio.net/' })[0]).toMatch(
      /^KOMBIN_DOMAIN:/,
    );
    expect(problems({ ...VALID, KOMBIN_EMAIL_DAY_TZ: 'Mars/Olympus' })[0]).toMatch(
      /^KOMBIN_EMAIL_DAY_TZ:/,
    );
    expect(problems({ ...VALID, PORT: '70000' })[0]).toMatch(/^PORT:/);
    expect(problems({ ...VALID, KOMBIN_MIN_FREE_PERCENT: '101' })[0]).toMatch(
      /^KOMBIN_MIN_FREE_PERCENT:/,
    );
    expect(loadConfig({ ...VALID, KOMBIN_DOMAIN: 'localhost:3000' }).publicBaseUrl).toBe(
      'https://localhost:3000',
    );
  });

  it('üretimde TRUST_PROXY zorunlu ve dar olmalı (Ö1)', () => {
    const { TRUST_PROXY: _omit, ...withoutProxy } = VALID;
    expect(problems(withoutProxy)).toEqual([expect.stringMatching(/^TRUST_PROXY: .*zorunlu/)]);
    expect(problems({ ...VALID, TRUST_PROXY: '' })[0]).toMatch(/^TRUST_PROXY:/);
    for (const wide of [
      'loopback',
      'linklocal',
      'uniquelocal',
      '0.0.0.0/0',
      '::/0',
      '0.0.0.0',
      '10.0.0.0/8',
      '172.30.0.0/16',
      '172.30.20.10,uniquelocal',
      'fd00::/8',
    ]) {
      expect(problems({ ...VALID, TRUST_PROXY: wide }), wide).toEqual([
        expect.stringMatching(/^TRUST_PROXY:/),
      ]);
    }
    for (const narrow of [
      '172.30.20.10',
      '172.30.20.0/24',
      '172.30.20.10, 172.30.20.11',
      'fd00::10',
    ]) {
      expect(
        loadConfig({ ...VALID, TRUST_PROXY: narrow }).trustProxy.length,
        narrow,
      ).toBeGreaterThan(0);
    }
    // Geliştirmede verilmezse loopback; geniş değer de kabul (yerel compose).
    expect(loadConfig({ ...withoutProxy, NODE_ENV: 'development' }).trustProxy).toEqual([
      'loopback',
    ]);
    expect(loadConfig({ ...VALID, NODE_ENV: 'test', TRUST_PROXY: 'loopback' }).trustProxy).toEqual([
      'loopback',
    ]);
  });

  it('e-posta gönderimi (K4): üretimde açık seçim, brevo anahtar ister, console yalnız geliştirmede', () => {
    const { KOMBIN_EMAIL_TRANSPORT: _omit, ...withoutTransport } = VALID;
    expect(problems(withoutTransport)).toEqual([expect.stringMatching(/^KOMBIN_EMAIL_TRANSPORT:/)]);
    expect(problems({ ...VALID, KOMBIN_EMAIL_TRANSPORT: 'console' })[0]).toMatch(
      /^KOMBIN_EMAIL_TRANSPORT:/,
    );
    expect(problems({ ...VALID, KOMBIN_EMAIL_TRANSPORT: 'smtp' })[0]).toMatch(
      /^KOMBIN_EMAIL_TRANSPORT:/,
    );
    expect(problems({ ...VALID, KOMBIN_EMAIL_TRANSPORT: 'brevo' })).toEqual([
      expect.stringMatching(/^KOMBIN_BREVO_API_KEY:/),
    ]);
    expect(
      problems({
        ...VALID,
        KOMBIN_EMAIL_TRANSPORT: 'brevo',
        KOMBIN_BREVO_API_KEY: '<brevo-anahtari>',
      }),
    ).toEqual([expect.stringMatching(/^KOMBIN_BREVO_API_KEY:/)]);
    const brevo = loadConfig({
      ...VALID,
      KOMBIN_EMAIL_TRANSPORT: 'brevo',
      KOMBIN_BREVO_API_KEY: KEY_A,
    });
    expect(brevo).toMatchObject({
      emailTransport: 'brevo',
      brevoApiKey: KEY_A,
      emailFrom: 'bildirim@giydirio.example.net',
    });
    expect(loadConfig({ ...withoutTransport, NODE_ENV: 'development' }).emailTransport).toBe(
      'console',
    );
    expect(loadConfig({ ...VALID, KOMBIN_EMAIL_FROM: 'posta@giydirio.net' }).emailFrom).toBe(
      'posta@giydirio.net',
    );
  });

  it('env.example olduğu kopyalanırsa süreç başlamaz (yer tutucular yakalanır)', () => {
    const example = parseEnv(
      readFileSync(path.resolve(import.meta.dirname, '../../../env.example'), 'utf8'),
    );
    const names = problems({ ...example, NODE_ENV: 'production' }).map((p) => p.split(':')[0]);
    expect(names).toEqual(
      expect.arrayContaining([
        'DATABASE_URL',
        'KOMBIN_DOMAIN',
        'KOMBIN_IP_HMAC_KEY',
        'KOMBIN_CODE_HMAC_KEY',
        'KOMBIN_EMAIL_BLOCK_HMAC_KEY',
      ]),
    );
  });
});
