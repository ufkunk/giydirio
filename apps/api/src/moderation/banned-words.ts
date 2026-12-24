// Yasaklı kelime süzgeci (KOMBIN-MODERASYON-04; sözleşme 1.5; mimari 7.2). Liste veritabanında
// (`banned_words`), 60 sn önbellekle okunur. Karşılaştırma: Türkçe küçük harf, `ı/i ş/s ğ/g ü/u ö/o ç/c`
// eşleme, harf/rakam dışı karakterler ayırıcı; `WHOLE_WORD` kelime olarak, `SUBSTRING` kelime içinde.
// Hangi kelimenin eşleştiği hiçbir yere yazılmaz.
import type { PrismaClient } from '../db.ts';
import type { Clock } from '../lib/clock.ts';

export const BANNED_WORDS_CACHE_MS = 60_000;

const FOLD: Readonly<Record<string, string>> = {
  ı: 'i',
  ş: 's',
  ğ: 'g',
  ü: 'u',
  ö: 'o',
  ç: 'c',
  â: 'a',
  î: 'i',
  û: 'u',
};

/** Türkçe küçük harf + ASCII'ye katlama; harf/rakam dışı her dizi tek boşluk olur. */
export function foldForMatch(value: string): string {
  const lower = value.normalize('NFC').toLocaleLowerCase('tr-TR');
  let out = '';
  for (const ch of lower.normalize('NFD')) {
    if (/\p{M}/u.test(ch)) continue; // birleşik işaretler (ör. i̇ noktası)
    out += FOLD[ch] ?? ch;
  }
  return out
    .normalize('NFC')
    .replace(/[^\p{L}\p{Nd}]+/gu, ' ')
    .trim();
}

export interface BannedTerm {
  term: string;
  mode: 'WHOLE_WORD' | 'SUBSTRING';
}

export function matchesBanned(value: string, terms: readonly BannedTerm[]): boolean {
  const folded = foldForMatch(value);
  if (folded.length === 0) return false;
  const words = new Set(folded.split(' '));
  const compact = folded.replace(/ /g, '');
  for (const { term, mode } of terms) {
    const t = foldForMatch(term);
    if (t.length === 0) continue;
    if (mode === 'SUBSTRING') {
      if (folded.includes(t) || compact.includes(t.replace(/ /g, ''))) return true;
    } else if (t.includes(' ')) {
      if (` ${folded} `.includes(` ${t} `)) return true;
    } else if (words.has(t)) {
      return true;
    }
  }
  return false;
}

export interface BannedWordFilter {
  /** Eşleşme varsa `true`. */
  isBanned(value: string): Promise<boolean>;
}

export function createBannedWordFilter(prisma: PrismaClient, clock: Clock): BannedWordFilter {
  let cache: { terms: BannedTerm[]; loadedAt: number } | null = null;
  const load = async (): Promise<BannedTerm[]> => {
    const now = clock.now().getTime();
    if (cache && now - cache.loadedAt < BANNED_WORDS_CACHE_MS && now >= cache.loadedAt) {
      return cache.terms;
    }
    const rows = await prisma.bannedWord.findMany({ select: { term: true, matchMode: true } });
    const terms = rows.map((r) => ({ term: r.term, mode: r.matchMode }));
    cache = { terms, loadedAt: now };
    return terms;
  };
  return {
    isBanned: async (value) => matchesBanned(value, await load()),
  };
}

/** Veritabanısız testler: sabit liste. */
export function staticBannedWordFilter(terms: readonly BannedTerm[] = []): BannedWordFilter {
  return { isBanned: async (value) => matchesBanned(value, terms) };
}
