-- Giydirio (kombin): media_files sayaç ve silme kuyruğu trigger'ı (schema.md 3.3, 7.2).
-- Şemadaki tek trigger. Medya satırları çok yoldan cascade ile silinir (parça, paylaşım, kopya,
-- hesap); kota sayacını (media_usage) ve dosya silme kuyruğunu (media_deletion_queue) her yolda
-- tek yerde uygular. Prisma diff trigger ve fonksiyonları görmez, sonraki migration'larda kaybolmaz.
-- Yalnız yeni nesne; veri kaybı riski yoktur. Geri alma: aynı klasördeki down.sql.

CREATE FUNCTION media_files_accounting() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  d_total bigint := 0;
  d_share bigint := 0;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    d_total := d_total - (OLD.large_bytes + OLD.small_bytes);
    -- rev. 1.8: kesik görüntü (ITEM_CUTOUT) gardırop medyasıdır, paylaşım payına girmez
    IF OLD.kind NOT IN ('ITEM_PHOTO', 'ITEM_CUTOUT') THEN d_share := d_share - (OLD.large_bytes + OLD.small_bytes); END IF;
  END IF;
  IF TG_OP IN ('UPDATE', 'INSERT') THEN
    d_total := d_total + (NEW.large_bytes + NEW.small_bytes);
    IF NEW.kind NOT IN ('ITEM_PHOTO', 'ITEM_CUTOUT') THEN d_share := d_share + (NEW.large_bytes + NEW.small_bytes); END IF;
  END IF;
  IF d_total <> 0 OR d_share <> 0 THEN
    UPDATE media_usage
       SET total_bytes = total_bytes + d_total,
           share_bytes = share_bytes + d_share,
           updated_at  = now()
     WHERE id = 1;
  END IF;
  IF TG_OP = 'DELETE' THEN
    INSERT INTO media_deletion_queue (storage_key, upload_key) VALUES (OLD.storage_key, OLD.upload_key);
    PERFORM pg_notify('kombin_media_deleted', '');
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER media_files_accounting_trg
AFTER INSERT OR UPDATE OF large_bytes, small_bytes OR DELETE ON media_files
FOR EACH ROW EXECUTE FUNCTION media_files_accounting();
