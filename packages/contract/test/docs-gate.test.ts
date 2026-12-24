// docs-gate.ts atlama kuralı (Kugisaki Ö-1). Gerçek belgelere dokunulmaz: varlık denetimi
// enjekte edilir.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DOCS_DIR, DOC_FILES, docsGate } from './docs-gate.ts';

const ROOT = resolve('/sanal-kok');
const all = new Set([
  resolve(ROOT, DOCS_DIR),
  ...Object.values(DOC_FILES).map((p) => resolve(ROOT, p)),
]);
const flow = resolve(ROOT, DOC_FILES.flow);

describe('belge testlerinin atlanma kuralı', () => {
  it('hepsi varsa atlanmaz, eksik yok', () => {
    const gate = docsGate({ root: ROOT, env: {}, exists: (p) => all.has(p) });
    expect(gate.skip).toBe(false);
    expect(gate.missing).toEqual([]);
  });

  it('docs/kombin varken akis.md yoksa atlanmaz ve eksik olarak bildirilir', () => {
    const gate = docsGate({ root: ROOT, env: {}, exists: (p) => p !== flow && all.has(p) });
    expect(gate.skip).toBe(false);
    expect(gate.missing).toEqual(['flow']);
  });

  it('docs/kombin hiç yoksa atlanır', () => {
    const gate = docsGate({ root: ROOT, env: {}, exists: () => false });
    expect(gate.skip).toBe(true);
  });

  it('KOMBIN_REQUIRE_DOCS=1 iken klasör yoksa da atlanmaz', () => {
    const gate = docsGate({ root: ROOT, env: { KOMBIN_REQUIRE_DOCS: '1' }, exists: () => false });
    expect(gate.skip).toBe(false);
    expect(gate.missing).toHaveLength(Object.keys(DOC_FILES).length);
  });

  it('KOMBIN_REQUIRE_DOCS 1 dışında bir değerse etkisizdir', () => {
    const gate = docsGate({ root: ROOT, env: { KOMBIN_REQUIRE_DOCS: '0' }, exists: () => false });
    expect(gate.skip).toBe(true);
  });

  it('gerçek kökte akis.md yokmuş gibi: atlanmaz, flow eksik', () => {
    const realRoot = resolve(import.meta.dirname, '../../../..');
    const realFlow = resolve(realRoot, DOC_FILES.flow);
    const gate = docsGate({
      root: realRoot,
      env: {},
      exists: (p) => p !== realFlow && existsSync(p),
    });
    // Tomodachi çalışma alanı dışında (tek başına klon) docs/kombin yoktur; o zaman atlanır.
    if (!existsSync(gate.docsDir)) {
      expect(gate.skip).toBe(true);
      return;
    }
    expect(gate.skip).toBe(false);
    expect(gate.missing).toContain('flow');
  });
});
