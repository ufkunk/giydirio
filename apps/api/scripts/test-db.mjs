// `npm run test:db -w @kombin/api`: API testlerini veritabanı ZORUNLU olarak yerel geliştirme
// Postgres'iyle çalıştırır (infra/docker-compose.dev.yml `kombin-postgres`, 127.0.0.1:5434).
//
// GİZLİ BİLGİ YOKTUR: varsayılanlar compose dosyasında zaten yazılı, herkesçe bilinen `dev-only`
// değerleridir (kullanıcı kombin, şifre kombin_dev). Hepsi ortam değişkeniyle ezilebilir:
//   KOMBIN_POSTGRES_USER, KOMBIN_POSTGRES_PASSWORD, KOMBIN_POSTGRES_PORT (compose ile aynı adlar),
//   KOMBIN_TEST_DATABASE_URL (tam adres; verilirse diğerleri kullanılmaz).
// Test veritabanı (`kombin_test`) her koşuda silinip yeniden kurulur (test/setup/global-db.ts);
// geliştirme veritabanına (`kombin`) dokunulmaz.
//
// K3 Y4: ortamdaki `DATABASE_URL` KULLANILMAZ. K2 şema testleri `DATABASE_URL`'e yazar (ROLLBACK ile),
// bu yüzden alt sürece her zaman test veritabanının adresi verilir; kabukta geliştirme ya da başka bir
// veritabanının adresi açık kalmışsa ona dokunulmaz.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const user = process.env.KOMBIN_POSTGRES_USER || 'kombin';
const password = process.env.KOMBIN_POSTGRES_PASSWORD || 'kombin_dev';
const port = process.env.KOMBIN_POSTGRES_PORT || '5434';
const fallbackUrl = `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${port}/kombin_test`;

const testUrl = process.env.KOMBIN_TEST_DATABASE_URL || fallbackUrl;

const dbName = decodeURIComponent(new URL(testUrl).pathname.replace(/^\//, ''));
if (!/^[a-z0-9_]+_test$/.test(dbName)) {
  console.error(
    '[test-db] Test veritabanının adı küçük harf/rakam/_ içermeli ve "_test" ile bitmeli.',
  );
  process.exit(2);
}
if (process.env.DATABASE_URL && process.env.DATABASE_URL !== testUrl) {
  console.warn(
    '[test-db] Ortamdaki DATABASE_URL yok sayıldı; testler yalnız test veritabanını kullanır.',
  );
}

const env = {
  ...process.env,
  KOMBIN_REQUIRE_DB: '1',
  KOMBIN_TEST_DATABASE_URL: testUrl,
  // K2 şema testleri `DATABASE_URL`'i kullanır (her testi ROLLBACK ile geri alır); her zaman
  // migration'ı kurulmuş test veritabanı verilir (ortamdaki değer değil).
  DATABASE_URL: testUrl,
};

const require = createRequire(import.meta.url);
const vitest = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
const result = spawnSync(process.execPath, [vitest, 'run', ...process.argv.slice(2)], {
  env,
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
