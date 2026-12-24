// Belge eşleşme testlerinin (doc-sync.test.ts) ne zaman atlanacağını belirler.
// Kural (Kugisaki Ö-1):
// - `docs/kombin/` klasörü hiç yoksa (Kombin deposu tek başına klonlanmış, ör. GitHub CI) atlanır.
// - Klasör varsa atlanmaz; eksik belge dosyası testi düşürür (sessizce geçmez).
// - `KOMBIN_REQUIRE_DOCS=1` ise hiç atlanmaz; klasör yoksa da test düşer.
// Yollar ve varlık denetimi parametre olarak verilebilir; böylece gerçek dosyaya dokunmadan
// "bir belge yok" durumu test edilir (docs-gate.test.ts).
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export const DOC_FILES = {
  contract: 'docs/kombin/api-contract.md',
  requirements: 'docs/kombin/requirements.md',
  schema: 'docs/kombin/schema.md',
  designReadme: 'docs/tasarim/kombin/README.md',
  flow: 'docs/tasarim/kombin/akis.md',
} as const;

export type DocKey = keyof typeof DOC_FILES;

/** Varlığı atlama kararını veren klasör. */
export const DOCS_DIR = 'docs/kombin';

export interface DocsGate {
  /** `true` ise belge testleri atlanır. */
  readonly skip: boolean;
  readonly paths: Readonly<Record<DocKey, string>>;
  /** Bulunamayan belgeler (atlanmıyorsa boş olmalı). */
  readonly missing: readonly DocKey[];
  readonly docsDir: string;
}

export interface DocsGateOptions {
  /** `docs` klasörünün bir üstü. */
  readonly root: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Varlık denetimi (testte yol enjeksiyonu için). Varsayılan `existsSync`. */
  readonly exists?: (path: string) => boolean;
}

export function docsGate({
  root,
  env = process.env,
  exists = existsSync,
}: DocsGateOptions): DocsGate {
  const paths = Object.fromEntries(
    Object.entries(DOC_FILES).map(([key, rel]) => [key, resolve(root, rel)]),
  ) as Record<DocKey, string>;
  const docsDir = resolve(root, DOCS_DIR);
  const requireDocs = env.KOMBIN_REQUIRE_DOCS === '1';
  const skip = !requireDocs && !exists(docsDir);
  const missing = (Object.keys(paths) as DocKey[]).filter((key) => !exists(paths[key]));
  return { skip, paths, missing, docsDir };
}
