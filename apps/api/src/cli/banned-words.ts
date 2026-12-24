// `banned-words` komutu (sözleşme 19.1, KOMBIN-MODERASYON-04, şema 3.8 `banned_words`):
//   import <dosya> | import - → her satır bir terim; `<terim> --substring` kelime içi eşleşme;
//                               boş satır ve `#` ile başlayan satır atlanır. Var olan terimin
//                               eşleşme biçimi güncellenir. `-` standart girdiden okur (K10;
//                               en çok 1 MB, baştaki BOM atılır). Dosya ve standart girdi katı
//                               UTF-8 olarak çözülür (bozuksa çıkış 1); geçerli terim yoksa
//                               çıkış 1, hiçbir şey yazılmaz.
//   add <terim> [--substring] → ekler veya biçimini günceller
//   remove <terim>            → siler (yoksa çıkış 1)
//   list                      → bütün terimler
// Terimler süzgeçle aynı biçimde normalize edilir (`foldForMatch`); şema CHECK'i
// `^[a-z0-9]+( [a-z0-9]+)*$`, en çok 64 karakter. API listeyi 60 sn önbellekle okur.
import { readFile } from 'node:fs/promises';
import type { PrismaClient } from '../db.ts';
import { foldForMatch } from '../moderation/banned-words.ts';
import { decodeUtf8Strict, readStdinText, StdinError, UTF8_BOM } from './stdin.ts';

const TERM_PATTERN = /^[a-z0-9]+( [a-z0-9]+)*$/;
const TERM_MAX = 64;

export type MatchMode = 'WHOLE_WORD' | 'SUBSTRING';

export class BannedWordsError extends Error {
  constructor(
    message: string,
    /** 2: kullanım hatası, 1: işlem hatası. */
    readonly exitCode: 1 | 2 = 2,
  ) {
    super(message);
    this.name = 'BannedWordsError';
  }
}

/** Terimi normalize eder; şemaya uymuyorsa `null`. */
export function normalizeTerm(raw: string): string | null {
  const term = foldForMatch(raw);
  if (term.length === 0 || term.length > TERM_MAX || !TERM_PATTERN.test(term)) return null;
  return term;
}

export interface ImportResult {
  saved: number;
  /** Geçersiz satırların numaraları (1'den). */
  invalidLines: number[];
}

/** Dosya içeriğini satırlara ayırır (yazma yapmaz). */
export function parseImport(content: string): {
  entries: { term: string; mode: MatchMode }[];
  invalidLines: number[];
} {
  const byTerm = new Map<string, MatchMode>();
  const invalidLines: number[] = [];
  content.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) return;
    const substring = /\s--substring$/.test(trimmed);
    const term = normalizeTerm(substring ? trimmed.replace(/\s--substring$/, '') : trimmed);
    if (term === null) {
      invalidLines.push(index + 1);
      return;
    }
    byTerm.set(term, substring ? 'SUBSTRING' : 'WHOLE_WORD');
  });
  return { entries: [...byTerm].map(([term, mode]) => ({ term, mode })), invalidLines };
}

async function upsert(prisma: PrismaClient, term: string, mode: MatchMode): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO banned_words (term, match_mode) VALUES (${term}, ${mode}::"BannedWordMatch")
    ON CONFLICT (term) DO UPDATE SET match_mode = EXCLUDED.match_mode`;
}

export async function importBannedWords(
  prisma: PrismaClient,
  content: string,
): Promise<ImportResult> {
  const { entries, invalidLines } = parseImport(content);
  await prisma.$transaction(async (tx) => {
    for (const { term, mode } of entries) {
      await tx.$executeRaw`
        INSERT INTO banned_words (term, match_mode) VALUES (${term}, ${mode}::"BannedWordMatch")
        ON CONFLICT (term) DO UPDATE SET match_mode = EXCLUDED.match_mode`;
    }
  });
  return { saved: entries.length, invalidLines };
}

export interface BannedWordsInput {
  /** Dosya okuma (varsayılan `fs.readFile`). */
  readFile(file: string): Promise<string>;
  /** `import -`: standart girdiyi okur (varsayılan `process.stdin`). */
  readStdin(): Promise<string>;
}

const defaultInput: BannedWordsInput = {
  readFile: async (file) => decodeUtf8Strict(await readFile(file)),
  readStdin: () => readStdinText(),
};

/** Komutu çalıştırır; çıktı satırlarını döner. Hatalarda `BannedWordsError` atar. */
export async function runBannedWords(
  prisma: PrismaClient,
  args: readonly string[],
  input: Partial<BannedWordsInput> = {},
): Promise<string[]> {
  const io = { ...defaultInput, ...input };
  const [sub, ...rest] = args;
  switch (sub) {
    case 'list': {
      if (rest.length > 0) throw new BannedWordsError('list argüman almaz');
      const rows = await prisma.bannedWord.findMany({ orderBy: { term: 'asc' } });
      return [
        `Toplam ${rows.length} terim`,
        ...rows.map((r) => `  ${r.term}${r.matchMode === 'SUBSTRING' ? ' (kelime içi)' : ''}`),
      ];
    }
    case 'add': {
      const substring = rest.length === 2 && rest[1] === '--substring';
      if (rest.length !== 1 && !substring) {
        throw new BannedWordsError('Kullanım: banned-words add <terim> [--substring]');
      }
      const term = normalizeTerm(rest[0]!);
      if (term === null) throw new BannedWordsError('Geçersiz terim (harf, rakam ve tek boşluk)');
      await upsert(prisma, term, substring ? 'SUBSTRING' : 'WHOLE_WORD');
      return [`Eklendi: ${term}${substring ? ' (kelime içi)' : ''}`];
    }
    case 'remove': {
      if (rest.length !== 1) throw new BannedWordsError('Kullanım: banned-words remove <terim>');
      const term = normalizeTerm(rest[0]!);
      if (term === null) throw new BannedWordsError('Geçersiz terim (harf, rakam ve tek boşluk)');
      const removed = await prisma.$executeRaw`DELETE FROM banned_words WHERE term = ${term}`;
      if (removed === 0) throw new BannedWordsError(`Listede yok: ${term}`, 1);
      return [`Silindi: ${term}`];
    }
    case 'import': {
      if (rest.length !== 1) {
        throw new BannedWordsError('Kullanım: banned-words import <dosya> | import -');
      }
      const source = rest[0]!;
      let content: string;
      if (source === '-') {
        try {
          content = await io.readStdin();
        } catch (err) {
          throw new BannedWordsError(
            err instanceof StdinError ? err.message : 'Standart girdi okunamadı',
            1,
          );
        }
      } else {
        try {
          content = await io.readFile(source);
        } catch (err) {
          throw new BannedWordsError(
            err instanceof StdinError ? err.message : 'Dosya okunamadı',
            1,
          );
        }
      }
      if (content.startsWith(UTF8_BOM)) content = content.slice(1);
      // Boş girdi (0 geçerli terim) hatadır (Kugisaki K10 Ö-6): yanlış dosya, boş yönlendirme veya
      // kopmuş boru sessizce "Kaydedildi: 0" dememeli. Hiçbir şey yazılmaz.
      const parsed = parseImport(content);
      if (parsed.entries.length === 0) {
        throw new BannedWordsError(
          parsed.invalidLines.length > 0
            ? `Geçerli terim yok (geçersiz satırlar: ${parsed.invalidLines.join(', ')}); hiçbir şey yazılmadı`
            : 'Girdi boş (hiç terim yok); hiçbir şey yazılmadı',
          1,
        );
      }
      const result = await importBannedWords(prisma, content);
      const lines = [`Kaydedildi: ${result.saved} terim`];
      if (result.invalidLines.length > 0) {
        lines.push(`Atlanan geçersiz satırlar: ${result.invalidLines.join(', ')}`);
      }
      return lines;
    }
    default:
      throw new BannedWordsError(
        'Kullanım: banned-words import <dosya|-> | add <terim> [--substring] | remove <terim> | list',
      );
  }
}
