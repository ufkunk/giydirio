// Y1b: Gradle ile inen yerel kütüphanelerin lisans listesi (KOMBIN-YASAL-06). Betiğin saf
// parçaları node:test ile sınanır (`scripts/native-licenses-lib.test.mjs`; .mjs Jest'te dönüşmez);
// burada o koşu ve uygulamadaki birleştirme (`withNativeLicenses`) denetlenir.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { parseLicenseData, withNativeLicenses } from '../src/licenses/catalog';
import licenseData from '../src/licenses/licenseData.json';
import nativeLicenseData from '../src/licenses/nativeLicenseData.json';

const APP_ROOT = join(__dirname, '..');

const NATIVE = {
  format: 1,
  android: {
    components: [
      {
        name: 'com.github.bumptech.glide:glide',
        version: '4.16.0',
        license: 'BSD-2-Clause AND Apache-2.0',
        copyright: 'Copyright 2014 Google, Inc. All rights reserved.',
        notice: '',
        textId: 0,
      },
      {
        name: 'androidx.core:core',
        version: '1.16.0',
        license: 'Apache-2.0',
        copyright: 'Copyright (c) The Android Open Source Project',
        notice: '',
        textId: 1,
      },
    ],
    texts: ['Glide lisans metni', 'Apache License\nVersion 2.0, January 2004'],
  },
  ios: null,
};

describe('yerel lisans taraması (betik)', () => {
  it('saf parçaların node:test koşusu temiz (Gradle çıktısı, POM → SPDX, jar/aar, --check farkı)', () => {
    const output = execFileSync(
      process.execPath,
      ['--test', '--test-reporter=spec', 'scripts/native-licenses-lib.test.mjs'],
      { cwd: APP_ROOT, encoding: 'utf8' },
    );
    expect(output).toMatch(/fail 0/);
  }, 60_000);

  it('iOS taraması istenince açık hata verir (S-255, iOS yayınından önce)', () => {
    let failure: unknown = null;
    try {
      execFileSync(process.execPath, ['scripts/scan-native-licenses.mjs', '--platform', 'ios'], {
        cwd: APP_ROOT,
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (error) {
      failure = error;
    }
    const { status, stderr } = failure as { status: number; stderr: string };
    expect(status).toBe(1);
    expect(stderr).toMatch(/henüz desteklenmiyor/);
  });
});

describe('uygulamada birleştirme', () => {
  it('paketteki yerel dosya geçerli; taranmamış platform bölümü null', () => {
    expect(nativeLicenseData.format).toBe(1);
    expect(() => withNativeLicenses(licenseData, nativeLicenseData, 'android')).not.toThrow();
    expect(withNativeLicenses(licenseData, { format: 1, android: null, ios: null }, 'ios')).toBe(
      licenseData,
    );
  });

  it('platformun bölümü JS listesine aynı sırayla katılır, metinler doğru bağlanır', () => {
    const catalog = parseLicenseData(withNativeLicenses(licenseData, NATIVE, 'android'));
    const js = parseLicenseData(licenseData);
    expect(catalog.components.length).toBe(js.components.length + 2);
    const keys = catalog.components.map((c) => c.name.replace(/^@/, '').toLowerCase());
    expect([...keys].sort((a, b) => a.localeCompare(b, 'en'))).toEqual(keys);
    const glide = catalog.components.find((c) => c.name === 'com.github.bumptech.glide:glide');
    expect(glide?.text).toBe('Glide lisans metni');
    expect(glide?.key).toBe('com.github.bumptech.glide:glide@4.16.0');
    const core = catalog.components.find((c) => c.name === 'androidx.core:core');
    expect(core?.text).toMatch(/^Apache License/);
    // JS satırlarının metni kaymaz.
    const rn = catalog.components.find((c) => c.name === 'react-native');
    expect(rn?.text).toBe(js.components.find((c) => c.name === 'react-native')?.text);
    // Diğer platform yerel satırları görmez.
    expect(parseLicenseData(withNativeLicenses(licenseData, NATIVE, 'ios')).components.length).toBe(
      js.components.length,
    );
  });

  it('Google bileşenleri yalnız Android katalogunda, ayrı listede; bozuk satır hata hâli', () => {
    const terms = {
      terms: 'Android Software Development Kit License',
      termsUrl: 'https://developer.android.com/studio/terms',
    };
    const section = {
      ...NATIVE.android,
      google: [{ name: 'play-services-location', version: '21.3.0', ...terms }],
    };
    const native = { format: 1, android: section, ios: section };
    const android = parseLicenseData(withNativeLicenses(licenseData, native, 'android'));
    expect(android.google).toEqual([
      {
        key: 'google:play-services-location@21.3.0',
        name: 'play-services-location',
        version: '21.3.0',
        license: terms.terms,
        termsUrl: terms.termsUrl,
      },
    ]);
    expect(android.components.some((c) => c.name === 'play-services-location')).toBe(false);
    expect(parseLicenseData(withNativeLicenses(licenseData, native, 'ios')).google).toEqual([]);
    expect(parseLicenseData(licenseData).google).toEqual([]);
    // Yerel açık kaynak satırı yokken de Google listesi katılır.
    const onlyGoogle = {
      format: 1,
      android: { components: [], texts: [], google: section.google },
    };
    expect(
      parseLicenseData(withNativeLicenses(licenseData, onlyGoogle, 'android')).google,
    ).toHaveLength(1);
    // Adres developer.android.com (https) değilse ya da ad boşsa okunmaz.
    for (const bad of [
      {
        name: 'x',
        version: '1',
        terms: 'T',
        termsUrl: 'http://developer.android.com/studio/terms',
      },
      { name: 'x', version: '1', terms: 'T', termsUrl: 'https://ornek.test/terms' },
      { name: '', version: '1', ...terms },
    ]) {
      const broken = { format: 1, android: { ...NATIVE.android, google: [bad] } };
      expect(() => parseLicenseData(withNativeLicenses(licenseData, broken, 'android'))).toThrow();
    }
    expect(() =>
      withNativeLicenses(
        licenseData,
        { format: 1, android: { ...NATIVE.android, google: 'x' } },
        'android',
      ),
    ).toThrow();
  });

  it('bozuk yerel dosya hata hâline düşer (eksik liste gösterilmez)', () => {
    expect(() => withNativeLicenses(licenseData, {}, 'android')).toThrow();
    expect(() =>
      withNativeLicenses(licenseData, { format: 1, android: { components: 'x' } }, 'android'),
    ).toThrow();
  });
});
