// Prisma 7 CLI yapılandırması (validate, migrate, generate). Sahibi: veritabanı (Toge Inumaki).
// Şema belgesi: docs/kombin/schema.md (Tomodachi çalışma alanında).
//
// Dosya prisma/ klasöründedir (sahiplik sınırı); CLI'ya `--config prisma/prisma.config.mjs` ile
// verilir. apps/api/package.json'daki `prisma:*` ve `db:*` betikleri bunu kendisi ekler.
//
// Prisma 7 .env dosyasını kendisi okumaz. Bu dosya varsa apps/api/.env'i Node'un yerleşik
// process.loadEnvFile() ile yükler; yoksa DATABASE_URL ortam değişkeninden okunur.
// DATABASE_URL yalnız veritabanına bağlanan komutlar (migrate dev/deploy/status, db execute,
// --from-config-datasource) için gerekir; validate/format/generate onsuz çalışır.
//
// UYARI: `prisma db push` KULLANILMAZ. CHECK kısıtları, ICU denetimi ve trigger yalnız
// migration SQL'indedir; db push onları kurmaz (schema.md bölüm 1).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'prisma/config';

const prismaDir = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(prismaDir, '..', '.env');
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

const databaseUrl = process.env.DATABASE_URL;
// İsteğe bağlı: `migrate dev` ve `migrate diff --from-migrations` için boş, atılabilir bir
// veritabanı (Prisma onu her seferinde sıfırlar). Asla gerçek veritabanı verilmez.
const shadowDatabaseUrl = process.env.SHADOW_DATABASE_URL;

export default defineConfig({
  schema: path.join(prismaDir, 'schema.prisma'),
  migrations: {
    path: path.join(prismaDir, 'migrations'),
  },
  ...(databaseUrl
    ? { datasource: { url: databaseUrl, ...(shadowDatabaseUrl ? { shadowDatabaseUrl } : {}) } }
    : {}),
});
