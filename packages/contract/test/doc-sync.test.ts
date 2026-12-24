// Sabitlerin belgelerle birebir eşleştiğini belgelerin kendisinden okuyarak denetler.
// Belgeler Tomodachi çalışma alanındadır (docs/kombin, docs/tasarim/kombin). Atlama kuralı
// docs-gate.ts'de: yalnız `docs/kombin/` hiç yoksa atlanır (Kombin deposu tek başına
// klonlandığında, ör. GitHub CI); klasör varken eksik belge testi düşürür;
// `KOMBIN_REQUIRE_DOCS=1` ise hiç atlanmaz.
// Başka konum için: KOMBIN_DOCS_ROOT=<docs klasörünün bir üstü>.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ACTIVITIES,
  ACTIVITY_LABELS_TR,
  CLEANUP_STATUSES,
  ERROR_CODES,
  ERROR_CODE_LIST,
  ITEM_CATEGORIES,
  ITEM_CATEGORY_LABELS_TR,
  ITEM_COLORS,
  ITEM_COLOR_LABELS_TR,
  ITEM_VIEWS,
  META_LIMITS,
  PROCESSING_STATUSES,
  ROLES,
  SEASONS,
  SEASON_LABELS_TR,
  avatarName,
} from '../src/index.ts';
import { docsGate } from './docs-gate.ts';

const root = process.env.KOMBIN_DOCS_ROOT ?? resolve(import.meta.dirname, '../../../..');
const gate = docsGate({ root });
const { paths } = gate;
const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

/** "## N." başlığından bir sonraki "## " başlığına kadar olan bölüm. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}`);
  if (start < 0) throw new Error(`Bölüm bulunamadı: ${heading}`);
  const end = text.indexOf('\n## ', start + heading.length + 1);
  return text.slice(start, end < 0 ? undefined : end);
}

/** `type X = "A" | "B" ...;` içindeki dize değerleri (sözleşme bölüm 2). */
function unionValues(block: string, typeName: string): string[] {
  const match = new RegExp(`type ${typeName} =([^;]+);`).exec(block);
  if (!match?.[1]) throw new Error(`Tip bulunamadı: ${typeName}`);
  return [...match[1].matchAll(/"([A-Z_]+)"/g)].map((m) => m[1] ?? '');
}

/** Prisma şemasındaki `enum X { A B C }` değerleri (şema belgesi). */
function prismaEnum(text: string, name: string): string[] {
  const match = new RegExp(`enum ${name}\\s*\\{([^}]*)\\}`).exec(text);
  if (!match?.[1]) throw new Error(`Enum bulunamadı: ${name}`);
  return match[1].trim().split(/\s+/);
}

/** "Etiket: A, B (açıklama), C." satırındaki listeyi parantezleri atarak verir. */
function listAfter(text: string, marker: string): string[] {
  const line = text.split('\n').find((l) => l.includes(marker));
  if (!line) throw new Error(`Satır bulunamadı: ${marker}`);
  const rest = line.slice(line.indexOf(marker) + marker.length);
  const list = rest.slice(0, rest.indexOf('.'));
  return list.split(',').map((s) => s.replace(/\([^)]*\)/g, '').trim());
}

describe.skipIf(gate.skip)('belgelerle eşleşme', () => {
  it('belge klasörü ve bütün belge dosyaları var', () => {
    expect(gate.missing, `Eksik belge (kök: ${root})`).toEqual([]);
  });
  it('enum değerleri sözleşme bölüm 2 ile aynı', () => {
    const types = section(read(paths.contract), '## 2. Ortak veri tipleri');
    expect(unionValues(types, 'Role')).toEqual([...ROLES]);
    expect(unionValues(types, 'ItemCategory')).toEqual([...ITEM_CATEGORIES]);
    expect(unionValues(types, 'ItemColor')).toEqual([...ITEM_COLORS]);
    expect(unionValues(types, 'Season')).toEqual([...SEASONS]);
    expect(unionValues(types, 'Activity')).toEqual([...ACTIVITIES]);
    expect(unionValues(types, 'ProcessingStatus')).toEqual([...PROCESSING_STATUSES]);
    expect(unionValues(types, 'CleanupStatus')).toEqual([...CLEANUP_STATUSES]);
    expect(unionValues(types, 'ItemView')).toEqual([...ITEM_VIEWS]);
  });

  it('enum değerleri şema belgesindeki Prisma enumlarıyla aynı', () => {
    const schema = read(paths.schema);
    expect(prismaEnum(schema, 'UserRole')).toEqual([...ROLES]);
    expect(prismaEnum(schema, 'ItemCategory')).toEqual([...ITEM_CATEGORIES]);
    expect(prismaEnum(schema, 'ItemColor')).toEqual([...ITEM_COLORS]);
    expect(prismaEnum(schema, 'Season')).toEqual([...SEASONS]);
    expect(prismaEnum(schema, 'Activity')).toEqual([...ACTIVITIES]);
    expect(prismaEnum(schema, 'ProcessingStatus')).toEqual([...PROCESSING_STATUSES]);
    expect(prismaEnum(schema, 'CleanupStatus')).toEqual([...CLEANUP_STATUSES]);
    expect(prismaEnum(schema, 'ItemView')).toEqual([...ITEM_VIEWS]);
  });

  it('hata kodları, HTTP durumları ve mesajlar sözleşme bölüm 3 ile aynı', () => {
    const table = section(read(paths.contract), '## 3. Hata kodları');
    const rows = [...table.matchAll(/^\| (\d{3}) \| `([A-Z_]+)` \| .* \| (.*) \|$/gm)];
    const fromDoc = rows.map((m) => {
      const quoted = /"([^"]+)"/.exec(m[3] ?? '');
      return { code: m[2] ?? '', status: Number(m[1]), message: quoted?.[1] ?? null };
    });
    expect(fromDoc.map((r) => r.code)).toEqual(ERROR_CODE_LIST);
    for (const row of fromDoc) {
      expect(ERROR_CODES[row.code as keyof typeof ERROR_CODES], row.code).toEqual({
        status: row.status,
        message: row.message,
      });
    }
  });

  it('GET /meta limits sözleşme 4.2 örneğiyle aynı', () => {
    const meta = section(read(paths.contract), '## 4. Sistem');
    const json = /### 4\.2[\s\S]*?```json\n([\s\S]*?)\n```/.exec(meta)?.[1];
    expect(json).toBeDefined();
    const parsed = JSON.parse(json ?? '{}') as { limits: unknown };
    expect(parsed.limits).toEqual(META_LIMITS);
  });

  it('Türkçe etiketler requirements ve tasarım listeleriyle aynı', () => {
    const req = read(paths.requirements);
    expect(listAfter(req, 'Sabit liste: ')).toEqual(Object.values(ACTIVITY_LABELS_TR));
    expect(listAfter(req, '**Kategori (zorunlu, tek seçim):** ')).toEqual(
      Object.values(ITEM_CATEGORY_LABELS_TR),
    );
    expect(listAfter(req, '**Mevsim/sıcaklık (zorunlu, çoklu seçim):** ')).toEqual(
      Object.values(SEASON_LABELS_TR),
    );
    const design = read(paths.designReadme);
    const colors = listAfter(design, 'API `ItemColor` ile birebir: ').map((s) =>
      s.replace(/`#[0-9A-F]{6}`/i, '').trim(),
    );
    expect(colors).toEqual(Object.values(ITEM_COLOR_LABELS_TR));
  });

  it('avatar adları tasarım tablosuyla aynı (akis.md tutturma tablosu)', () => {
    const flow = read(paths.flow);
    const rows = [...flow.matchAll(/^\| (\d{1,2}) \| ((?:Erkek|Kadın) avatar \d{1,2}) \| \d/gm)];
    expect(rows).toHaveLength(20);
    for (const row of rows) {
      expect(avatarName(Number(row[1]))).toBe(row[2]);
    }
  });
});
