// Yerel (Gradle / CocoaPods) kütüphanelerin lisans listesi (KOMBIN-YASAL-06, Y-09/Y-10; Y1b,
// M6c Ö-3). `build-licenses.mjs` npm ağacını tarar; Gradle ile ayrıca inen kütüphaneler (ör.
// `expo-image`'in Glide'ı, `expo-location`'ın Play Services'i, OkHttp, AndroidX, Kotlin) npm'de
// görünmez, onları bu betik ekler. Çıktı `src/licenses/nativeLicenseData.json` (platform başına
// bölüm); uygulama yalnız kendi platformunun bölümünü JS listesiyle birleştirip gösterir
// (`catalog.ts`).
//
//   node scripts/scan-native-licenses.mjs                    -> expo prebuild (android) + Gradle +
//                                                               android bölümü yazılır
//   node scripts/scan-native-licenses.mjs --check            -> aynı tarama; dosya uyuşmuyorsa çıkış 1
//   ... --report <json>                                      -> hazır Gradle raporu (prebuild ve
//                                                               Gradle koşmaz; CI adımları ayrılabilir)
//   ... --skip-prebuild                                      -> mevcut android/ klasörü kullanılır
//   ... --report-out <json>                                  -> Gradle raporunun yazılacağı yer
//                                                               (varsayılan dist/native-license-scan/)
//   ... --platform ios                                       -> henüz desteklenmiyor: çıkış 1
//
// Ön koşullar (Android): Node 22, `npm ci` yapılmış çalışma alanı, JDK 17, Android SDK
// (`ANDROID_HOME`), ağ (Gradle bağımlılıkları Google Maven / Maven Central'dan iner; önbellek
// `~/.gradle/caches/modules-2`). Yayın derlemesi bu betik `--check` ile geçmeden yapılmaz.
//
// Kurallar `native-licenses-lib.mjs`'te: POM lisansı SPDX'e eşlenir; lisans ya da telif
// belirlenemeyen koordinat HATA verir (elle bakılıp `NATIVE_OVERRIDES`'a eklenir); `node_modules`
// altındaki yerel Maven depolarından gelen modüller npm paketiyle listede sayılır;
// `com.google.android.gms` yapıtları (Google'ın Android SDK şartı, açık kaynak değil) HATA
// sayılmaz, bölümün `google` listesine ayrılır (karar 55; Y-09 "GOOGLE BİLEŞENLERİ").
//
// iOS tasarımı (S-255 sonrası, henüz yazılmadı): `expo prebuild --platform ios` + `pod install`
// macOS ister (EAS derlemesinde ya da macOS işçisinde koşar). CocoaPods her pod'un lisans metnini
// `ios/Pods/Target Support Files/Pods-<hedef>/Pods-<hedef>-acknowledgements.plist` içine toplar;
// `Podfile.lock` sürümleri verir. Podspec'i `node_modules` altında olan pod'lar npm paketiyle
// listede sayılır; kalanlar (ör. SDWebImage, libavif) `ios` bölümüne aynı kurallarla yazılır.
// Bu yapılana kadar `ios` bölümü `null` kalır ve iOS yayın denetimi bilerek başarısız olur.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  IOS_NOT_SUPPORTED,
  buildNativeEntries,
  diffSections,
  parseNativeReport,
  quoteForCmd,
  serializeNativeData,
  toSection,
  undoPrebuildScripts,
} from './native-licenses-lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..');
const out = resolve(appRoot, 'src/licenses/nativeLicenseData.json');
const jsData = resolve(appRoot, 'src/licenses/licenseData.json');
const initScript = resolve(here, 'native-licenses.init.gradle');
const defaultReport = resolve(appRoot, 'dist/native-license-scan/android-report.json');
const STANDARD_IDS = ['Apache-2.0', 'MIT', 'BSD-2-Clause', 'BSD-3-Clause'];

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

function standardTexts() {
  const texts = {};
  for (const id of STANDARD_IDS) {
    texts[id] = readFileSync(join(here, 'license-texts', `${id}.txt`), 'utf8')
      .replace(/\r\n?/g, '\n')
      .replace(/\n+$/, '');
  }
  return texts;
}

/** Windows'ta Ctrl+C ile biten sürecin çıkış kodu (STATUS_CONTROL_C_EXIT). */
const WINDOWS_CTRL_C_EXIT = 0xc000013a;

/** SIGINT/SIGHUP iletilmeden önce, uçbirimden sinyal almış alt sürece tanınan süre. */
const FORWARD_DELAY_MS = 1000;

const signalExitCode = (signal) => 128 + (constants.signals[signal] ?? 0);

/**
 * Alt süreç sinyalle bittiyse 128 + sinyal numarası, yoksa `undefined` (olağan hata, betik 1 ile
 * çıkar). Sinyali kendisi yakalayan süreçler (JVM, kabuk) bunu çıkış koduyla bildirir (130, 143).
 */
function interruptedExitCode(code, signal) {
  if (signal) return signalExitCode(signal);
  if (code === WINDOWS_CTRL_C_EXIT) return signalExitCode('SIGINT');
  return Object.values(constants.signals).includes(code - 128) ? code : undefined;
}

/**
 * Linux/macOS'ta (CI) kabuksuz çalışır, argümanlar olduğu gibi geçer. Windows'ta `npx` (.cmd) ve
 * `gradlew.bat` yalnız cmd ile çalışabildiği için kabuk kullanılır; argümanlar `quoteForCmd` ile
 * tırnaklanır (boşluklu yollar bölünmez). Eşzamansızdır: `spawnSync` beklerken sinyal
 * dinleyicileri çalışamaz. Hatanın `exitCode`'u yalnız sinyalle kesilmede doludur.
 */
export function run(command, args, cwd, label) {
  const windows = process.platform === 'win32';
  const finalArgs = windows ? args.map(quoteForCmd) : args;
  console.log(`> ${command} ${finalArgs.join(' ')}`);
  return new Promise((done, reject) => {
    const child = spawn(windows ? quoteForCmd(command) : command, finalArgs, {
      cwd,
      stdio: 'inherit',
      shell: windows,
      env: { ...process.env, CI: process.env.CI ?? '1', EXPO_NO_TELEMETRY: '1' },
    });
    // Yalnız bu sürece gönderilen sinyal (`kill -INT <pid>`) alt sürece iletilir. Uçbirimde Ctrl+C
    // ve pencere kapanması alt sürece zaten gider; ikinci kez gitmesin diye SIGINT/SIGHUP kısa bir
    // bekleme sonunda, alt süreç hâlâ çalışıyorsa bir kez iletilir. SIGTERM hemen iletilir.
    // Windows'ta `child.kill` sinyal değil zorla kapatmadır (cmd ölür, torunları kalır); orada
    // SIGINT/SIGHUP dinlenmez. Bu yüzden Windows'ta Gradle adımında Ctrl+C betiği 130 vermeden hemen
    // bitirir; package.json o ana kadar geri yazılmış olduğundan bu zararsızdır.
    // SIGHUP alt sürece SIGTERM olarak gider: npx'in SIGHUP'ı kendi alt sürecine iletmeyip ölmesi,
    // `expo prebuild`'in de sahipsiz sürmesi olasıdır. Çıkış kodu yine 129'dur (`received`).
    let received = null;
    const timers = [];
    const listeners = (windows ? ['SIGTERM'] : ['SIGTERM', 'SIGINT', 'SIGHUP']).map((signal) => {
      const forwarded = signal === 'SIGHUP' ? 'SIGTERM' : signal;
      let scheduled = false;
      const forward = () => {
        received ??= signal;
        if (signal === 'SIGTERM') child.kill(signal);
        else if (!scheduled) timers.push(setTimeout(() => child.kill(forwarded), FORWARD_DELAY_MS));
        scheduled = true;
      };
      return [signal, forward];
    });
    for (const [signal, forward] of listeners) process.on(signal, forward);
    const settle = (error) => {
      for (const timer of timers) clearTimeout(timer);
      for (const [signal, forward] of listeners) process.off(signal, forward);
      if (error) reject(error);
      else done();
    };
    child.once('error', (error) => settle(new Error(`${label} başlatılamadı (${error.message}).`)));
    child.once('close', (code, signal) => {
      // Sinyal alındıysa alt süreç 0 ya da 1 ile bitse de koşu kesilmiş sayılır.
      if (received) return settle(new InterruptedError(received));
      if (code === 0) return settle(null);
      const error = new Error(`${label} başarısız (çıkış ${code ?? signal}).`);
      error.exitCode = interruptedExitCode(code, signal);
      return settle(error);
    });
  });
}

/** Koşu Ctrl+C ya da başka bir sinyalle kesildi; çıkış kodu 128 + sinyal numarası. */
export class InterruptedError extends Error {
  constructor(signal) {
    super(`Tarama kesildi (${signal}); lisans dosyası yazılmadı.`);
    this.exitCode = signalExitCode(signal);
  }
}

const GUARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];

/**
 * `action` sırasında prebuild'in package.json'da yaptığı değişikliği geri alır: iş bitince, hata
 * verince ve sinyal gelince. Sinyalde hemen (pencere kapanırsa süre azdır), alt süreç bitince bir
 * kez daha bakılır (o arada yazmış olabilir). Kesilen koşu `InterruptedError` verir.
 */
export async function withPackageJsonRestored(
  packagePath,
  action,
  { signals = process, warn = console.warn } = {},
) {
  const before = readFileSync(packagePath, 'utf8');
  let interrupted = null;
  const restore = () => {
    try {
      const current = readFileSync(packagePath, 'utf8');
      const { status, text } = undoPrebuildScripts(before, current);
      if (text !== current) writeFileSync(packagePath, text);
      if (status === 'merged') {
        warn('Uyarı: package.json koşu sırasında düzenlenmiş; yalnız prebuild değişikliği alındı.');
      } else if (status === 'repaired') {
        warn('Uyarı: package.json boş ya da yarım kalmış; koşudan önceki içerik geri yazıldı.');
      } else if (status === 'unreadable') {
        warn('Uyarı: package.json koşudan önce de geçersizdi, dokunulmadı; elle bakın.');
      }
    } catch (error) {
      warn(`Uyarı: package.json geri yazılamadı (${error.message}); elle bakın.`);
    }
  };
  const listeners = GUARDED_SIGNALS.map((signal) => [
    signal,
    () => {
      interrupted ??= signal;
      restore();
    },
  ]);
  for (const [signal, listener] of listeners) signals.on(signal, listener);
  try {
    await action();
  } catch (error) {
    if (!interrupted) throw error;
  } finally {
    restore();
    for (const [signal, listener] of listeners) signals.off(signal, listener);
  }
  if (interrupted) throw new InterruptedError(interrupted);
}

/** `root`, `runCommand` ve `guard` yalnız testte değiştirilir. */
export async function gradleReport(
  reportOut,
  skipPrebuild,
  { root = appRoot, runCommand = run, guard = {} } = {},
) {
  const androidDir = join(root, 'android');
  if (!skipPrebuild) {
    await withPackageJsonRestored(
      join(root, 'package.json'),
      () =>
        runCommand(
          'npx',
          ['expo', 'prebuild', '--platform', 'android', '--no-install', '--clean'],
          root,
          'expo prebuild',
        ),
      guard,
    );
  }
  if (!existsSync(androidDir)) throw new Error('android/ yok: önce expo prebuild gerekir.');
  // Windows'ta `.\` şart: NoDefaultCurrentDirectoryInExePath ayarlıysa cmd geçerli klasöre bakmaz.
  const gradlew = process.platform === 'win32' ? '.\\gradlew.bat' : './gradlew';
  await runCommand(
    gradlew,
    [
      '--no-daemon',
      '--no-configuration-cache',
      '--console=plain',
      '-I',
      initScript,
      ':app:kombinNativeLicenseReport',
      `-PkombinNativeReport=${reportOut}`,
    ],
    androidDir,
    'Gradle lisans raporu',
  );
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(name);
  const option = (name) => {
    const at = args.indexOf(name);
    return at >= 0 && args[at + 1] ? args[at + 1] : null;
  };
  const fail = (message, code = 1) => {
    console.error(message);
    process.exit(code);
  };
  try {
    const platform = option('--platform') ?? 'android';
    if (platform === 'ios') fail(IOS_NOT_SUPPORTED);
    if (platform !== 'android') fail(`Bilinmeyen platform: ${platform}`);

    let reportPath = option('--report');
    if (reportPath) reportPath = resolve(reportPath);
    else {
      reportPath = resolve(option('--report-out') ?? defaultReport);
      await gradleReport(reportPath, flag('--skip-prebuild'));
    }
    const report = parseNativeReport(readFileSync(reportPath, 'utf8'));
    const jsNames = new Set(readJson(jsData).components.map((row) => row.name));
    const { entries, google, problems, warnings, skipped } = buildNativeEntries({
      report,
      readFile: (path) => readFileSync(path),
      jsNames,
      standardTexts: standardTexts(),
    });
    for (const line of warnings) console.warn(`Uyarı: ${line}`);
    console.log(`npm listesiyle örtüşen / kod içermeyen: ${skipped.length} modül.`);
    if (problems.length > 0) {
      fail(`Yerel lisans listesi üretilemedi:\n- ${problems.join('\n- ')}`);
    }
    const current = existsSync(out) ? readJson(out) : { format: 1, android: null, ios: null };
    const next = toSection(entries, google);
    // [Doğrulanacak] Google şartlarının adı/adresi POM'dan gelir; ilk gerçek koşuda maketle
    // (g6-lisans-2) karşılaştırılsın diye yazdırılır (native-licenses-lib.mjs "Google bileşenleri").
    for (const row of google) {
      console.log(`Google bileşeni: ${row.name}@${row.version} · ${row.terms} · ${row.termsUrl}`);
    }
    if (flag('--check')) {
      const diff = diffSections(current.android ?? null, next);
      if (!diff.same) {
        const lines = [
          ...diff.added.map((key) => `+ ${key}`),
          ...diff.removed.map((key) => `- ${key}`),
          ...diff.changed.map((key) => `~ ${key}`),
        ];
        fail(
          `src/licenses/nativeLicenseData.json (android) Gradle bağımlılıklarıyla uyuşmuyor` +
            `${current.android ? '' : ' (bölüm hiç üretilmemiş)'}:\n${lines.join('\n')}\n` +
            'Yeniden üret: npm run licenses:native -w @kombin/mobile',
        );
      }
      console.log(`Yerel lisans listesi (android) uyuşuyor (${entries.length} bileşen).`);
      console.warn(`Uyarı: ${IOS_NOT_SUPPORTED}`);
    } else {
      writeFileSync(out, serializeNativeData({ android: next, ios: current.ios ?? null }));
      console.log(`${entries.length} yerel bileşen yazıldı: src/licenses/nativeLicenseData.json`);
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error), error?.exitCode);
  }
}
