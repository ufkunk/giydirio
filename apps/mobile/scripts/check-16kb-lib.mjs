// Android 16 KB bellek sayfası denetiminin saf parçaları (mimari 8.3, plan Y1c). Betik:
// `check-16kb.mjs`; testler: `check-16kb-lib.test.mjs` (node:test, Jest'ten de koşar).
//
// Kural (Google Play, Android 15+ 16 KB cihazları): AAB/APK içindeki her 64 bit yerel kütüphanenin
// (`lib/<abi>/*.so`) bütün ELF `PT_LOAD` segmentlerinin hizalaması (`p_align`) en az 16384 olur.
// Google'ın `check_elf_alignment.sh` betiğiyle aynı ölçüt (`objdump -p` → LOAD `align 2**14` ve
// üstü); burada yalnız ilk değil bütün LOAD segmentlerine bakılır (daha sıkı).
// APK'da ayrıca sıkıştırılmadan saklanan `.so` dosyasının zip içindeki veri başlangıcı 16384'ün
// katı olmalıdır (`zipalign -c -P 16` ile aynı ölçüt; sıkıştırılmış `.so` kurulumda açılır, bu
// denetimden muaftır). AAB'de zip hizası anlamsızdır (APK'yı Play üretir), yalnız ELF denetlenir.
//
// 32 bit ABI'ler (armeabi-v7a, x86) 16 KB cihazlarda çalışmaz; varsayılan olarak bilgi diye
// raporlanır, `strict32` ile onlar da hata sayılır.
import { readZipEntries, readZipEntry } from './native-licenses-lib.mjs';

export const PAGE_16K = 16384;
const PT_LOAD = 1;
const ELF_MAGIC = 0x7f454c46; // "\x7fELF" (büyük uçlu okunur)

/** `lib/<abi>/<ad>.so` veya AAB modülü altında `<modül>/lib/<abi>/<ad>.so`. */
const NATIVE_LIB = /^(?:[^/]+\/)?lib\/([^/]+)\/[^/]+\.so$/;

const ABI_BITS = { 'arm64-v8a': 64, x86_64: 64, 'armeabi-v7a': 32, x86: 32, armeabi: 32 };

/** Yerel kütüphane yolu ise ABI adını, değilse `null` döner. */
export function abiOfPath(name) {
  const match = NATIVE_LIB.exec(name);
  return match ? match[1] : null;
}

/**
 * ELF başlığından sınıf (32/64) ve bütün `PT_LOAD` segmentlerinin hizalamasını okur.
 * Bozuk veya ELF olmayan veride açıklayıcı hata atar.
 * @returns {{ bits: 32 | 64, loads: { offset: number, vaddr: number, align: number }[] }}
 */
export function readElfLoadSegments(buffer) {
  if (buffer.length < 52 || buffer.readUInt32BE(0) !== ELF_MAGIC) {
    throw new Error('ELF dosyası değil');
  }
  const elfClass = buffer[4];
  const elfData = buffer[5];
  if (elfClass !== 1 && elfClass !== 2) throw new Error(`bilinmeyen ELF sınıfı (${elfClass})`);
  if (elfData !== 1 && elfData !== 2) throw new Error(`bilinmeyen ELF bayt sırası (${elfData})`);
  const is64 = elfClass === 2;
  const le = elfData === 1;
  const need = (end) => {
    if (end > buffer.length) throw new Error('ELF başlığı kesik');
  };
  const u16 = (at) => (need(at + 2), le ? buffer.readUInt16LE(at) : buffer.readUInt16BE(at));
  const u32 = (at) => (need(at + 4), le ? buffer.readUInt32LE(at) : buffer.readUInt32BE(at));
  const u64 = (at) => {
    need(at + 8);
    const value = le ? buffer.readBigUInt64LE(at) : buffer.readBigUInt64BE(at);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('ELF değeri çok büyük');
    return Number(value);
  };
  const word = is64 ? u64 : u32;

  if (is64) need(64);
  const phoff = is64 ? u64(0x20) : u32(0x1c);
  const phentsize = is64 ? u16(0x36) : u16(0x2a);
  const phnum = is64 ? u16(0x38) : u16(0x2c);
  const minEntry = is64 ? 56 : 32;
  if (phnum === 0) throw new Error('ELF program başlığı yok');
  if (phentsize < minEntry) throw new Error(`ELF program başlığı boyu geçersiz (${phentsize})`);

  const loads = [];
  for (let n = 0; n < phnum; n++) {
    const at = phoff + n * phentsize;
    need(at + minEntry);
    if (u32(at) !== PT_LOAD) continue;
    loads.push(
      is64
        ? { offset: word(at + 8), vaddr: word(at + 16), align: word(at + 48) }
        : { offset: word(at + 4), vaddr: word(at + 8), align: word(at + 28) },
    );
  }
  return { bits: is64 ? 64 : 32, loads };
}

/** Bir hizalama değeri 16 KB sayfa için yeterli mi (2'nin kuvveti ve en az 16384). */
export function isPageAligned(align, page = PAGE_16K) {
  return align >= page && (align & (align - 1)) === 0;
}

/**
 * Tek bir `.so` içeriğini denetler.
 * @returns {{ bits: 32 | 64 | null, align: number | null, ok: boolean, reason: string | null }}
 */
export function checkElf(buffer, page = PAGE_16K) {
  let elf;
  try {
    elf = readElfLoadSegments(buffer);
  } catch (error) {
    return { bits: null, align: null, ok: false, reason: error.message };
  }
  if (elf.loads.length === 0) {
    return { bits: elf.bits, align: null, ok: false, reason: 'LOAD segmenti yok' };
  }
  const align = Math.min(...elf.loads.map((load) => load.align));
  const ok = elf.loads.every((load) => isPageAligned(load.align, page));
  return { bits: elf.bits, align, ok, reason: ok ? null : `LOAD hizası ${align} < ${page}` };
}

/** Yerel dosya başlığından verinin zip içindeki başlangıç konumu. */
export function dataOffsetOf(buffer, entry) {
  const at = entry.localOffset;
  if (at + 30 > buffer.length || buffer.readUInt32LE(at) !== 0x04034b50) {
    throw new Error(`zip girdisi bozuk: ${entry.name}`);
  }
  return at + 30 + buffer.readUInt16LE(at + 26) + buffer.readUInt16LE(at + 28);
}

/**
 * AAB/APK (zip) içindeki yerel kütüphaneleri denetler.
 * @param {Buffer} archive
 * @param {{ zipAlignment?: boolean, strict32?: boolean, page?: number }} options
 *   `zipAlignment`: APK için saklanan `.so` verisinin zip içi hizası da denetlenir.
 * @returns {{ name: string, abi: string, bits: number | null, align: number | null,
 *   status: 'ok' | 'unaligned' | 'zip-unaligned' | 'invalid' | 'skipped-32bit', reason: string | null }[]}
 */
export function checkArchive(
  archive,
  { zipAlignment = false, strict32 = false, page = PAGE_16K } = {},
) {
  const results = [];
  for (const entry of readZipEntries(archive)) {
    const abi = abiOfPath(entry.name);
    if (!abi) continue;
    let content;
    try {
      content = readZipEntry(archive, entry);
    } catch (error) {
      results.push({
        name: entry.name,
        abi,
        bits: null,
        align: null,
        status: 'invalid',
        reason: error.message,
      });
      continue;
    }
    const elf = checkElf(content, page);
    const base = { name: entry.name, abi, bits: elf.bits, align: elf.align };
    if (elf.bits === null || elf.align === null) {
      results.push({ ...base, status: 'invalid', reason: elf.reason });
      continue;
    }
    const is32 = elf.bits === 32 || ABI_BITS[abi] === 32;
    if (!elf.ok) {
      if (is32 && !strict32) {
        results.push({ ...base, status: 'skipped-32bit', reason: elf.reason });
      } else {
        results.push({ ...base, status: 'unaligned', reason: elf.reason });
      }
      continue;
    }
    if (zipAlignment && entry.method === 0 && !(is32 && !strict32)) {
      const offset = dataOffsetOf(archive, entry);
      if (offset % page !== 0) {
        results.push({
          ...base,
          status: 'zip-unaligned',
          reason: `zip içi veri konumu ${offset}, ${page}'ün katı değil (zipalign -P 16)`,
        });
        continue;
      }
    }
    results.push({ ...base, status: 'ok', reason: null });
  }
  return results;
}

/**
 * Arşiv türünü içerikten anlar (uzantıya güvenilmez): kökte `AndroidManifest.xml` → APK,
 * `base/manifest/AndroidManifest.xml` → AAB; ikisi de yoksa `null`.
 * @param {{ name: string }[]} entries
 * @returns {'apk' | 'aab' | null}
 */
export function archiveKind(entries) {
  const names = new Set(entries.map((entry) => entry.name));
  if (names.has('base/manifest/AndroidManifest.xml')) return 'aab';
  if (names.has('AndroidManifest.xml')) return 'apk';
  return null;
}

/**
 * Türü içerikten belirleyip denetler. APK'da zip hizası da denetlenir.
 * @returns {{ kind: 'apk' | 'aab' | null, results: ReturnType<typeof checkArchive> }}
 *   `kind` null ise arşiv AAB/APK değildir, `results` boştur.
 */
export function checkPackage(archive, { strict32 = false, page = PAGE_16K } = {}) {
  const kind = archiveKind(readZipEntries(archive));
  if (!kind) return { kind: null, results: [] };
  return { kind, results: checkArchive(archive, { zipAlignment: kind === 'apk', strict32, page }) };
}

/**
 * Sonuçların özeti. Geçmesi için: hata yok ve en az bir 64 bit kütüphane uygun.
 * Hiç `.so` yoksa (`empty`) ya da yalnız 32 bit kütüphane varsa (`no64`) geçmez.
 */
export function summarize(results) {
  const failures = results.filter((r) => r.status !== 'ok' && r.status !== 'skipped-32bit');
  const skipped = results.filter((r) => r.status === 'skipped-32bit');
  const ok = results.filter((r) => r.status === 'ok');
  // Boş sonuç geçmez: React Native uygulamasında her zaman `.so` vardır; yoksa yanlış dosya
  // verilmiştir (Y1b dersi: boş rapor yeşil sayılmamalı).
  const empty = results.length === 0;
  // Yalnız 32 bit kütüphaneli paket de geçmez: 16 KB cihazları 64 bittir ve Play 64 bit ister;
  // 64 bit kütüphane yoksa denetlenecek bir şey kalmamıştır (yanlış/eksik derleme).
  const no64 = !empty && !ok.some((r) => r.bits === 64);
  return { passed: !empty && !no64 && failures.length === 0, empty, no64, failures, skipped, ok };
}

const STATUS_TEXT = {
  ok: 'uygun',
  unaligned: 'UYGUN DEĞİL',
  'zip-unaligned': 'ZIP HİZASI YANLIŞ',
  invalid: 'OKUNAMADI',
  'skipped-32bit': '32 bit, denetlenmedi',
};

/** Betik çıktısı (Türkçe, satır satır). */
export function formatReport(file, results) {
  const summary = summarize(results);
  const lines = [`16 KB sayfa denetimi: ${file}`];
  if (summary.empty) {
    lines.push('HATA: arşivde lib/<abi>/*.so bulunamadı (AAB/APK mı?).');
    return lines.join('\n');
  }
  const sorted = [...results].sort((a, b) => a.name.localeCompare(b.name));
  for (const r of sorted) {
    const align = r.align === null ? '-' : String(r.align);
    const reason = r.status === 'ok' ? '' : ` (${r.reason})`;
    lines.push(`  ${STATUS_TEXT[r.status]}  ${r.name}  align=${align}${reason}`);
  }
  lines.push(
    `Sonuç: ${summary.ok.length} uygun, ${summary.failures.length} hatalı, ` +
      `${summary.skipped.length} atlanan (32 bit).`,
  );
  if (summary.no64) lines.push('HATA: uygun 64 bit (arm64-v8a / x86_64) kütüphane yok.');
  lines.push(
    summary.passed ? 'GEÇTİ' : "KALDI: hatalı kütüphaneler düzeltilmeden Play'e yüklenmez.",
  );
  return lines.join('\n');
}
