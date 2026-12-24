// Tasarım belirteçleri tasarım kaynağıyla birebir mi (docs/tasarim/kombin/_kaynak/tokenlar.mjs)?
// Belge Tomodachi çalışma alanındadır; Kombin deposu tek başına klonlandığında (belge klasörü yok)
// karşılaştırma atlanır. `KOMBIN_REQUIRE_DOCS=1` iken atlanmaz; başka konum `KOMBIN_DOCS_ROOT`.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { themeFor } from '../src/theme/theme';
import { darkColors, lightColors, typography } from '../src/theme/tokens';

const docsRoot = process.env.KOMBIN_DOCS_ROOT ?? resolve(__dirname, '../../../../docs');
const tokenFile = join(docsRoot, 'tasarim/kombin/_kaynak/tokenlar.mjs');
const docsAvailable = existsSync(join(docsRoot, 'tasarim/kombin'));
const required = process.env.KOMBIN_REQUIRE_DOCS === '1';

function camel(name: string): string {
  return name.replace(/-([a-z0-9])/g, (_match, char: string) => char.toUpperCase());
}

/** `acik: { ... }` / `koyu: { ... }` bloklarındaki `'ad': '#değer'` çiftleri. */
function parseBlock(source: string, block: 'acik' | 'koyu'): Record<string, string> {
  const match = new RegExp(`${block}:\\s*\\{([^}]*)\\}`).exec(source);
  if (!match?.[1]) throw new Error(`tokenlar.mjs: ${block} bloğu bulunamadı`);
  const pairs: Record<string, string> = {};
  for (const [, key, value] of match[1].matchAll(/'?([a-z0-9-]+)'?\s*:\s*'([^']+)'/g)) {
    if (key && value) pairs[camel(key)] = value;
  }
  return pairs;
}

const describeDocs = docsAvailable || required ? describe : describe.skip;

describeDocs('tasarım belirteçleri (G1)', () => {
  it.each([
    ['acik', lightColors],
    ['koyu', darkColors],
  ] as const)('%s renkleri birebir', (block, palette) => {
    const expected = parseBlock(readFileSync(tokenFile, 'utf8'), block);
    expect(Object.keys(expected).length).toBeGreaterThan(30);
    expect(palette).toEqual(expected);
  });
});

describe('tema', () => {
  it('sistem ayarını izler; bilinmeyen ayarda açık tema', () => {
    expect(themeFor('dark').colors).toBe(darkColors);
    expect(themeFor('light').colors).toBe(lightColors);
    expect(themeFor(null).scheme).toBe('light');
    expect(themeFor('unspecified').scheme).toBe('light');
  });

  it('okunması gereken en küçük yazı 13; tek istisna label 12', () => {
    for (const [name, style] of Object.entries(typography)) {
      if (name === 'label') expect(style.fontSize).toBe(12);
      else expect(style.fontSize).toBeGreaterThanOrEqual(13);
    }
  });
});
