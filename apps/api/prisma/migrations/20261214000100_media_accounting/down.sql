-- Geri alma: 20261214000100_media_accounting (Prisma bunu uygulamaz; elle çalıştırılır).
-- Veri silmez. Uyarı: trigger kalkınca media_files'a yapılan yazılar media_usage'ı güncellemez
-- ve silinen dosyalar media_deletion_queue'ya girmez (diskte sahipsiz dosya kalır; haftalık
-- sahipsiz dosya süpürmesi ve media_usage uzlaştırması düzeltir). Yalnız API/worker durmuşken.
-- Ardından: DELETE FROM _prisma_migrations WHERE migration_name = '20261214000100_media_accounting';
BEGIN;
DROP TRIGGER IF EXISTS media_files_accounting_trg ON media_files;
DROP FUNCTION IF EXISTS media_files_accounting();
COMMIT;
