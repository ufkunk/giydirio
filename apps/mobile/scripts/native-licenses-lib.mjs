// Yerel (Gradle) kütüphane lisans taramasının saf parçaları (KOMBIN-YASAL-06, Y1b, M6c Ö-3).
// Dosya sistemi ve süreç işi `scan-native-licenses.mjs`'tedir; buradaki fonksiyonlar girdiyi
// parametre olarak alır, `scripts/native-licenses-lib.test.mjs` örnek çıktılarla sınar.
//
// Akış: Gradle init betiğinin raporu (koordinat + POM + üst POM + yapıt yolu) → her koordinat için
// POM `<licenses>` → SPDX eşlemesi; yapıttaki (jar/aar) LICENSE / NOTICE dosyaları okunur; telif
// satırı yapıttaki lisans metninden, NOTICE'tan, elle bakılmış `NATIVE_OVERRIDES`'tan ya da POM'daki
// kuruluş / geliştirici adından kurulur. Lisansı ya da telifi belirlenemeyen koordinat HATA verir
// (elle bakılmadan yayına gitmez; `build-licenses.mjs` kuralıyla aynı).
import { inflateRawSync } from 'node:zlib';
import { sortKey } from './build-licenses.mjs';

/** iOS (CocoaPods) taraması: S-255 (Apple üyeliği sonraya) yüzünden henüz yok. */
export const IOS_NOT_SUPPORTED =
  'iOS (CocoaPods) yerel kütüphane taraması henüz desteklenmiyor; iOS yayınından önce (S-255) eklenmeli. ' +
  'iOS derlemesi bu denetimden geçmiş sayılmaz.';

// ---------------------------------------------------------------------------------------------
// Küçük XML okuyucu (POM için yeterli: öğeler, metin, yorum, CDATA, varlıklar; öznitelikler atılır)

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** Dosya başındaki bayt sırası işareti (U+FEFF). */
const BOM = new RegExp('^\\uFEFF');

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, body) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[body.toLowerCase()] ?? match;
  });
}

const localName = (qualified) => qualified.slice(qualified.indexOf(':') + 1);

/** Tırnak içini atlayarak `<`'den sonraki ilk `>`. */
function tagEnd(src, from) {
  let quote = '';
  for (let i = from; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return i;
  }
  return -1;
}

/** `{ name, children, text }` ağacı; kök `#root`. Bozuk XML hata atar. */
export function parseXml(xml) {
  const src = xml.replace(BOM, '');
  const root = { name: '#root', children: [], text: '' };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const until = (marker, from) => {
    const at = src.indexOf(marker, from);
    if (at < 0) throw new Error(`XML bozuk: ${marker} yok`);
    return at;
  };
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      top().text += decodeEntities(src.slice(i));
      break;
    }
    if (lt > i) top().text += decodeEntities(src.slice(i, lt));
    if (src.startsWith('<!--', lt)) {
      i = until('-->', lt + 4) + 3;
    } else if (src.startsWith('<![CDATA[', lt)) {
      const end = until(']]>', lt + 9);
      top().text += src.slice(lt + 9, end);
      i = end + 3;
    } else if (src.startsWith('<?', lt)) {
      i = until('?>', lt + 2) + 2;
    } else if (src.startsWith('<!', lt)) {
      i = until('>', lt + 2) + 1; // DOCTYPE (POM'da beklenmez; iç alt küme desteklenmez)
    } else {
      const end = tagEnd(src, lt + 1);
      if (end < 0) throw new Error('XML bozuk: etiket kapanmıyor');
      const raw = src.slice(lt + 1, end).trim();
      if (raw.startsWith('/')) {
        const name = localName(raw.slice(1).trim());
        if (stack.length < 2 || top().name !== name) throw new Error(`XML bozuk: </${name}>`);
        stack.pop();
      } else {
        const selfClosing = raw.endsWith('/');
        const name = localName(raw.replace(/\/$/, '').trim().split(/\s+/)[0] ?? '');
        if (!name) throw new Error('XML bozuk: adsız etiket');
        const element = { name, children: [], text: '' };
        top().children.push(element);
        if (!selfClosing) stack.push(element);
      }
      i = end + 1;
    }
  }
  if (stack.length !== 1) throw new Error(`XML bozuk: <${top().name}> kapanmadı`);
  return root;
}

const child = (element, name) => element?.children.find((c) => c.name === name) ?? null;
const childrenOf = (element, name) => element?.children.filter((c) => c.name === name) ?? [];
/** Öğenin metni, boşluklar tekleştirilmiş; çözülmemiş `${...}` özelliği boş sayılır. */
function textOf(element, name) {
  const value = (child(element, name)?.text ?? '').replace(/\s+/g, ' ').trim();
  return value.includes('${') ? '' : value;
}

/** POM'dan lisans taramasının kullandığı alanlar. */
export function parsePom(xml) {
  const project = child(parseXml(xml), 'project');
  if (!project) throw new Error('POM değil (<project> yok)');
  const parentEl = child(project, 'parent');
  const parent = parentEl
    ? {
        groupId: textOf(parentEl, 'groupId'),
        artifactId: textOf(parentEl, 'artifactId'),
        version: textOf(parentEl, 'version'),
      }
    : null;
  return {
    groupId: textOf(project, 'groupId') || parent?.groupId || '',
    artifactId: textOf(project, 'artifactId'),
    version: textOf(project, 'version') || parent?.version || '',
    name: textOf(project, 'name'),
    packaging: textOf(project, 'packaging') || 'jar',
    parent,
    licenses: childrenOf(child(project, 'licenses'), 'license')
      .map((license) => ({ name: textOf(license, 'name'), url: textOf(license, 'url') }))
      .filter((license) => license.name || license.url),
    /** Adı da adresi de boş ya da çözülmemiş `${...}` olan `<license>` girdisi sayısı. */
    unreadableLicenses: childrenOf(child(project, 'licenses'), 'license').filter(
      (license) => !textOf(license, 'name') && !textOf(license, 'url'),
    ).length,
    organization: textOf(child(project, 'organization'), 'name'),
    developers: childrenOf(child(project, 'developers'), 'developer')
      .map((developer) => textOf(developer, 'name') || textOf(developer, 'organization'))
      .filter(Boolean),
  };
}

// ---------------------------------------------------------------------------------------------
// POM lisansı → SPDX

const normalizeName = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Tanınan lisans adları: yalnız tam eşleşme (küçük harf, harf/rakam dışı → boşluk). Benzer ama
 * farklı lisanslar ("Apache 2.0 with LLVM Exception", "Commons Clause", "BSD-3-Clause-Clear",
 * "BSD 2-Clause Patent") listede olmadığı için tanınmaz, elle bakılır. "BSD" tek başına iki ayrı
 * lisans olabildiği için listede yoktur.
 */
const KNOWN_NAMES = new Map(
  [
    [
      'Apache-2.0',
      [
        'apache 2',
        'apache 2 0',
        'apache v2',
        'apache version 2 0',
        'apache license 2',
        'apache license 2 0',
        'apache license v2',
        'apache license v2 0',
        'apache license version 2',
        'apache license version 2 0',
        'the apache license version 2 0',
        'apache software license 2 0',
        'apache software license version 2 0',
        'the apache software license version 2 0',
        'the apache software license 2 0',
        'asl 2',
        'asl 2 0',
        'asl2',
        'alv2',
      ],
    ],
    [
      'MIT',
      ['mit', 'mit license', 'the mit license', 'the mit license mit', 'expat', 'expat license'],
    ],
    [
      'BSD-3-Clause',
      [
        'bsd 3',
        'bsd 3 clause',
        'bsd 3 clause license',
        'the bsd 3 clause license',
        '3 clause bsd license',
        'new bsd license',
        'the new bsd license',
        'revised bsd license',
        'modified bsd license',
      ],
    ],
    [
      'BSD-2-Clause',
      [
        'bsd 2',
        'bsd 2 clause',
        'bsd 2 clause license',
        'the bsd 2 clause license',
        '2 clause bsd license',
        'simplified bsd license',
        'the simplified bsd license',
        'freebsd license',
      ],
    ],
  ].flatMap(([spdx, names]) => names.map((name) => [name, spdx])),
);

/** Ek şart ya da farklı lisans belirten sözcükler: ad listede olsa bile tanınmaz. */
const RESTRICTING_WORDS = /\b(exception|commons|clear|patent|with)\b/;

function spdxOfName(name) {
  const n = normalizeName(name);
  if (!n || RESTRICTING_WORDS.test(n)) return null;
  return KNOWN_NAMES.get(n) ?? null;
}

function spdxOfUrl(url) {
  const u = url.toLowerCase().replace(/^https?:\/\/(www\.)?/, '');
  if (!u) return null;
  if (/^apache\.org\/licenses\/license-2\.0(\.txt|\.html)?\/?$/.test(u)) return 'Apache-2.0';
  if (/^opensource\.org\/licenses\/apache-?2\.0(\.php)?\/?$/.test(u)) return 'Apache-2.0';
  if (
    /^(opensource\.org\/licenses\/mit(-license)?(\.php)?|spdx\.org\/licenses\/mit(\.html)?)\/?$/.test(
      u,
    )
  ) {
    return 'MIT';
  }
  if (/^opensource\.org\/licenses\/bsd-3-clause\/?$/.test(u)) return 'BSD-3-Clause';
  if (/^opensource\.org\/licenses\/bsd-2-clause\/?$/.test(u)) return 'BSD-2-Clause';
  return null;
}

const PROPRIETARY_HINT =
  /android software development kit license|developer\.android\.com\/(studio\/terms|sdk\/terms)/i;

// ---------------------------------------------------------------------------------------------
// Google bileşenleri (KOMBIN-YASAL-06 rev. 16.23, karar 55 / S-260; Y-09 "GOOGLE BİLEŞENLERİ")
//
// Google Play Hizmetleri (`com.google.android.gms`, ör. `expo-location`'ın `play-services-location`'ı)
// açık kaynak değildir; POM'ları Android SDK şartlarını gösterir. Bu yapıtlar HATA sayılmaz, ayrı
// `google` listesine ayrılır: satırda ad (modül adı), sürüm ve şartların adı; ayrıntıda şartların
// adı ve adresi (telefonun tarayıcısında açılır). Lisans metni, telif ve NOTICE gösterilmez.
// Şartların adı ve adresi POM'dan birebir alınır (`http://` → `https://`).
//
// [Doğrulanacak] Maketteki değerler ("Android Software Development Kit License",
// https://developer.android.com/studio/terms) beklenen değerlerdir; gerçek POM'larda adres `.html`
// ile bitebilir. İlk gerçek Gradle koşusunda (`npm run licenses:native`) üretilen
// `nativeLicenseData.json` `android.google` satırlarından doğrulanır; farklıysa POM'daki değer
// gösterilir, maket notu güncellenir. Yalnız bu grup ayrılır; başka grupta Google şartı görülürse
// HATA kalır (ürün kararı gerekir).

/** Google bileşenleri bölümüne ayrılan Maven grubu. */
export const GOOGLE_TERMS_GROUP = 'com.google.android.gms';

/**
 * Uygulamanın (`src/licenses/catalog.ts` `GOOGLE_TERMS_URL`) kabul ettiği biçimle birebir aynı:
 * küçük harfli `https://developer.android.com/` + boşluksuz yol. Tarayıcı çıktıyı bununla denetler,
 * böylece taramayı geçen adres ekranı hataya düşüremez (Kugisaki Y1f K-2).
 */
export const GOOGLE_TERMS_URL_APP = /^https:\/\/developer\.android\.com\/[^\s]*$/;

/** Google'ın Android SDK şartının adı; POM'daki ad bu değilse HATA (Kugisaki Y1f K-3). */
const GOOGLE_TERMS_NAME = 'android software development kit license';

/**
 * POM'daki adres → `https://developer.android.com/...` (şema ve sunucu adı küçültülür, `http` →
 * `https`; yol harf büyüklüğü korunur). Başka sunucu, kullanıcı adı, kapı ya da bozuk adres `null`.
 */
export function normalizeGoogleTermsUrl(raw) {
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.hostname !== 'developer.android.com' || url.username || url.password || url.port) {
    return null;
  }
  const normalized = `https://developer.android.com${url.pathname}${url.search}${url.hash}`;
  return GOOGLE_TERMS_URL_APP.test(normalized) ? normalized : null;
}

/**
 * POM zincirinde lisansı bildiren ilk POM'un bütün girdileri Google'ın Android SDK şartıysa
 * `{ terms: { name, url } }`, değilse `{ terms: null, problem }`. Ad ya da adres eksikse HATA.
 */
export function googleTermsOfPomChain(poms) {
  const declaring = poms.find((pom) => pom.licenses.length > 0 || pom.unreadableLicenses > 0);
  if (!declaring) return { terms: null, problem: "POM'da ve üst POM'larda lisans yok" };
  if (declaring.unreadableLicenses > 0) {
    return { terms: null, problem: "POM'daki <license> girdisi okunamadı" };
  }
  if (declaring.licenses.length !== 1) {
    return { terms: null, problem: 'Google bileşeninde birden çok lisans girdisi (elle bakılır)' };
  }
  const [license] = declaring.licenses;
  if (!PROPRIETARY_HINT.test(`${license.name} ${license.url}`)) {
    return { terms: null, problem: `Google şartı değil ("${license.name || license.url}")` };
  }
  if (normalizeName(license.name) !== GOOGLE_TERMS_NAME) {
    return {
      terms: null,
      problem: `Google şartının adı "Android Software Development Kit License" değil ("${license.name}"; elle bakılır)`,
    };
  }
  const url = normalizeGoogleTermsUrl(license.url);
  if (!url) {
    return {
      terms: null,
      problem: `Google şartının developer.android.com adresi eksik ya da geçersiz ("${license.url}")`,
    };
  }
  return { terms: { name: license.name, url }, problem: null };
}

/**
 * Tek POM lisans girdisi → `{ spdx }` ya da `{ spdx: null, reason }`. Ad belirleyicidir: ad
 * yazılmış ama tanınmıyorsa adres ne derse desin HATA (ör. "Proprietary" + Apache adresi). Adres
 * yalnız ad boşsa kullanılır. Ad ile adres farklı lisans söylüyorsa çelişki sayılır.
 */
export function classifyPomLicense({ name = '', url = '' }) {
  if (PROPRIETARY_HINT.test(`${name} ${url}`)) {
    return {
      spdx: null,
      reason: `açık kaynak değil ("${name || url}"); yalnız ${GOOGLE_TERMS_GROUP} grubu "Google bileşenleri" bölümüne ayrılır`,
    };
  }
  const byUrl = spdxOfUrl(url);
  if (name.trim()) {
    const byName = spdxOfName(name);
    if (!byName) return { spdx: null, reason: `bilinmeyen lisans "${name}"` };
    if (byUrl && byName !== byUrl) {
      return { spdx: null, reason: `ad (${name}) ile adres (${url}) farklı lisans söylüyor` };
    }
    return { spdx: byName };
  }
  return byUrl ? { spdx: byUrl } : { spdx: null, reason: `bilinmeyen lisans "${url}"` };
}

/**
 * POM zincirinde (kendisi, üstü, onun üstü ...) `<licenses>` içeren ilk POM'un lisansları SPDX
 * ifadesine çevrilir. Birden çok lisans "AND" ile birleştirilir ve hepsinin metni gösterilir:
 * Maven'de çoklu lisansın "seçmeli" mi "hepsi birden" mi olduğu belirsizdir (ör. Glide kodun
 * parçaları için BSD, MIT ve Apache-2.0 sayar); hepsini göstermek bildirim yükümlülüğünü aşmaz.
 */
export function licenseOfPomChain(poms) {
  const declaring = poms.find((pom) => pom.licenses.length > 0 || pom.unreadableLicenses > 0);
  if (!declaring) return { spdx: [], problem: "POM'da ve üst POM'larda lisans yok" };
  // `<licenses>` yazılmış ama okunamıyorsa üst POM'a düşülmez (üstteki lisans başka olabilir).
  if (declaring.unreadableLicenses > 0) {
    return {
      spdx: [],
      problem: "POM'daki <license> girdisi okunamadı (boş ya da çözülmemiş ${...})",
    };
  }
  const spdx = [];
  for (const license of declaring.licenses) {
    const result = classifyPomLicense(license);
    if (!result.spdx) return { spdx: [], problem: result.reason };
    if (!spdx.includes(result.spdx)) spdx.push(result.spdx);
  }
  return { spdx, problem: null };
}

export const spdxExpression = (ids) => (ids.length > 1 ? ids.join(' AND ') : (ids[0] ?? ''));

// ---------------------------------------------------------------------------------------------
// Jar / aar içindeki LICENSE ve NOTICE dosyaları (yalnız saklanan ve deflate; ZIP64 yok)

/** Merkez dizindeki girdiler: `{ name, method, compressedSize, localOffset }`. */
export function readZipEntries(buffer) {
  const minimum = Math.max(0, buffer.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= minimum; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip değil (merkez dizin sonu yok)');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || offset === 0xffffffff) throw new Error('ZIP64 desteklenmiyor');
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('zip merkez dizini bozuk');
    const nameLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const localOffset = buffer.readUInt32LE(offset + 42);
    // 0xFFFFFFFF: gerçek değer ZIP64 extra alanındadır; okunmaz, yanlış konumdan okumak yerine dur.
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error(`ZIP64 girdisi desteklenmiyor: ${name}`);
    }
    entries.push({
      name,
      method: buffer.readUInt16LE(offset + 10),
      compressedSize,
      localOffset,
    });
    offset += 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  return entries;
}

export function readZipEntry(buffer, entry) {
  const at = entry.localOffset;
  if (at + 30 > buffer.length || buffer.readUInt32LE(at) !== 0x04034b50) {
    throw new Error(`zip girdisi bozuk: ${entry.name}`);
  }
  const start = at + 30 + buffer.readUInt16LE(at + 26) + buffer.readUInt16LE(at + 28);
  // `subarray` sınırı aşınca sessizce kırpar; kesik veri yanlış sonuç vermesin diye hata.
  if (start + entry.compressedSize > buffer.length) {
    throw new Error(`zip girdisi kesik (veri arşiv sonunu aşıyor): ${entry.name}`);
  }
  const data = buffer.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(data);
  if (entry.method === 8) return inflateRawSync(data);
  throw new Error(`desteklenmeyen sıkıştırma (${entry.method}): ${entry.name}`);
}

const LEGAL_FILE = /^(meta-inf\/)?(licen[cs]e|copying|notice)([-._][^/]*)?$/i;
const NOTICE_NAME = /^(meta-inf\/)?notice([-._][^/]*)?$/i;
/** aar içinde pakete giren jar'lar (kod bunlardadır). */
const NESTED_JAR = /^(classes\.jar|libs\/[^/]+\.jar)$/i;

/** Satır sonları LF, satır sonu boşlukları ve baştaki/sondaki boş satırlar atılır. */
export function normalizeText(text) {
  return text
    .replace(BOM, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .join('\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');
}

/**
 * Arşivdeki lisans ve NOTICE metni (ilk bulunan; kökteki dosya iç jar'dakinden önce, kısa ad
 * uzundan önce). aar ise `classes.jar` ve `libs/*.jar` içine de bakılır.
 */
export function legalFilesOfArchive(buffer) {
  const found = { license: [], notice: [] };
  const visit = (archive, depth) => {
    const entries = readZipEntries(archive);
    const legal = entries
      .filter((entry) => !entry.name.endsWith('/') && LEGAL_FILE.test(entry.name))
      .sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name));
    for (const entry of legal) {
      const text = normalizeText(readZipEntry(archive, entry).toString('utf8'));
      if (text) (NOTICE_NAME.test(entry.name) ? found.notice : found.license).push(text);
    }
    if (depth === 0) {
      for (const entry of entries.filter((e) => NESTED_JAR.test(e.name))) {
        visit(readZipEntry(archive, entry), 1);
      }
    }
  };
  visit(buffer, 0);
  return { license: found.license[0] ?? '', notice: found.notice[0] ?? '' };
}

// ---------------------------------------------------------------------------------------------
// Telif

/**
 * Telif satırı: "Copyright ..." / "©" ya da "(c)" ardından yıl veya "Copyright". Yalın "(c) " bir
 * madde işareti de olabilir (Apache-2.0 4(c) "(c) You must retain ..."); telif sayılmaz.
 */
const COPYRIGHT_LINE = /^\s*(copyright\b|©|\(c\)\s*(\d{4}|copyright\b))/i;

/** Metindeki telif satırları (lisans gövdesindeki genel cümleler hariç). */
export function copyrightLines(text) {
  const lines = text
    .split('\n')
    .filter((line) => COPYRIGHT_LINE.test(line))
    .map((line) => line.trim())
    .filter((line) => !/copyright (notice|holders?|owner|license|and permission)/i.test(line))
    .filter((line) => !/\[(yyyy|name of copyright owner)\]/i.test(line));
  return [...new Set(lines)].join('\n');
}

/**
 * Elle bakılmış istisnalar: `match(koordinat)`; `license` (SPDX dizisi), `copyright` ve/veya
 * `allowMissingArtifact: true` (yapıtı çözülemeyen modülün LICENSE/NOTICE'ına elle bakıldı)
 * verir. Yalnız kaynağına bakılıp doğrulanan satır eklenir (tarih ve kaynak yorumda yazılır).
 * Boş başlar: ilk CI koşusunun hata listesi buraya neyin gerektiğini söyler.
 */
export const NATIVE_OVERRIDES = [];

// ---------------------------------------------------------------------------------------------
// Gradle raporu ve npm ile örtüşme

/** init betiğinin raporu: biçim denetlenir, koordinatlar `grup:modül:sürüm`. */
export function parseNativeReport(raw) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!data || data.format !== 1 || !Array.isArray(data.components)) {
    throw new Error('Gradle lisans raporu okunamadı (format 1 değil).');
  }
  const components = data.components.map((component) => {
    const parts = String(component?.coordinate ?? '').split(':');
    if (parts.length !== 3 || parts.some((part) => !part)) {
      throw new Error(`Gradle lisans raporunda bozuk koordinat: ${component?.coordinate}`);
    }
    const [group, module, version] = parts;
    return {
      coordinate: parts.join(':'),
      group,
      module,
      version,
      pom: typeof component.pom === 'string' ? component.pom : null,
      parents: Array.isArray(component.parents) ? component.parents.map(String) : [],
      packaging: typeof component.packaging === 'string' ? component.packaging : 'jar',
      artifact: typeof component.artifact === 'string' ? component.artifact : null,
    };
  });
  const unresolved = Array.isArray(data.unresolved) ? data.unresolved.map(String) : [];
  return { configuration: String(data.configuration ?? ''), components, unresolved };
}

/**
 * Yol bir `node_modules/<paket>` altındaysa paket adı (Expo/RN modüllerinin yerel Maven depoları
 * npm paketiyle gelir; o paket JS listesinde zaten vardır). Değilse `null`.
 */
export function npmPackageOfPath(path) {
  if (!path) return null;
  const normalized = path.replace(/\\/g, '/');
  const marker = '/node_modules/';
  const at = normalized.lastIndexOf(marker);
  if (at < 0) return null;
  const rest = normalized.slice(at + marker.length).split('/');
  const parts = rest[0]?.startsWith('@') ? rest.slice(0, 2) : rest.slice(0, 1);
  if (parts.length === 0 || parts.some((part) => !part) || rest.length <= parts.length) return null;
  return parts.join('/');
}

// ---------------------------------------------------------------------------------------------
// Liste üretimi

/**
 * Rapor → lisans satırları. Girdiler parametredir (test edilebilir):
 * - `readFile(yol)` → Buffer (POM ve yapıt dosyaları),
 * - `jsNames`: JS listesindeki (licenseData.json) paket adları,
 * - `standardTexts`: SPDX → standart metin,
 * - `overrides`: `NATIVE_OVERRIDES` biçiminde.
 */
export function buildNativeEntries({
  report,
  readFile,
  jsNames,
  standardTexts,
  overrides = NATIVE_OVERRIDES,
}) {
  const problems = report.unresolved.map((line) => `Gradle çözemedi: ${line}`);
  // Boş rapor yanlış yapılandırma/görev demektir (ör. bağımlılık grafiği çözülmedi); boş liste
  // "yerel kütüphane yok" diye yayına gitmez.
  if (report.components.length === 0) problems.push('Gradle raporunda hiç modül yok');
  const warnings = [];
  const skipped = [];
  const byKey = new Map();
  const googleByKey = new Map();
  for (const component of report.components) {
    const { coordinate } = component;
    const npm = npmPackageOfPath(component.pom) ?? npmPackageOfPath(component.artifact);
    if (npm) {
      if (jsNames.has(npm)) skipped.push(`${coordinate}: npm paketi ${npm} ile listede`);
      else problems.push(`${coordinate}: ${npm} npm paketinden geliyor ama JS listesinde yok`);
      continue;
    }
    if (!component.pom) {
      problems.push(`${coordinate}: POM bulunamadı`);
      continue;
    }
    let poms;
    try {
      poms = [component.pom, ...component.parents].map((path) =>
        parsePom(readFile(path).toString('utf8')),
      );
    } catch (error) {
      problems.push(`${coordinate}: POM okunamadı (${error.message})`);
      continue;
    }
    if (!component.artifact && (poms[0].packaging === 'pom' || component.packaging === 'pom')) {
      skipped.push(`${coordinate}: kod içermiyor (packaging pom)`);
      continue;
    }
    const override = overrides.find((item) => item.match(coordinate));
    let spdx = override?.license ?? null;
    // Google Play Hizmetleri: açık kaynak lisansı yoksa Google şartıyla ayrı listeye (karar 55).
    if (!spdx && component.group === GOOGLE_TERMS_GROUP && licenseOfPomChain(poms).problem) {
      const google = googleTermsOfPomChain(poms);
      if (google.problem) problems.push(`${coordinate}: ${google.problem}`);
      else if (!googleByKey.has(coordinate)) {
        googleByKey.set(coordinate, {
          name: component.module,
          version: component.version,
          terms: google.terms.name,
          termsUrl: google.terms.url,
        });
      }
      continue;
    }
    if (!spdx) {
      const result = licenseOfPomChain(poms);
      if (result.problem) {
        problems.push(`${coordinate}: ${result.problem} (NATIVE_OVERRIDES'a elle bakılıp eklenir)`);
        continue;
      }
      spdx = result.spdx;
    }
    let legal = { license: '', notice: '' };
    if (component.artifact) {
      try {
        legal = legalFilesOfArchive(readFile(component.artifact));
      } catch (error) {
        problems.push(`${coordinate}: yapıt okunamadı (${error.message})`);
        continue;
      }
    } else if (override?.allowMissingArtifact) {
      warnings.push(`${coordinate}: yapıt dosyası yok (NATIVE_OVERRIDES izni); NOTICE aranamadı`);
    } else {
      problems.push(
        `${coordinate}: yapıt dosyası (aar/jar) çözülemedi; LICENSE/NOTICE aranamadı (NATIVE_OVERRIDES'a elle bakılıp eklenir)`,
      );
      continue;
    }
    let text = legal.license;
    let standardText = false;
    if (!text) {
      const missing = spdx.filter((id) => !standardTexts[id]);
      if (missing.length > 0) {
        problems.push(`${coordinate}: ${missing.join(', ')} için standart metin yok`);
        continue;
      }
      text = spdx.map((id) => standardTexts[id]).join('\n\n---\n\n');
      standardText = true;
    }
    // Kaynaktan okunan telif önce; POM'daki kuruluş/geliştirici adından kurulan satır tahminidir
    // (`copyrightFromPom: true`, uyarı listesinde görünür; ilk üretimde elle bakılır).
    const organization = poms.map((pom) => pom.organization).find(Boolean);
    let copyright =
      copyrightLines(legal.license) || override?.copyright || copyrightLines(legal.notice);
    let copyrightFromPom = false;
    if (!copyright) {
      if (organization) copyright = `Copyright (c) ${organization}`;
      else if (poms[0].developers.length > 0) {
        copyright = `Copyright (c) ${poms[0].developers.join(', ')}`;
      }
      copyrightFromPom = Boolean(copyright);
    }
    if (!copyright) {
      problems.push(`${coordinate}: telif sahibi bilinmiyor (NATIVE_OVERRIDES'a ekle)`);
      continue;
    }
    if (copyrightFromPom) {
      warnings.push(`${coordinate}: telif POM'dan kuruldu ("${copyright}"); elle bakılmalı`);
    }
    const entry = {
      name: `${component.group}:${component.module}`,
      version: component.version,
      license: spdxExpression(spdx),
      copyright,
      notice: legal.notice,
      text,
      ...(standardText ? { standardText: true } : {}),
      ...(copyrightFromPom ? { copyrightFromPom: true } : {}),
    };
    if (!byKey.has(coordinate)) byKey.set(coordinate, entry);
  }
  const entries = [...byKey.values()].sort(compareEntries);
  const google = [...googleByKey.values()].sort(compareEntries);
  return { entries, google, problems, warnings, skipped };
}

/** `build-licenses.mjs` ile aynı sıra: ad (`@` atılır, harf duyarsız), sonra sürüm. */
export function compareEntries(a, b) {
  return (
    sortKey(a.name).localeCompare(sortKey(b.name), 'en') ||
    a.version.localeCompare(b.version, 'en', { numeric: true })
  );
}

/**
 * Windows'ta `npx` ve `gradlew.bat` kabuk (cmd) ile çalışır; Node argümanları boşlukla birleştirir.
 * Boşluk ya da cmd özel karakteri içeren argüman çift tırnağa alınır (içteki `"` → `""`).
 * Linux/macOS'ta kabuk kullanılmaz, argümanlar olduğu gibi geçer.
 */
export function quoteForCmd(arg) {
  return /[\s"&|<>^()%!,;=]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
}

/** `expo prebuild`in package.json'da değiştirdiği komutlar (@expo/cli updatePackageJson.js). */
const PREBUILD_SCRIPTS = { android: 'expo run:android', ios: 'expo run:ios' };

/**
 * Prebuild'in package.json değişikliğini geri alır; koşu sırasında yapılan başka düzenlemeler
 * korunur. `before` koşudan önceki, `current` şimdiki metin. Dönen `status`:
 * - `untouched`: prebuild'in izi yok, `current` aynen kalır,
 * - `restored`: tek fark prebuild'inki, özgün metin birebir döner,
 * - `merged`: başka düzenleme de var; yalnız prebuild'in komutları geri alınır,
 * - `repaired`: şimdiki metin boş ya da geçersiz JSON (ör. prebuild yazarken kesildi), özgün metin
 *   döner,
 * - `unreadable`: koşudan önceki metin de geçersizdi, dokunulmaz.
 */
export function undoPrebuildScripts(before, current) {
  if (before === current) return { status: 'untouched', text: current };
  let original;
  let edited;
  try {
    original = JSON.parse(before);
  } catch {
    return { status: 'unreadable', text: current };
  }
  try {
    edited = JSON.parse(current);
  } catch {
    return { status: 'repaired', text: before };
  }
  let undone = false;
  for (const [name, value] of Object.entries(PREBUILD_SCRIPTS)) {
    const previous = original?.scripts?.[name];
    if (previous !== undefined && previous !== value && edited?.scripts?.[name] === value) {
      edited.scripts[name] = previous;
      undone = true;
    }
  }
  if (!undone) return { status: 'untouched', text: current };
  if (JSON.stringify(original) === JSON.stringify(edited)) {
    return { status: 'restored', text: before };
  }
  const text = `${JSON.stringify(edited, null, 2)}\n`;
  return { status: 'merged', text: current.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text };
}

/**
 * Bir platform bölümü: aynı lisans metni bir kez yazılır, satır `textId` ile bağlanır. `google`:
 * Google bileşenleri (`{ name, version, terms, termsUrl }`; metin yok), uygulamada ayrı bölüm.
 */
export function toSection(entries, google = []) {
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
  return { components, texts, google: google.map((row) => ({ ...row })) };
}

/**
 * `nativeLicenseData.json` içeriği. Bölüm `null` = o platform henüz taranmadı (uygulama o
 * platformda yerel satır göstermez; yayın denetimi geçmez).
 */
export function serializeNativeData({ android = null, ios = null }) {
  return `${JSON.stringify({ format: 1, android, ios }, null, 2)}\n`;
}

/** İki bölüm arasındaki fark (CI çıktısı için): eklenen, çıkan, değişen `ad@sürüm`. */
export function diffSections(current, next) {
  const rows = (section) => {
    const map = new Map();
    for (const row of section?.components ?? []) {
      map.set(
        `${row.name}@${row.version}`,
        JSON.stringify({ ...row, textId: undefined, text: section.texts?.[row.textId] }),
      );
    }
    for (const row of section?.google ?? []) {
      map.set(`google:${row.name}@${row.version}`, JSON.stringify(row));
    }
    return map;
  };
  const before = rows(current);
  const after = rows(next);
  const added = [...after.keys()].filter((key) => !before.has(key));
  const removed = [...before.keys()].filter((key) => !after.has(key));
  const changed = [...after.keys()].filter(
    (key) => before.has(key) && before.get(key) !== after.get(key),
  );
  const same =
    current != null &&
    added.length === 0 &&
    removed.length === 0 &&
    changed.length === 0 &&
    JSON.stringify(current) === JSON.stringify(next);
  return { same, added, removed, changed };
}
