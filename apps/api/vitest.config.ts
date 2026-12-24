import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // Ayrı test veritabanını kurar (test/setup/global-db.ts). Veritabanı yoksa DB'li testler atlanır;
    // KOMBIN_REQUIRE_DB=1 iken atlanmaz, koşu hata verir.
    globalSetup: ['test/setup/global-db.ts'],
    // DB'li testler aynı test veritabanını paylaşır; dosyalar sırayla çalışır.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 120_000,
  },
});
