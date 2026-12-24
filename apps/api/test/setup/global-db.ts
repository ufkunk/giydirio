/**
 * Vitest global kurulumu: API entegrasyon testleri için AYRI bir test veritabanı hazırlar.
 *
 * - Kaynak: `KOMBIN_TEST_DATABASE_URL`; yoksa `DATABASE_URL`'deki veritabanı adının sonuna `_test`
 *   eklenir. `DATABASE_URL` ortamda yoksa `apps/api/.env` okunur (K2 ile aynı; ortamdaki değeri ezmez).
 * - Veritabanı adı `_test` ile bitmek ZORUNDADIR: kurulum onu siler ve yeniden oluşturur (geliştirme
 *   veritabanına dokunmaz). Adres `DATABASE_URL`'den türetildiyse sunucu yerel olmalıdır.
 * - Şema `prisma migrate deploy` ile kurulur (CHECK'ler, ICU denetimi, trigger dahil).
 * - Adres yoksa veya sunucuya bağlanılamazsa DB'li testler açık mesajla ATLANIR; `KOMBIN_REQUIRE_DB=1`
 *   iken atlanmaz, kurulum hata verir (CI'da sessiz atlama olmasın).
 *
 * Not: K2'nin `schema.integration.test.ts` dosyası test veritabanını değil `DATABASE_URL`'i kullanır
 * ve her testi ROLLBACK ile geri alır.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    testDatabaseUrl: string | null;
    testDatabaseSkipReason: string | null;
  }
}

const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOCAL_DB_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function skip(project: TestProject, reason: string): void {
  if (process.env.KOMBIN_REQUIRE_DB === '1') {
    throw new Error(`KOMBIN_REQUIRE_DB=1 ama test veritabanı kurulamadı: ${reason}`);
  }
  console.warn(`\n[test-db] ${reason} Veritabanı entegrasyon testleri ATLANDI.\n`);
  project.provide('testDatabaseUrl', null);
  project.provide('testDatabaseSkipReason', reason);
}

export default async function setup(project: TestProject): Promise<void> {
  const envFile = path.join(apiDir, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const explicit = process.env.KOMBIN_TEST_DATABASE_URL;
  const base = process.env.DATABASE_URL;
  if (!explicit && !base) {
    skip(project, 'DATABASE_URL yok (ortamda da apps/api/.env içinde de).');
    return;
  }
  let testUrl: URL;
  if (explicit) {
    testUrl = new URL(explicit);
  } else {
    testUrl = new URL(base!);
    testUrl.pathname = `/${decodeURIComponent(testUrl.pathname.replace(/^\//, ''))}_test`;
    if (!LOCAL_DB_HOSTS.has(testUrl.hostname)) {
      throw new Error(
        `Test veritabanı adresi DATABASE_URL'den türetildi ve sunucu yerel değil (${testUrl.hostname}); ` +
          'bilerek yapıyorsanız KOMBIN_TEST_DATABASE_URL verin.',
      );
    }
  }
  const dbName = decodeURIComponent(testUrl.pathname.replace(/^\//, ''));
  if (!/^[a-z0-9_]+_test$/.test(dbName)) {
    throw new Error('Test veritabanının adı küçük harf/rakam/_ içermeli ve "_test" ile bitmeli.');
  }

  const adminUrl = new URL(testUrl);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Client({
    connectionString: adminUrl.toString(),
    connectionTimeoutMillis: 3000,
  });
  try {
    await admin.connect();
  } catch {
    skip(project, `PostgreSQL'e bağlanılamadı (${testUrl.host}).`);
    return;
  }
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    // Sunucunun varsayılan locale'i (geliştirme veritabanıyla aynı; şema A-25).
    await admin.query(`CREATE DATABASE "${dbName}" TEMPLATE template0`);
  } finally {
    await admin.end();
  }

  const require = createRequire(import.meta.url);
  const prismaCli = path.join(
    path.dirname(require.resolve('prisma/package.json')),
    'build',
    'index.js',
  );
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: testUrl.toString() };
  delete env.SHADOW_DATABASE_URL;
  execFileSync(
    process.execPath,
    [prismaCli, 'migrate', 'deploy', '--config', 'prisma/prisma.config.mjs'],
    { cwd: apiDir, env, stdio: 'pipe' },
  );

  project.provide('testDatabaseUrl', testUrl.toString());
  project.provide('testDatabaseSkipReason', null);
}
