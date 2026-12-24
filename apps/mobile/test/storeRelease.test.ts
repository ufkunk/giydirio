// Y1c: mağaza hazırlığı denetimleri.
// - Android 16 KB sayfa denetimi betiğinin node:test koşusu (`scripts/check-16kb-lib.test.mjs`;
//   .mjs Jest'te dönüşmez, bu yüzden ayrı süreçte koşar).
// - `eas.json`: AAB, kapalı test kanalı, gönderimler taslak (yayına alma kullanıcı onayıyla elle),
//   hizmet hesabı anahtarı yolu repoda yok.
// - React Native'in Android hedef SDK'sı Play şartının altında değil (mimari 8.3). Play şartı
//   (Y1d, 2026-12-17 doğrulandı): 31 Ağustos 2026'dan itibaren yeni uygulama ve güncellemeler
//   Android 16 (API 36) veya üstünü hedefler (support.google.com/googleplay/android-developer/
//   answer/11926878, developer.android.com/google/play/requirements/target-sdk). Sonraki eşik
//   duyurulunca bu sayı güncellenir.
//   Not: bu test RN kataloğundaki (libs.versions.toml) varsayılanı ölçer; AAB'deki gerçek
//   targetSdk Expo prebuild şablonundan gelir. RN varsayılanı; gerçek değer ilk EAS derlemesinde
//   doğrulanır (docs/play-kapali-test.md bölüm 3).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_ROOT = join(__dirname, '..');

type EasJson = {
  cli?: { version?: string; appVersionSource?: string };
  build?: Record<
    string,
    { extends?: string; android?: { buildType?: string }; [key: string]: unknown }
  >;
  submit?: Record<
    string,
    {
      android?: { track?: string; releaseStatus?: string; [key: string]: unknown };
      [key: string]: unknown;
    }
  >;
};

const easText = readFileSync(join(APP_ROOT, 'eas.json'), 'utf8');
const eas = JSON.parse(easText) as EasJson;

describe('Android 16 KB sayfa denetimi (scripts/check-16kb.mjs)', () => {
  it('saf parçaların ve komut satırının node:test koşusu temiz', () => {
    const output = execFileSync(
      process.execPath,
      ['--test', '--test-reporter=spec', 'scripts/check-16kb-lib.test.mjs'],
      { cwd: APP_ROOT, encoding: 'utf8' },
    );
    expect(output).toMatch(/fail 0/);
  }, 60_000);

  it('package.json betiği tanımlı', () => {
    const pkg = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['check:16kb']).toBe('node scripts/check-16kb.mjs');
    expect(pkg.scripts['test:16kb-lib']).toBe('node --test scripts/check-16kb-lib.test.mjs');
  });

  it('React Native varsayılan targetSdk Play şartının altında değil (en az 36, Android 16; RN varsayılanı, gerçek değer ilk EAS derlemesinde doğrulanır)', () => {
    const catalog = [APP_ROOT, join(APP_ROOT, '../..')]
      .map((root) => join(root, 'node_modules/react-native/gradle/libs.versions.toml'))
      .find((file) => existsSync(file));
    expect(catalog).toBeDefined();
    const targetSdk = /^targetSdk\s*=\s*"(\d+)"/m.exec(readFileSync(catalog ?? '', 'utf8'))?.[1];
    expect(Number(targetSdk)).toBeGreaterThanOrEqual(36);
  });
});

describe('eas.json (Play kapalı test hazırlığı)', () => {
  it('production ve kapalı test derlemeleri AAB üretir', () => {
    expect(eas.build?.production?.android?.buildType).toBe('app-bundle');
    expect(eas.build?.['kapali-test']?.extends).toBe('production');
  });

  it('sürüm kodu EAS sunucusunda tutulur ve her derlemede artar', () => {
    expect(eas.cli?.appVersionSource).toBe('remote');
    expect(eas.build?.production?.autoIncrement).toBe(true);
  });

  it('gönderim kanalları: iç test internal, kapalı test alpha, üretim production', () => {
    expect(eas.submit?.['ic-test']?.android?.track).toBe('internal');
    expect(eas.submit?.['kapali-test']?.android?.track).toBe('alpha');
    expect(eas.submit?.production?.android?.track).toBe('production');
  });

  it("her gönderim taslak olarak yüklenir (yayına alma Play Console'da kullanıcı onayıyla)", () => {
    for (const profile of Object.values(eas.submit ?? {})) {
      expect(profile.android?.releaseStatus).toBe('draft');
    }
  });

  it("hizmet hesabı anahtarı ve gizli bilgi eas.json'da yok (anahtar EAS'ta saklanır)", () => {
    expect(easText).not.toMatch(/serviceAccountKeyPath|private_key|ascApiKey|password/i);
  });

  it('.gitignore hizmet hesabı anahtarını ve derleme çıktılarını dışlar', () => {
    const ignore = readFileSync(join(APP_ROOT, '.gitignore'), 'utf8');
    expect(ignore).toMatch(/^\*service-account\*\.json$/m);
    expect(ignore).toMatch(/^\*\.aab$/m);
  });
});
