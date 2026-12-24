// Veritabanı gerektirmeyen şema denetimleri (K2, Toge Inumaki):
// 1) packages/contract enum'ları ↔ prisma/schema.prisma enum'ları (değer ve sıra birebir),
// 2) schema.prisma enum'ları ↔ init migration'daki CREATE TYPE (elle düzenlenen SQL kaymasın),
// 3) contract sınırları ↔ migration CHECK'leri (avatar 1..20, açıklama 2200, şikayet 500),
// 4) docs/kombin/schema.md'deki CHECK/dizin adları ↔ migration (belge ile kod ayrışmasın).
//    Belge Tomodachi çalışma alanındadır; `docs/kombin/` yoksa (Kombin deposu tek başına
//    klonlanmışsa) bu blok atlanır, KOMBIN_REQUIRE_DOCS=1 ise atlanmaz.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ACCEPTANCE_DOCUMENTS,
  ACTIVITIES,
  AVATAR_ID_MAX,
  AVATAR_ID_MIN,
  CLEANUP_STATUSES,
  CONSENT_ACTIONS,
  ITEM_CATEGORIES,
  ITEM_COLORS,
  ITEM_VIEWS,
  META_LIMITS,
  PROCESSING_STATUSES,
  ROLES,
  SEASONS,
  SHARE_VISIBILITIES,
} from '@kombin/contract';

const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const prismaDir = resolve(import.meta.dirname, '../prisma');
const schema = read(resolve(prismaDir, 'schema.prisma'));
const initSql = read(resolve(prismaDir, 'migrations/20261214000000_init/migration.sql'));

/** schema.prisma'daki bütün `enum X { ... }` blokları. */
function prismaEnums(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of text.matchAll(/^enum (\w+) \{([^}]*)\}/gm)) {
    const values = (m[2] ?? '')
      .split('\n')
      .map((l) => l.replace(/\/\/.*$/, '').trim())
      .filter(Boolean);
    out.set(m[1] ?? '', values);
  }
  return out;
}

/** Migration'daki `CREATE TYPE "X" AS ENUM ('A', 'B');` satırları. */
function sqlEnums(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of text.matchAll(/CREATE TYPE "(\w+)" AS ENUM \(([^)]*)\);/g)) {
    out.set(
      m[1] ?? '',
      [...(m[2] ?? '').matchAll(/'([A-Z0-9_]+)'/g)].map((v) => v[1] ?? ''),
    );
  }
  return out;
}

/** Migration'daki bir CHECK'in ifadesi (ad → ifade). */
function checkExpr(name: string): string {
  const m = new RegExp(`"${name}" CHECK \\(([\\s\\S]*?)\\)(?:,\\n|;\\n)`).exec(initSql);
  if (!m?.[1]) throw new Error(`CHECK bulunamadı: ${name}`);
  return m[1];
}

const enums = prismaEnums(schema);

describe('şema enum eşleşmeleri (DB gerektirmez)', () => {
  // contract dizisi ↔ Prisma enum adı. Sözleşmeye çıkmayan enum'lar (ör. CodePurpose,
  // RateLimitKeyType, MediaKind) contract'ta yoktur; burada yalnız iki tarafta da olanlar.
  const pairs: ReadonlyArray<readonly [string, readonly string[]]> = [
    ['UserRole', ROLES],
    ['ItemCategory', ITEM_CATEGORIES],
    ['ItemColor', ITEM_COLORS],
    ['Season', SEASONS],
    ['Activity', ACTIVITIES],
    ['ProcessingStatus', PROCESSING_STATUSES],
    ['CleanupStatus', CLEANUP_STATUSES],
    ['ItemView', ITEM_VIEWS],
    ['LegalDocument', ACCEPTANCE_DOCUMENTS],
    ['ConsentAction', CONSENT_ACTIONS],
    ['ShareVisibility', SHARE_VISIBILITIES],
  ];

  it.each(pairs)('%s: contract ile değer ve sıra birebir', (name, values) => {
    expect(enums.get(name)).toEqual([...values]);
  });

  it('schema.prisma enum listesi init migration CREATE TYPE listesiyle aynı', () => {
    const sql = sqlEnums(initSql);
    expect(enums.size).toBe(26);
    expect([...sql.keys()].sort()).toEqual([...enums.keys()].sort());
    for (const [name, values] of enums) {
      expect(sql.get(name), name).toEqual(values);
    }
  });
});

describe('contract sınırları ↔ migration CHECK (DB gerektirmez)', () => {
  it('avatar kimliği aralığı', () => {
    expect(checkExpr('user_preferences_avatar_id_chk')).toBe(
      `avatar_id IS NULL OR avatar_id BETWEEN ${AVATAR_ID_MIN} AND ${AVATAR_ID_MAX}`,
    );
  });

  it('paylaşım açıklaması ve şikayet açıklaması uzunluğu', () => {
    expect(checkExpr('shares_caption_len_chk')).toBe(
      `char_length(caption) <= ${META_LIMITS.captionChars}`,
    );
    expect(checkExpr('reports_description_len_chk')).toBe(
      `char_length(description) <= ${META_LIMITS.reportDescriptionChars}`,
    );
    expect(schema).toMatch(/caption\s+String\s+@default\(""\) @db\.VarChar\(2200\)/);
  });

  it('parça kopyası sırası paylaşım başına kopya sınırıyla uyumlu (0..n-1)', () => {
    expect(checkExpr('share_item_copies_position_chk')).toBe(
      `position BETWEEN 0 AND ${META_LIMITS.shareItemCopies - 1}`,
    );
  });
});

// ---------- Belge eşleşmesi ----------

const docsRoot = process.env.KOMBIN_DOCS_ROOT ?? resolve(import.meta.dirname, '../../../..');
const schemaDocPath = resolve(docsRoot, 'docs/kombin/schema.md');
const docsMissing = !existsSync(resolve(docsRoot, 'docs/kombin'));
const skipDocs = docsMissing && process.env.KOMBIN_REQUIRE_DOCS !== '1';

/** Belgede adı geçen ama bilerek kaldırılmış nesneler (schema.md rev. 1.2, 1.3). */
const REMOVED_IN_DOC = new Set([
  'rate_limit_counters_challenge_chk',
  'rate_limit_counters_challenge_key',
  'users_unverified_created_at_idx',
]);

describe.skipIf(skipDocs)('docs/kombin/schema.md ↔ migration adları', () => {
  const names = (text: string, re: RegExp) =>
    new Set([...text.matchAll(re)].map((m) => m[1] ?? ''));

  it("belgedeki her CHECK/dizin adı migration'da var; migration'daki her ad belgede geçiyor", () => {
    const doc = read(schemaDocPath);
    const docNames = names(doc, /`([a-z0-9_]+_(?:chk|idx|key))`/g);
    const sqlNames = names(initSql, /"([a-z0-9_]+_(?:chk|idx|key))"/g);

    const missingInSql = [...docNames].filter((n) => !sqlNames.has(n) && !REMOVED_IN_DOC.has(n));
    const missingInDoc = [...sqlNames].filter((n) => !docNames.has(n));
    expect(missingInSql, "belgede var, migration'da yok").toEqual([]);
    expect(missingInDoc, "migration'da var, belgede yok").toEqual([]);
    for (const n of REMOVED_IN_DOC) expect(sqlNames.has(n), n).toBe(false);
  });
});
