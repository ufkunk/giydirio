// Android 16 KB bellek sayfası denetimi (mimari 8.3, plan Y1c). EAS'ın ürettiği AAB'yi (veya
// APK'yı) Play'e yüklemeden önce yerelde ya da CI'da denetler; Android SDK, NDK, `zipalign` veya
// ek npm paketi gerekmez (zip okuyucu `native-licenses-lib.mjs`'ten, ELF okuyucu
// `check-16kb-lib.mjs`'ten).
//
//   node scripts/check-16kb.mjs <dosya>        -> 64 bit .so LOAD hizası (+ APK'da zip hizası)
//   ... --strict-32                            -> 32 bit ABI'ler de hata sayılır
//   ... --json                                 -> sonuçlar JSON (CI özeti için)
//
// Tür uzantıdan değil içerikten anlaşılır: kökte `AndroidManifest.xml` → APK (saklanan `.so`
// dosyalarının zip hizası da denetlenir), `base/manifest/AndroidManifest.xml` → AAB.
// Göreli yol, `npm run` ile çağrıldıysa komutun yazıldığı klasöre (`INIT_CWD`), değilse çalışma
// klasörüne göre çözülür; `npm run check:16kb -w @kombin/mobile -- ./app.aab` `kombin/`'de
// çalıştırılınca `kombin/app.aab`'ı okur.
//
// Çıkış kodu: 0 geçti; 1 hizası uymayan/okunamayan kütüphane var, hiç .so yok ya da uygun 64 bit
// kütüphane yok; 2 kullanım hatası (dosya yok, zip değil, AAB/APK değil). Play Console'un kendi
// uyumluluk denetimi yine esastır; bu betik yüklemeden önce erken uyarı verir.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkPackage, formatReport, summarize } from './check-16kb-lib.mjs';

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith('--')));
const files = args.filter((arg) => !arg.startsWith('--'));
const known = new Set(['--strict-32', '--json']);
const unknown = [...flags].filter((flag) => !known.has(flag));

if (files.length !== 1 || unknown.length > 0) {
  console.error(
    'Kullanım: node scripts/check-16kb.mjs <dosya.aab|dosya.apk> [--strict-32] [--json]',
  );
  if (unknown.length > 0) console.error(`Bilinmeyen seçenek: ${unknown.join(', ')}`);
  process.exit(2);
}

const file = resolve(process.env.INIT_CWD || process.cwd(), files[0]);
if (!existsSync(file)) {
  console.error(`Dosya bulunamadı: ${file}`);
  process.exit(2);
}

let checked;
try {
  checked = checkPackage(readFileSync(file), { strict32: flags.has('--strict-32') });
} catch (error) {
  console.error(`Arşiv okunamadı: ${file}: ${error.message}`);
  process.exit(2);
}
if (!checked.kind) {
  console.error(
    `AAB veya APK değil (AndroidManifest.xml ne kökte ne base/manifest/ altında): ${file}`,
  );
  process.exit(2);
}

const { kind, results } = checked;
const summary = summarize(results);
if (flags.has('--json')) {
  console.log(JSON.stringify({ file, kind, passed: summary.passed, results }, null, 2));
} else {
  console.log(formatReport(`${file} (${kind.toUpperCase()})`, results));
}
process.exit(summary.passed ? 0 : 1);
