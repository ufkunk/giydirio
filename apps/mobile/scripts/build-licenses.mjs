// Açık kaynak lisans listesini (KOMBIN-YASAL-06, Y-09/Y-10) uygulama paketinin içeriğinden üretir.
//   node apps/mobile/scripts/build-licenses.mjs            -> paket derlenir (expo export, source map),
//                                                            src/licenses/licenseData.json yazılır
//   node apps/mobile/scripts/build-licenses.mjs --check    -> aynı tarama; dosya uyuşmuyorsa çıkış 1
//   node apps/mobile/scripts/build-licenses.mjs --verify   -> hızlı denetim (derlemesiz; jest koşar)
//   ... --bundle-dir <klasör>                              -> hazır export çıktısı kullanılır
// Liste elle düzenlenmez ("Liste elle tutulmaz"); bağımlılık değişince yeniden üretilir. Yayın
// derlemesinden önce `--check` koşar (paketteki bağımlılık listesiyle karşılaştırma, gereksinim testi);
// `--verify` her jest koşusunda koşar (test/licenses.test.tsx) ama dar bir denetimdir: yalnız
// doğrudan ve yerel kodlu bağımlılıkların kurulu sürümleriyle listede olduğunu ve listedeki her
// satırın kurulu bir pakete karşılık geldiğini sınar. Yalnız JS paketine dolaylı giren paketleri
// (source map'ten gelenler) bilemez; onları yalnız `--check` yakalar.
//
// Kapsam ("uygulama paketine giren bütün üçüncü taraf bileşenler"):
// - JavaScript paketi: iOS ve Android Metro paketlerinin source map'lerindeki her `node_modules`
//   paketi (pakete gerçekten giren kod; jest, eslint, Metro'nun kendisi gibi derleme araçları girmez).
// - Yerel kod: üretim bağımlılık ağacında (`dependencies`) yerel kodu olan paketler (`android/`,
//   `ios/`, `*.podspec`, `expo-module.config.json`); autolinking bunları uygulamaya bağlar.
// - `apps/mobile/package.json` `dependencies` alanındaki her paket.
// - Kendi paketlerimiz (`@kombin/*`) üçüncü taraf değildir, listeye girmez.
// - Derleme araçları (`BUILD_TOOLS`) listeye girmez. Source map'te yalnız paketleyicinin eklediği
//   modül sistemi başlangıcıyla görünürler (ör. `@expo/cli/build/metro-require/require.js`); bu kod
//   `expo` ile aynı sahip ve lisanstadır (MIT, 650 Industries) ve `expo` satırı listededir.
// - Gradle / CocoaPods ile ayrıca inen yerel kütüphaneler (ör. Glide, SDWebImage) npm ağacında
//   görünmez; onları `scripts/scan-native-licenses.mjs` tarar ve `src/licenses/nativeLicenseData.json`
//   dosyasına yazar (Y1b; Android hazır, iOS S-255 sonrası). Uygulama iki dosyayı birleştirir.
//
// Kurallar:
// - Lisans adı `package.json` `license` alanıdır (SPDX). Lisans metni paketin kendi dosyasından
//   (LICENSE / LICENCE / COPYING ...) birebir alınır; telif satırları bu metinden ayıklanır. NOTICE
//   dosyası varsa o da eklenir (Apache-2.0 madde 4).
// - Paket lisans dosyası göndermiyorsa ve lisans MIT / ISC / 0BSD ise SPDX'teki standart metin
//   kullanılır (telif satırı `author` alanından, yoksa `KNOWN_COPYRIGHTS`'tan kurulur,
//   `standardText: true`; ikisi de yoksa HATA). Başka lisansta dosya yoksa üretim HATA verir:
//   elle bakılmadan liste yayına gitmez.
// - Sıralama ada göre, `@` kapsam işaretine ve büyük/küçük harfe duyarsız (akis.md 6/20 açık nokta,
//   Panda önerisi): `@tanstack/react-query` "tanstack/react-query" gibi sıralanır. Aynı ad iki
//   sürümle pakete girdiyse iki satır olur.
// - Arka plan temizleme modeli (M1b / S-258 kararı bekleniyor) burada üretilmez: model pakete
//   eklenince `src/licenses/model.ts` içindeki `CLEANUP_MODEL` doldurulur.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..');
/** Metro source map yolları bu köke göredir (npm workspaces kökü). */
const workspaceRoot = resolve(appRoot, '../..');
const out = resolve(appRoot, 'src/licenses/licenseData.json');
const defaultScanDir = resolve(appRoot, 'dist/license-scan');

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** Paketleyici/derleme araçları: uygulama bileşeni sayılmaz (yukarıdaki kapsam notu). */
const BUILD_TOOLS = new Set(['@expo/cli', 'metro']);

/** Listeye girmeyen paketler: kendi paketlerimiz ve derleme araçları. */
function isExcluded(name) {
  return name.startsWith('@kombin/') || BUILD_TOOLS.has(name);
}

/** Node çözümlemesi: `fromDir`'den köke doğru `node_modules/<ad>`. */
function resolvePackageDir(fromDir, name) {
  let dir = fromDir;
  for (;;) {
    const candidate = join(dir, 'node_modules', name, 'package.json');
    if (existsSync(candidate)) return dirname(candidate);
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function licenseName(pkg) {
  if (typeof pkg.license === 'string') return pkg.license.trim();
  if (pkg.license && typeof pkg.license.type === 'string') return pkg.license.type.trim();
  if (Array.isArray(pkg.licenses)) {
    const names = pkg.licenses
      .map((entry) => (typeof entry === 'string' ? entry : entry?.type))
      .filter((name) => typeof name === 'string' && name.trim() !== '');
    if (names.length > 0) return names.length === 1 ? names[0] : `(${names.join(' OR ')})`;
  }
  return '';
}

function authorName(pkg) {
  const author = pkg.author;
  if (typeof author === 'string') return author.replace(/\s*[<(].*$/, '').trim();
  if (author && typeof author.name === 'string') return author.name.trim();
  return '';
}

const LICENSE_FILE = /^(licen[cs]e|copying)([-._].*)?$/i;
const NOTICE_FILE = /^notice([-._].*)?$/i;

function findFile(dir, pattern) {
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && pattern.test(entry.name))
    .map((entry) => entry.name)
    // Kararlı seçim: en kısa ad (LICENSE, LICENSE.md'den önce), sonra alfabetik.
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
  return files[0] ? join(dir, files[0]) : null;
}

/** Satır sonları LF, satır sonu boşlukları ve baştaki/sondaki boş satırlar atılır; içerik aynen. */
function normalizeText(text) {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .join('\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');
}

/**
 * "Copyright ..." / "©" ya da "(c)" ardından yıl veya "Copyright". Yalın "(c) " madde işareti
 * olabilir (Apache-2.0 4(c)); telif sayılmaz (Kugisaki Y1b Ö-2; native-licenses-lib.mjs ile aynı).
 */
const COPYRIGHT_LINE = /^\s*(copyright\b|©|\(c\)\s*(\d{4}|copyright\b))/i;

function copyrightOf(text) {
  const lines = text
    .split('\n')
    .filter((line) => COPYRIGHT_LINE.test(line))
    .map((line) => line.trim())
    // Lisans gövdesindeki genel cümleler telif bildirimi değildir.
    .filter((line) => !/copyright (notice|holders?|owner|license|and permission)/i.test(line));
  return [...new Set(lines)].join('\n');
}

// SPDX standart metinleri (yalnız dosyasız paketler için; https://spdx.org/licenses/).
const STANDARD_TEXTS = {
  MIT: `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`,
  ISC: `Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`,
  '0BSD': `Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`,
};

/**
 * Dosyasız ve `author` alanı boş paketlerin bilinen telif sahibi. Her biri aynı monorepo'dan gelen
 * ve lisans dosyası gönderen kardeş paketin telif satırıdır (elle bakıldı, 2026-12-17):
 * `@react-native/*` → react-native/LICENSE, `@radix-ui/*` → @radix-ui/react-slot/LICENSE.
 */
const KNOWN_COPYRIGHTS = [
  {
    match: (name) => name.startsWith('@react-native/'),
    copyright: 'Copyright (c) Meta Platforms, Inc. and affiliates.',
  },
  { match: (name) => name.startsWith('@radix-ui/'), copyright: 'Copyright (c) 2022 WorkOS' },
];

/** Üretim bağımlılık ağacı (`dependencies` + kurulu `optionalDependencies`): ad@sürüm → klasör. */
function dependencyTree() {
  const seen = new Map();
  const unresolved = [];
  const visit = (dir) => {
    const pkg = readJson(join(dir, 'package.json'));
    const key = `${pkg.name}@${pkg.version}`;
    if (seen.has(key)) return;
    seen.set(key, dir);
    const optional = new Set(Object.keys(pkg.optionalDependencies ?? {}));
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      const found = resolvePackageDir(dir, name);
      if (found) visit(found);
      else if (!optional.has(name)) unresolved.push(`${pkg.name} -> ${name}`);
    }
  };
  const app = readJson(join(appRoot, 'package.json'));
  const direct = [];
  for (const name of Object.keys(app.dependencies ?? {})) {
    const found = resolvePackageDir(appRoot, name);
    if (found) {
      direct.push(found);
      visit(found);
    } else unresolved.push(`${app.name} -> ${name}`);
  }
  return { seen, direct, unresolved };
}

function hasNativeCode(dir) {
  if (existsSync(join(dir, 'android')) || existsSync(join(dir, 'ios'))) return true;
  if (existsSync(join(dir, 'expo-module.config.json'))) return true;
  return readdirSync(dir).some((name) => name.endsWith('.podspec'));
}

/** Source map yolundan paket klasörü (son `node_modules/` parçası; kapsamlı adlar iki parça). */
function packageDirOfSource(source) {
  const path = source.replace(/\\/g, '/');
  const marker = '/node_modules/';
  const at = path.lastIndexOf(marker);
  if (at < 0) return null;
  const rest = path.slice(at + marker.length).split('/');
  const nameParts = rest[0]?.startsWith('@') ? rest.slice(0, 2) : rest.slice(0, 1);
  if (nameParts.length === 0 || nameParts.some((part) => !part)) return null;
  return resolve(workspaceRoot, `.${path.slice(0, at)}`, 'node_modules', ...nameParts);
}

function mapFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...mapFiles(path));
    else if (entry.name.endsWith('.map')) found.push(path);
  }
  return found;
}

/** Paketlerdeki (iOS + Android) `node_modules` paket klasörleri. */
function bundledPackageDirs(scanDir) {
  const maps = existsSync(scanDir) ? mapFiles(scanDir) : [];
  if (maps.length < 2) {
    throw new Error(
      `${scanDir} içinde iOS ve Android source map'i yok (expo export --source-maps).`,
    );
  }
  const dirs = new Set();
  for (const file of maps) {
    for (const source of readJson(file).sources ?? []) {
      const dir = typeof source === 'string' ? packageDirOfSource(source) : null;
      if (dir && existsSync(join(dir, 'package.json'))) dirs.add(dir);
    }
  }
  return dirs;
}

function exportBundles(scanDir) {
  const result = spawnSync(
    'npx',
    [
      'expo',
      'export',
      '--platform',
      'android',
      '--platform',
      'ios',
      '--source-maps',
      '--output-dir',
      scanDir,
    ],
    { cwd: appRoot, stdio: 'inherit', shell: process.platform === 'win32' },
  );
  if (result.status !== 0) throw new Error('expo export başarısız.');
}

/** Pakete girmesi gereken yerel kodlu ve doğrudan bağımlılık klasörleri (derlemesiz). */
function requiredDirs(tree) {
  const dirs = new Set(tree.direct);
  for (const dir of tree.seen.values()) if (hasNativeCode(dir)) dirs.add(dir);
  return dirs;
}

/** Sıralama anahtarı: `@` atılır, büyük/küçük harf duyarsız. */
export function sortKey(name) {
  return name.replace(/^@/, '').toLowerCase();
}

function entryOf(dir, problems) {
  const pkg = readJson(join(dir, 'package.json'));
  const key = `${pkg.name}@${pkg.version}`;
  const license = licenseName(pkg);
  const licenseFile = findFile(dir, LICENSE_FILE);
  const noticeFile = findFile(dir, NOTICE_FILE);
  let text = licenseFile ? normalizeText(readFileSync(licenseFile, 'utf8')) : '';
  let copyright = text ? copyrightOf(text) : '';
  let standardText = false;
  if (!text && STANDARD_TEXTS[license]) {
    text = STANDARD_TEXTS[license];
    standardText = true;
    const author = authorName(pkg);
    copyright = author
      ? `Copyright (c) ${author}`
      : (KNOWN_COPYRIGHTS.find((known) => known.match(pkg.name))?.copyright ?? '');
    // Standart metin "The above copyright notice" der: telif satırı boş liste yayına gitmez.
    if (!copyright) problems.push(`${key}: telif sahibi bilinmiyor (KNOWN_COPYRIGHTS'a ekle)`);
  }
  if (!license) problems.push(`${key}: package.json'da lisans adı yok`);
  if (!text) problems.push(`${key}: lisans dosyası yok (${license || 'lisans adı yok'})`);
  return {
    name: pkg.name,
    version: String(pkg.version),
    license,
    copyright,
    notice: noticeFile ? normalizeText(readFileSync(noticeFile, 'utf8')) : '',
    text,
    ...(standardText ? { standardText: true } : {}),
  };
}

export function buildEntries(scanDir) {
  const tree = dependencyTree();
  const problems = tree.unresolved.map((line) => `Çözümlenemeyen bağımlılık: ${line}`);
  const dirs = new Set([...bundledPackageDirs(scanDir), ...requiredDirs(tree)]);
  const byKey = new Map();
  for (const dir of dirs) {
    const pkg = readJson(join(dir, 'package.json'));
    if (typeof pkg.name !== 'string' || isExcluded(pkg.name)) continue;
    const key = `${pkg.name}@${pkg.version}`;
    if (!byKey.has(key)) byKey.set(key, entryOf(dir, problems));
  }
  const entries = [...byKey.values()].sort(
    (a, b) =>
      sortKey(a.name).localeCompare(sortKey(b.name), 'en') ||
      a.version.localeCompare(b.version, 'en', { numeric: true }),
  );
  return { entries, problems };
}

/** Aynı lisans metinleri bir kez yazılır (paket boyutu); satır `textId` ile metne bağlanır. */
export function serialize(entries) {
  const texts = [];
  const index = new Map();
  const components = entries.map(({ text, ...rest }) => {
    let id = index.get(text);
    if (id === undefined) {
      id = texts.length;
      texts.push(text);
      index.set(text, id);
    }
    return { ...rest, textId: id };
  });
  return `${JSON.stringify({ format: 1, components, texts }, null, 2)}\n`;
}

/**
 * Derlemesiz (dar) denetim: listedeki her satır kurulu bir pakete karşılık gelir; doğrudan ve
 * yerel kodlu her bağımlılık listede kurulu sürümüyle vardır; `@kombin/*` ve derleme araçları
 * yoktur. Yalnız JS paketine dolaylı giren paketleri denetlemez (bunu `--check` yapar).
 */
export function verify() {
  const tree = dependencyTree();
  const problems = tree.unresolved.map((line) => `Çözümlenemeyen bağımlılık: ${line}`);
  if (!existsSync(out)) return [...problems, 'src/licenses/licenseData.json yok'];
  const data = readJson(out);
  const listed = new Set(data.components.map((entry) => `${entry.name}@${entry.version}`));
  const installed = new Set();
  for (const dir of findInstalledDirs()) {
    const pkg = readJson(join(dir, 'package.json'));
    installed.add(`${pkg.name}@${pkg.version}`);
  }
  for (const key of listed) {
    const name = key.slice(0, key.lastIndexOf('@'));
    if (name.startsWith('@kombin/')) problems.push(`${key}: kendi paketimiz listede`);
    else if (isExcluded(name)) problems.push(`${key}: derleme aracı listede`);
    if (!installed.has(key)) problems.push(`${key}: listede var, kurulu değil (liste eski)`);
  }
  for (const dir of requiredDirs(tree)) {
    const pkg = readJson(join(dir, 'package.json'));
    const key = `${pkg.name}@${pkg.version}`;
    if (!isExcluded(pkg.name) && !listed.has(key)) {
      problems.push(`${key}: pakete giriyor, listede yok`);
    }
  }
  return problems;
}

/** Kurulu bütün paket klasörleri (`node_modules` altında, iç içe dahil). */
function findInstalledDirs() {
  const dirs = [];
  const walk = (nodeModules) => {
    if (!existsSync(nodeModules)) return;
    for (const entry of readdirSync(nodeModules, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const path = join(nodeModules, entry.name);
      if (entry.name.startsWith('@')) {
        for (const scoped of readdirSync(path, { withFileTypes: true })) {
          if (scoped.isDirectory()) visitPackage(join(path, scoped.name));
        }
      } else visitPackage(path);
    }
  };
  const visitPackage = (dir) => {
    if (!existsSync(join(dir, 'package.json'))) return;
    dirs.push(dir);
    walk(join(dir, 'node_modules'));
  };
  walk(join(workspaceRoot, 'node_modules'));
  walk(join(appRoot, 'node_modules'));
  return dirs;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(name);
  const fail = (message) => {
    console.error(message);
    process.exit(1);
  };
  if (flag('--verify')) {
    const problems = verify();
    if (problems.length > 0) fail(`Lisans listesi tutarsız:\n- ${problems.join('\n- ')}`);
    console.log('Lisans listesi kurulu bağımlılıklarla tutarlı.');
  } else {
    const at = args.indexOf('--bundle-dir');
    let scanDir = defaultScanDir;
    if (at >= 0 && args[at + 1]) scanDir = resolve(args[at + 1]);
    else exportBundles(scanDir);
    const { entries, problems } = buildEntries(scanDir);
    if (problems.length > 0) fail(`Lisans listesi üretilemedi:\n- ${problems.join('\n- ')}`);
    const content = serialize(entries);
    if (flag('--check')) {
      const current = existsSync(out) ? readFileSync(out, 'utf8').replace(/\r\n/g, '\n') : '';
      if (current !== content) {
        fail(
          'src/licenses/licenseData.json paketle uyuşmuyor. Yeniden üret: node apps/mobile/scripts/build-licenses.mjs',
        );
      }
      console.log(`Lisans listesi paketle uyuşuyor (${entries.length} bileşen).`);
    } else {
      writeFileSync(out, content);
      console.log(`${entries.length} bileşen yazıldı: ${out.split(sep).slice(-3).join('/')}`);
    }
  }
}
