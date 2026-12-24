// `check-16kb-lib.mjs` ve `check-16kb.mjs` testleri (node:test; sahte ELF ve zip baytlarıyla).
// Jest koşusu bunu `test/storeRelease.test.ts` içinden çalıştırır; tek başına:
//   node --test scripts/check-16kb-lib.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import {
  PAGE_16K,
  abiOfPath,
  archiveKind,
  checkArchive,
  checkElf,
  checkPackage,
  dataOffsetOf,
  formatReport,
  isPageAligned,
  readElfLoadSegments,
  summarize,
} from './check-16kb-lib.mjs';
import { readZipEntries } from './native-licenses-lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PT_LOAD = 1;
const PT_DYNAMIC = 2;

/**
 * Sahte ELF paylaşımlı kütüphane: yalnız başlık ve program başlıkları.
 * `segments`: `[type, align]` dizisi.
 */
function makeElf({ bits = 64, littleEndian = true, segments = [[PT_LOAD, PAGE_16K]] } = {}) {
  const is64 = bits === 64;
  const ehsize = is64 ? 64 : 52;
  const phentsize = is64 ? 56 : 32;
  const buf = Buffer.alloc(ehsize + phentsize * segments.length + 16);
  const w16 = (v, at) => (littleEndian ? buf.writeUInt16LE(v, at) : buf.writeUInt16BE(v, at));
  const w32 = (v, at) => (littleEndian ? buf.writeUInt32LE(v, at) : buf.writeUInt32BE(v, at));
  const w64 = (v, at) =>
    littleEndian ? buf.writeBigUInt64LE(BigInt(v), at) : buf.writeBigUInt64BE(BigInt(v), at);
  buf.writeUInt32BE(0x7f454c46, 0);
  buf[4] = is64 ? 2 : 1;
  buf[5] = littleEndian ? 1 : 2;
  buf[6] = 1; // EI_VERSION
  w16(3, 0x10); // ET_DYN
  w16(is64 ? 183 : 40, 0x12); // EM_AARCH64 / EM_ARM
  if (is64) {
    w64(ehsize, 0x20); // e_phoff
    w16(ehsize, 0x34);
    w16(phentsize, 0x36);
    w16(segments.length, 0x38);
  } else {
    w32(ehsize, 0x1c);
    w16(ehsize, 0x28);
    w16(phentsize, 0x2a);
    w16(segments.length, 0x2c);
  }
  segments.forEach(([type, align], n) => {
    const at = ehsize + n * phentsize;
    w32(type, at);
    if (is64) {
      w64(n * align, at + 8); // p_offset
      w64(n * align, at + 16); // p_vaddr
      w64(align, at + 48);
    } else {
      w32(n * align, at + 4);
      w32(n * align, at + 8);
      w32(align, at + 28);
    }
  });
  return buf;
}

/**
 * Test için zip yazıcısı. Öğe: `[ad, içerik, yöntem (0 saklanan / 8 deflate), hiza]`.
 * `hiza` verilirse yerel başlığın extra alanı doldurularak veri o sayının katına konur
 * (`zipalign` gibi).
 */
function makeZip(files) {
  const parts = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content, method = 8, alignTo = 0] of files) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const nameBuf = Buffer.from(name, 'utf8');
    let extraLength = 0;
    if (alignTo > 0) {
      const start = offset + 30 + nameBuf.length;
      extraLength = (alignTo - (start % alignTo)) % alignTo;
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(extraLength, 28);
    parts.push(local, nameBuf, Buffer.alloc(extraLength), data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + extraLength + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuf, end]);
}

const GOOD = makeElf();
const BAD_4K = makeElf({
  segments: [
    [PT_LOAD, 4096],
    [PT_LOAD, 4096],
  ],
});

describe('abiOfPath', () => {
  it('APK ve AAB yollarını tanır, başka yerlerdeki .so dosyalarını almaz', () => {
    assert.equal(abiOfPath('lib/arm64-v8a/libhermes.so'), 'arm64-v8a');
    assert.equal(abiOfPath('base/lib/x86_64/libreactnative.so'), 'x86_64');
    assert.equal(abiOfPath('assets/foo/lib/arm64-v8a/libx.so'), null);
    assert.equal(abiOfPath('lib/arm64-v8a/sub/libx.so'), null);
    assert.equal(abiOfPath('lib/arm64-v8a/libx.so.txt'), null);
    assert.equal(abiOfPath('base/dex/classes.dex'), null);
  });
});

describe('readElfLoadSegments', () => {
  it('64 bit küçük uçlu: yalnız LOAD segmentlerini döner', () => {
    const elf = readElfLoadSegments(
      makeElf({
        segments: [
          [PT_LOAD, PAGE_16K],
          [PT_DYNAMIC, 8],
          [PT_LOAD, PAGE_16K],
        ],
      }),
    );
    assert.equal(elf.bits, 64);
    assert.deepEqual(
      elf.loads.map((l) => l.align),
      [PAGE_16K, PAGE_16K],
    );
    assert.equal(elf.loads[1].offset, 2 * PAGE_16K);
  });

  it('32 bit ve büyük uçlu başlıkları da okur', () => {
    assert.deepEqual(readElfLoadSegments(makeElf({ bits: 32, segments: [[PT_LOAD, 4096]] })), {
      bits: 32,
      loads: [{ offset: 0, vaddr: 0, align: 4096 }],
    });
    const be = readElfLoadSegments(makeElf({ littleEndian: false, segments: [[PT_LOAD, 65536]] }));
    assert.equal(be.loads[0].align, 65536);
  });

  it('ELF olmayan, kesik veya bozuk veride açık hata atar', () => {
    assert.throws(
      () => readElfLoadSegments(Buffer.from('PK\u0003\u0004 not elf at all'.repeat(4))),
      /ELF dosyası değil/,
    );
    assert.throws(() => readElfLoadSegments(GOOD.subarray(0, 70)), /kesik/);
    const badClass = Buffer.from(GOOD);
    badClass[4] = 3;
    assert.throws(() => readElfLoadSegments(badClass), /ELF sınıfı/);
    const noHeaders = Buffer.from(GOOD);
    noHeaders.writeUInt16LE(0, 0x38);
    assert.throws(() => readElfLoadSegments(noHeaders), /program başlığı yok/);
  });
});

describe('isPageAligned ve checkElf', () => {
  it('16 KB ve üstü 2 kuvvetleri uygundur; 4 KB ve 2 kuvveti olmayan değildir', () => {
    assert.equal(isPageAligned(16384), true);
    assert.equal(isPageAligned(65536), true);
    assert.equal(isPageAligned(4096), false);
    assert.equal(isPageAligned(20000), false);
    assert.equal(isPageAligned(0), false);
  });

  it('herhangi bir LOAD segmenti 4 KB ise kütüphane uygun değildir (yalnız ilkine bakılmaz)', () => {
    const mixed = makeElf({
      segments: [
        [PT_LOAD, PAGE_16K],
        [PT_LOAD, 4096],
      ],
    });
    assert.deepEqual(checkElf(mixed), {
      bits: 64,
      align: 4096,
      ok: false,
      reason: 'LOAD hizası 4096 < 16384',
    });
    assert.equal(checkElf(GOOD).ok, true);
  });

  it('LOAD segmenti olmayan ELF ve ELF olmayan veri hatadır', () => {
    assert.equal(checkElf(makeElf({ segments: [[PT_DYNAMIC, 8]] })).reason, 'LOAD segmenti yok');
    assert.equal(checkElf(Buffer.alloc(100)).ok, false);
  });
});

describe('checkArchive', () => {
  it('AAB: hizası uymayan 64 bit kütüphaneyi bulur; 32 bit olanı atlar; .so dışını okumaz', () => {
    const aab = makeZip([
      ['base/manifest/AndroidManifest.xml', 'x'],
      ['base/lib/arm64-v8a/libgood.so', GOOD],
      ['base/lib/arm64-v8a/libbad.so', BAD_4K],
      ['base/lib/x86_64/libbad.so', BAD_4K, 0],
      ['base/lib/armeabi-v7a/libold.so', makeElf({ bits: 32, segments: [[PT_LOAD, 4096]] })],
      ['base/assets/lib/arm64-v8a/notlib.so', 'çöp'],
    ]);
    const results = checkArchive(aab);
    const byName = Object.fromEntries(results.map((r) => [r.name, r.status]));
    assert.deepEqual(byName, {
      'base/lib/arm64-v8a/libgood.so': 'ok',
      'base/lib/arm64-v8a/libbad.so': 'unaligned',
      'base/lib/x86_64/libbad.so': 'unaligned',
      'base/lib/armeabi-v7a/libold.so': 'skipped-32bit',
    });
    const summary = summarize(results);
    assert.equal(summary.passed, false);
    assert.equal(summary.failures.length, 2);
    assert.equal(summary.skipped.length, 1);
  });

  it('strict32 ile 32 bit kütüphane de hata sayılır', () => {
    const aab = makeZip([
      ['base/lib/x86/libold.so', makeElf({ bits: 32, segments: [[PT_LOAD, 4096]] })],
    ]);
    assert.equal(checkArchive(aab)[0].status, 'skipped-32bit');
    assert.equal(checkArchive(aab, { strict32: true })[0].status, 'unaligned');
  });

  it('yalnız 32 bit kütüphaneli paket geçmez (uygun 64 bit kütüphane yok)', () => {
    const old32 = makeElf({ bits: 32, segments: [[PT_LOAD, 4096]] });
    const aligned32 = makeElf({ bits: 32, segments: [[PT_LOAD, PAGE_16K]] });
    const only32 = summarize(
      checkArchive(
        makeZip([
          ['base/lib/armeabi-v7a/libold.so', old32],
          ['base/lib/x86/libaligned.so', aligned32],
        ]),
      ),
    );
    assert.equal(only32.failures.length, 0);
    assert.equal(only32.ok.length, 1); // 32 bit ama hizalı: uygun, yine de 64 bit sayılmaz
    assert.equal(only32.no64, true);
    assert.equal(only32.passed, false);
    assert.match(
      formatReport('x.aab', checkArchive(makeZip([['base/lib/x86/libold.so', old32]]))),
      /64 bit/,
    );

    const with64 = summarize(
      checkArchive(
        makeZip([
          ['base/lib/armeabi-v7a/libold.so', old32],
          ['base/lib/arm64-v8a/libgood.so', GOOD],
        ]),
      ),
    );
    assert.equal(with64.no64, false);
    assert.equal(with64.passed, true);
  });

  it('kesik zip girdisi (veri arşiv sonunu aşıyor) "okunamadı" olur, sessizce kırpılmaz', () => {
    const zip = makeZip([['base/lib/arm64-v8a/libgood.so', GOOD, 0]]);
    // Merkez dizindeki sıkıştırılmış boyu büyüt: veri arşivin sonunu aşsın.
    const entry = readZipEntries(zip)[0];
    const centralAt = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    zip.writeUInt32LE(zip.length + 10, centralAt + 20);
    assert.equal(entry.name, 'base/lib/arm64-v8a/libgood.so');
    const results = checkArchive(zip);
    assert.equal(results[0].status, 'invalid');
    assert.match(results[0].reason, /kesik/);
  });

  it('ELF olmayan .so "okunamadı" olur ve denetimi düşürür', () => {
    const results = checkArchive(
      makeZip([['lib/arm64-v8a/libfake.so', 'metin dosyası, ELF değil'.repeat(5)]]),
    );
    assert.equal(results[0].status, 'invalid');
    assert.equal(summarize(results).passed, false);
  });

  it('APK: saklanan .so 16 KB sınırında değilse zip hizası hatası; sıkıştırılmış olan muaftır', () => {
    const apk = makeZip([
      ['AndroidManifest.xml', 'x', 0],
      ['lib/arm64-v8a/libaligned.so', GOOD, 0, PAGE_16K],
      ['lib/arm64-v8a/libshifted.so', GOOD, 0, 4096],
      ['lib/arm64-v8a/libdeflated.so', GOOD, 8],
    ]);
    const shifted = readZipEntries(apk).find((e) => e.name.endsWith('libshifted.so'));
    // Test kurulumu: 4096 hizası 16384'ün katına denk gelmesin.
    assert.notEqual(dataOffsetOf(apk, shifted) % PAGE_16K, 0);

    const byName = Object.fromEntries(
      checkArchive(apk, { zipAlignment: true }).map((r) => [r.name.split('/').pop(), r.status]),
    );
    assert.deepEqual(byName, {
      'libaligned.so': 'ok',
      'libshifted.so': 'zip-unaligned',
      'libdeflated.so': 'ok',
    });
    // AAB kipinde zip hizasına bakılmaz.
    assert.ok(checkArchive(apk).every((r) => r.status === 'ok'));
  });

  it('hiç yerel kütüphane yoksa geçmez (boş sonuç yeşil sayılmaz)', () => {
    const summary = summarize(checkArchive(makeZip([['base/dex/classes.dex', 'dex']])));
    assert.equal(summary.empty, true);
    assert.equal(summary.passed, false);
  });

  it('zip olmayan dosyada hata atar', () => {
    assert.throws(() => checkArchive(Buffer.alloc(64)), /zip değil/);
  });
});

describe('archiveKind ve checkPackage (tür içerikten)', () => {
  it('kökte AndroidManifest.xml → APK, base/manifest/ → AAB, ikisi de yoksa null', () => {
    assert.equal(archiveKind([{ name: 'AndroidManifest.xml' }, { name: 'classes.dex' }]), 'apk');
    assert.equal(archiveKind([{ name: 'base/manifest/AndroidManifest.xml' }]), 'aab');
    assert.equal(
      archiveKind([{ name: 'res/AndroidManifest.xml' }, { name: 'lib/arm64-v8a/x.so' }]),
      null,
    );
  });

  it('APK içeriğinde zip hizası denetlenir, AAB içeriğinde denetlenmez', () => {
    const shiftedSo = ['lib/arm64-v8a/libshifted.so', GOOD, 0, 4096];
    const apk = checkPackage(makeZip([['AndroidManifest.xml', 'x', 0], shiftedSo]));
    assert.equal(apk.kind, 'apk');
    assert.equal(apk.results[0].status, 'zip-unaligned');
    const aab = checkPackage(
      makeZip([
        ['base/manifest/AndroidManifest.xml', 'x', 0],
        ['base/lib/arm64-v8a/libshifted.so', GOOD, 0, 4096],
      ]),
    );
    assert.equal(aab.kind, 'aab');
    assert.equal(aab.results[0].status, 'ok');
  });

  it('tanınmayan arşivde kind null ve sonuç boş', () => {
    assert.deepEqual(checkPackage(makeZip([['lib/arm64-v8a/libgood.so', GOOD]])), {
      kind: null,
      results: [],
    });
  });
});

describe('formatReport', () => {
  it('Türkçe özet satırı ve sonuç yazar', () => {
    const aab = makeZip([
      ['base/lib/arm64-v8a/libgood.so', GOOD],
      ['base/lib/arm64-v8a/libbad.so', BAD_4K],
    ]);
    const text = formatReport('app.aab', checkArchive(aab));
    assert.match(text, /UYGUN DEĞİL {2}base\/lib\/arm64-v8a\/libbad\.so {2}align=4096/);
    assert.match(text, /Sonuç: 1 uygun, 1 hatalı, 0 atlanan/);
    assert.match(text, /KALDI/);
    assert.match(formatReport('x.aab', []), /bulunamadı/);
  });
});

describe('check-16kb.mjs (komut satırı)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-16kb-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  // `npm test` altında koşarken üst süreçten gelen INIT_CWD testleri etkilemesin.
  const baseEnv = { ...process.env };
  delete baseEnv.INIT_CWD;
  const run = (args, { cwd = here, env = {} } = {}) =>
    spawnSync(process.execPath, [join(here, 'check-16kb.mjs'), ...args], {
      encoding: 'utf8',
      cwd,
      env: { ...baseEnv, ...env },
    });
  const AAB_MANIFEST = ['base/manifest/AndroidManifest.xml', 'x'];

  it('uygun AAB için çıkış 0', () => {
    const file = join(dir, 'good.aab');
    writeFileSync(file, makeZip([AAB_MANIFEST, ['base/lib/arm64-v8a/libgood.so', GOOD]]));
    const result = run([file]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\(AAB\)/);
    assert.match(result.stdout, /GEÇTİ/);
  });

  it('hizası uymayan AAB için çıkış 1 ve kütüphane adı listelenir', () => {
    const file = join(dir, 'bad.aab');
    writeFileSync(file, makeZip([AAB_MANIFEST, ['base/lib/arm64-v8a/libbad.so', BAD_4K]]));
    const result = run([file]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /libbad\.so/);
  });

  it('yalnız 32 bit kütüphaneli AAB için çıkış 1', () => {
    const file = join(dir, 'only32.aab');
    writeFileSync(
      file,
      makeZip([
        AAB_MANIFEST,
        ['base/lib/armeabi-v7a/libold.so', makeElf({ bits: 32, segments: [[PT_LOAD, 4096]] })],
      ]),
    );
    assert.equal(run([file]).status, 1);
  });

  it('tür uzantıdan değil içerikten: .aab adlı APK zip hizasıyla denetlenir; --json çıktısı okunur', () => {
    const file = join(dir, 'aslinda-apk.aab');
    writeFileSync(
      file,
      makeZip([
        ['AndroidManifest.xml', 'x', 0],
        ['lib/arm64-v8a/libshifted.so', GOOD, 0, 4096],
      ]),
    );
    const result = run([file, '--json']);
    assert.equal(result.status, 1);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.kind, 'apk');
    assert.equal(parsed.passed, false);
    assert.equal(parsed.results[0].status, 'zip-unaligned');
  });

  it('AndroidManifest.xml olmayan zip (AAB/APK değil) çıkış 2', () => {
    const file = join(dir, 'baska.apk');
    writeFileSync(file, makeZip([['lib/arm64-v8a/libgood.so', GOOD]]));
    const result = run([file]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /AAB veya APK değil/);
  });

  it('göreli yol INIT_CWD varsa ona, yoksa çalışma klasörüne göre çözülür', () => {
    writeFileSync(
      join(dir, 'rel.aab'),
      makeZip([AAB_MANIFEST, ['base/lib/arm64-v8a/libgood.so', GOOD]]),
    );
    // npm run -w: süreç paket klasöründe (here) koşar, INIT_CWD komutun yazıldığı klasördür.
    assert.equal(run(['rel.aab'], { cwd: here, env: { INIT_CWD: dir } }).status, 0);
    assert.equal(run(['rel.aab'], { cwd: dir }).status, 0);
    assert.equal(run(['rel.aab'], { cwd: here }).status, 2);
  });

  it('kullanım hataları çıkış 2', () => {
    assert.equal(run([]).status, 2);
    assert.equal(run([join(dir, 'yok.aab')]).status, 2);
    assert.equal(run([join(dir, 'good.aab'), '--bilinmeyen']).status, 2);
    const notZip = join(dir, 'notzip.aab');
    writeFileSync(notZip, Buffer.alloc(64));
    assert.equal(run([notZip]).status, 2);
  });
});
