#!/usr/bin/env bash
# Giydirio (kombin) yedekten geri dönme: kombin-backup'ın ürettiği bir yedeği (db.dump + media/)
# kombin-prod projesine geri yükler. Sahibi: devops (Megumi Fushiguro).
# Kaynak: docs/kombin/architecture.md 3.4 (KOMBIN-NFR-06: "Kombin yedeği ayrı geri yüklenebilir");
# adım adım: docs/kombin/deploy.md "Yedekten geri dönme". Tomodachi'ye HİÇ dokunmaz.
#
# Kurulum: /usr/local/sbin/kombin-restore (root, 755). Kullanım (root):
#   kombin-restore --from /var/backups/kombin/20261220T041500Z --confirm kombin-prod
#   kombin-restore --from <klasör> --confirm kombin-prod --overwrite    # DOLU veritabanı/medyayı EZER
#
# Seçenekler:
#   --from DIR        geri yüklenecek yedek klasörü (zorunlu)
#   --confirm PROJE   birebir "kombin-prod" (zorunlu; yanlış hedefe karşı)
#   --overwrite       hedefte veri VARSA da devam: veritabanı silinip yeniden oluşturulur, medya volume'ü
#                     yedektekiyle birebir eşitlenir (uploads/ ve tmp/ dahil yedekte olmayan her şey silinir).
#                     Bu bayrak yoksa ve hedef boş değilse HİÇBİR ŞEY değiştirilmeden çıkılır (kod 5).
#   --no-start        sonunda api/worker'ı başlatma (yalnız postgres açık kalır)
#
# Sıra: kilit -> sağlama + medya listesi denetimi -> postgres (yoksa başlat) -> hedef boş mu? ->
#       api/worker durdur -> veritabanını yeniden oluştur + pg_restore -> medyayı eşitle -> denetim
#       (migration listesi, medya listesi) -> çalışan sürümün migrate'i (eksik migration) -> api/worker başlat.
#
# Şifre istemez ve yazmaz (postgres konteynerinde yerel soket). Yedek kilidini (kombin-backup ve
# kombin-deploy ile ortak) baştan sona tutar.
# Çıkış kodları: 0 başarılı, 1 hata, 2 kullanım/onay hatası, 3 kilit alınamadı, 5 hedef boş değil.
# 1, 2, 3, 5 için "veritabanı yeniden oluşturuluyor" satırından önce çıkılırsa hiçbir veri değişmemiştir.

set -Eeuo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export LC_ALL=C.UTF-8

readonly PROJECT=kombin-prod
readonly APP_DIR=/opt/kombin
readonly DB_SERVICE=kombin-postgres
readonly MEDIA_VOLUME=kombin_prod_media
BACKUP_DIR=${KOMBIN_BACKUP_DIR:-/var/backups/kombin}
LOCK_WAIT=${KOMBIN_RESTORE_LOCK_WAIT:-900}

log() { printf '%s [kombin-geri-donme] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() {
  local code=$1
  shift
  log "HATA: $*"
  exit "$code"
}

FROM=''
CONFIRM=''
OVERWRITE=0
START=1
while (($#)); do
  case $1 in
    --from) FROM=${2:-}; shift 2 ;;
    --confirm) CONFIRM=${2:-}; shift 2 ;;
    --overwrite) OVERWRITE=1; shift ;;
    --no-start) START=0; shift ;;
    -h | --help) sed -n '2,/^$/p' "$0"; exit 0 ;;
    *) die 2 "bilinmeyen argüman: $1 (--help)" ;;
  esac
done
[[ $EUID -eq 0 ]] || die 2 "root olarak çalıştırılmalı"
[[ -n $FROM ]] || die 2 "--from zorunlu"
[[ $CONFIRM == "$PROJECT" ]] || die 2 "--confirm $PROJECT yazılmalı (birebir); hiçbir şey değiştirilmedi"
FROM=$(cd "$FROM" && pwd -P) || die 2 "yedek klasörü yok: $FROM"
for c in docker flock rsync sha256sum; do
  command -v "$c" > /dev/null 2>&1 || die 1 "'$c' yok"
done

# --- 0) Kilit ---------------------------------------------------------------------------------
install -d -m 700 "$BACKUP_DIR"
exec 9>> "$BACKUP_DIR/.lock"
flock -w "$LOCK_WAIT" 9 || die 3 "yedek kilidi $LOCK_WAIT sn içinde alınamadı; hiçbir şey değiştirilmedi"
log "yedek kilidi alındı ($BACKUP_DIR/.lock)"

TMP=''
cleanup() {
  local rc=$?
  [[ -n $TMP ]] && rm -rf -- "$TMP" || true
  exit "$rc"
}
trap cleanup EXIT
TMP=$(mktemp -d)

# --- 1) Yedek bütün mü? -----------------------------------------------------------------------
for f in db.dump migrations.txt media-list.txt manifest.txt SHA256SUMS; do
  [[ -f $FROM/$f ]] || die 1 "yedekte $f yok (yarım veya yanlış klasör): $FROM"
done
[[ -d $FROM/media ]] || die 1 "yedekte media/ yok: $FROM"
(cd "$FROM" && sha256sum -c --quiet SHA256SUMS) || die 1 "sağlama tutmuyor, yedek bozuk: $FROM"
(cd "$FROM/media" && find . -type f -printf '%P\t%s\n' | sort) > "$TMP/media-now.txt"
cmp -s "$FROM/media-list.txt" "$TMP/media-now.txt" ||
  die 1 "yedekteki medya klasörü media-list.txt ile aynı değil (eksik/değişmiş dosya); geri yüklenmez"
[[ ! -e $FROM/media/uploads && ! -e $FROM/media/tmp ]] || die 1 "yedek medyası yedek dışı klasör içeriyor"
log "yedek denetimi tamam: $(basename -- "$FROM") ($(grep -c . "$FROM/media-list.txt" || true) medya dosyası)"

# --- 2) Hedef ---------------------------------------------------------------------------------
# oneoff=False: tek seferlik `kdc run` konteynerleri (sunucu komutları) api/worker sanılmasın.
cid_of() {
  docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=$1" \
    --filter "label=com.docker.compose.oneoff=False" | awk 'NR == 1'
}
running() { [[ -n $1 && $(docker inspect -f '{{.State.Running}}' "$1" 2> /dev/null) == true ]]; }
release_version() {
  local v=''
  [[ -f $APP_DIR/release.env ]] && v=$(sed -n 's/^KOMBIN_VERSION=//p' "$APP_DIR/release.env" | tail -n 1)
  [[ $v =~ ^[0-9a-f]{12}$ ]] && printf '%s\n' "$v"
}
VER=$(release_version || true)
dc() {
  KOMBIN_VERSION=${VER:-geri-yukleme} docker compose --project-directory "$APP_DIR" \
    -f "$APP_DIR/docker-compose.prod.yml" --env-file "$APP_DIR/.env" "$@"
}

pg=$(cid_of "$DB_SERVICE")
if ! running "$pg"; then
  log "$DB_SERVICE çalışmıyor; başlatılıyor"
  dc up -d --wait --wait-timeout 180 "$DB_SERVICE" || die 1 "$DB_SERVICE başlatılamadı (kombin_ingress ağı yoksa önce: docs/kombin/deploy.md)"
  pg=$(cid_of "$DB_SERVICE")
fi
psql_db() { # $1 = veritabanı (boşsa POSTGRES_DB), SQL stdin'den
  docker exec -i "$pg" sh -c 'exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "${1:-$POSTGRES_DB}" -tA -F " "' sh "${1:-}"
}
media_dst=$(docker volume inspect -f '{{.Mountpoint}}' "$MEDIA_VOLUME" 2> /dev/null) || {
  log "medya volume'ü yok; oluşturuluyor"
  docker volume create "$MEDIA_VOLUME" > /dev/null || die 1 "medya volume'ü oluşturulamadı"
  media_dst=$(docker volume inspect -f '{{.Mountpoint}}' "$MEDIA_VOLUME")
}
[[ -d $media_dst ]] || die 1 "medya volume klasörü yok: $media_dst"

# Veritabanı adı konteyner ortamından okunur (POSTGRES_DB); yalnız "hiç yok" durumu boş sayılır.
db_exists=$(docker exec -i "$pg" sh -c 'exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -tA -v db="$POSTGRES_DB"' \
  <<< "SELECT count(*) FROM pg_database WHERE datname = :'db';") || die 1 "pg_database okunamadı; hiçbir şey değiştirilmedi"
db_exists=$(tr -dc '0-9' <<< "$db_exists")
tables=0
if [[ $db_exists == 1 ]]; then
  tables=$(psql_db <<< "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema');" | tr -dc '0-9') ||
    die 1 "tablolar sayılamadı; hiçbir şey değiştirilmedi"
fi
media_now=$(find "$media_dst" -type f | wc -l)
log "hedefte şu an: ${tables:-0} tablo, $media_now medya dosyası"
if [[ ${tables:-0} != 0 || $media_now != 0 ]]; then
  ((OVERWRITE)) || die 5 "hedef boş değil. Canlı veriyi ezmek istediğinden eminsen --overwrite ekle. Hiçbir şey değiştirilmedi."
  log "UYARI: --overwrite verildi, mevcut Kombin veritabanı ve medyası silinecek"
fi

# --- 3) api/worker durdur ---------------------------------------------------------------------
for s in kombin-api kombin-worker; do
  c=$(cid_of "$s")
  if running "$c"; then
    log "durduruluyor: $s"
    docker stop -t 90 "$c" > /dev/null || die 1 "$s durdurulamadı"
  fi
done

# --- 4) Veritabanı ----------------------------------------------------------------------------
log "veritabanı yeniden oluşturuluyor"
docker exec -i "$pg" sh -c '
set -e
psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
  -c "DROP DATABASE IF EXISTS \"$POSTGRES_DB\" WITH (FORCE)" \
  -c "CREATE DATABASE \"$POSTGRES_DB\" OWNER \"$POSTGRES_USER\" TEMPLATE template0 ENCODING '"'UTF8'"' LOCALE '"'C.UTF-8'"'"
' || die 1 "veritabanı yeniden oluşturulamadı"
docker exec -i "$pg" sh -c 'exec pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges --exit-on-error --single-transaction' \
  < "$FROM/db.dump" || die 1 "pg_restore başarısız (veritabanı boş kaldı; yedek klasörü sağlam)"
log "veritabanı geri yüklendi"

# --- 5) Medya ---------------------------------------------------------------------------------
rsync -a --numeric-ids --delete "$FROM/media/" "$media_dst/" || die 1 "medya geri yüklenemedi"
(cd "$media_dst" && find . -type f -printf '%P\t%s\n' | sort) > "$TMP/media-dst.txt"
cmp -s "$FROM/media-list.txt" "$TMP/media-dst.txt" || die 1 "geri yüklenen medya listesi yedekle aynı değil"
log "medya geri yüklendi ($(grep -c . "$TMP/media-dst.txt" || true) dosya)"

# --- 6) Denetim -------------------------------------------------------------------------------
if [[ $(psql_db <<< "SELECT to_regclass('_prisma_migrations') IS NOT NULL;") == t ]]; then
  psql_db <<< "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name;" \
    > "$TMP/migrations.txt" || die 1 "_prisma_migrations okunamadı"
else
  : > "$TMP/migrations.txt" # boş veritabanının yedeği (migration hiç başlamamıştı)
fi
diff -u "$FROM/migrations.txt" "$TMP/migrations.txt" >&2 || die 1 "_prisma_migrations yedektekiyle aynı değil"
log "migration listesi yedekle aynı ($(grep -c . "$FROM/migrations.txt" || true) adet)"

# --- 7) Başlat --------------------------------------------------------------------------------
if ((!START)); then
  log "--no-start: yalnız $DB_SERVICE açık"
elif [[ -z $VER ]]; then
  log "çalışan sürüm bilinmiyor ($APP_DIR/release.env yok); api/worker başlatılmadı. Yayın: Actions -> Deploy (kombin)"
else
  log "çalışan sürümün ($VER) eksik migration'ları uygulanıyor"
  dc run --rm --no-deps kombin-migrate || die 1 "migration başarısız (veri geri yüklendi; kdc logs kombin-migrate)"
  dc up -d --no-deps kombin-api kombin-worker || die 1 "api/worker başlatılamadı (kdc ps)"
fi
log "geri dönme tamam: $(basename -- "$FROM") -> $PROJECT"
