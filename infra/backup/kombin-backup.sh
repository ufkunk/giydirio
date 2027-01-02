#!/usr/bin/env bash
# Giydirio (kombin) günlük yedek: veritabanı (pg_dump -Fc) + medya (sabit bağlantılı anlık görüntü).
# Sahibi: devops (Megumi Fushiguro). Kaynak: docs/kombin/architecture.md 3.4; kurulum ve geri dönme:
# docs/kombin/deploy.md "Yedek" ve "Yedekten geri dönme". Tomodachi'nin yedeğinden AYRIDIR (ayrı betik,
# ayrı klasör, ayrı kilit, ayrı saat).
#
# Kurulum (kullanıcı onaylı sunucu adımı): /usr/local/sbin/kombin-backup (root, 755); systemd
# kombin-backup.timer (her gün 04:15) ve kombin-backup-prune.timer (saatlik temizlik).
#
# Kullanım (root):
#   kombin-backup                 # yedek al + saklama süresi dolanları sil
#   kombin-backup --prune-only    # yalnız saklama süresi dolanları sil (saatlik)
#
# Ne yedeklenir (BACKUP_DIR/<20YYMMDDTHHMMSSZ>/):
#   db.dump         pg_dump -Fc (kombin-postgres konteyneri içinde, yerel soket; şifre gerekmez)
#   migrations.txt  uygulanmış Prisma migration'ları (geri dönüşte karşılaştırma)
#   media/          medya volume'ünün kopyası, `rsync --link-dest=<önceki yedek>/media`: değişmeyen dosya
#                   bütün yedeklerde TEK kopya yer kaplar (Kombin medyası bir kez yazılır, hiç değişmez).
#                   uploads/ ve tmp/ (işlenmemiş, EXIF içerebilen dosyalar) ASLA girmez.
#   media-list.txt  medya dosyaları ve boyutları (geri yüklemede denetim)
#   manifest.txt, SHA256SUMS
# Yedek önce .incomplete-<zaman> klasörüne yazılır, başarılıysa tek `mv` ile adını alır.
#
# Saklama: her yedek en çok KEEP_DAYS gün (varsayılan 7; 2 saat pay) yaşar, saatlik temizlik de bunu
# uygular. Silinen bir dosyanın son bağlantısı 7 gün içinde düşer (mimari 3.4, karar 54: "Silinen veriler
# yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir"). Sunucu dışı kopya YOK (karar M5; disk %70 uyarısında yeniden sorulur).
# İSTİSNA: en yeni GEÇERLİ yedek süresi dolsa da silinmez (yedekler arka arkaya başarısız olursa elde
# geri dönülebilir bir yedek kalsın). Bu durumda durum dosyası günlerdir "basarisiz" der ve uyarı verilir.
# Durum dosyası: /var/lib/kombin-backup/durum (sonuc, zaman, cikis, son_basarili; gizli bilgi yok).
#
# Ayarlar (ortam; systemd Environment=): KOMBIN_BACKUP_DIR (varsayılan /var/backups/kombin),
# KOMBIN_BACKUP_KEEP_DAYS (7), KOMBIN_BACKUP_LOCK_WAIT (3600 sn; --prune-only beklemez),
# KOMBIN_BACKUP_STATUS (durum dosyası).
# Bu betikte HİÇBİR şifre yoktur.
#
# Çıkış kodları: 0 başarılı, 1 yedek başarısız, 2 kullanım hatası, 3 kilit alınamadı
# (başka yedek/temizlik/geri yükleme/yayın geçişi sürüyor).

set -Eeuo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export LC_ALL=C.UTF-8

readonly PROJECT=kombin-prod
readonly DB_SERVICE=kombin-postgres
readonly MEDIA_VOLUME=kombin_prod_media
readonly NAME_RE='^20[0-9]{6}T[0-9]{6}Z$'
BACKUP_DIR=${KOMBIN_BACKUP_DIR:-/var/backups/kombin}
KEEP_DAYS=${KOMBIN_BACKUP_KEEP_DAYS:-7}
LOCK_WAIT=${KOMBIN_BACKUP_LOCK_WAIT:-3600}
STATUS_FILE=${KOMBIN_BACKUP_STATUS:-/var/lib/kombin-backup/durum}

log() { printf '%s [kombin-yedek] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() {
  local code=$1
  shift
  log "HATA: $*"
  exit "$code"
}

PRUNE_ONLY=0
MARK_FAILED=0
case ${1:-} in
  '') ;;
  --prune-only) PRUNE_ONLY=1 ;;
  # Yalnız durum dosyasına "basarisiz" yazar (kombin-backup-failed.service; kilit almaz, yedeğe dokunmaz).
  --mark-failed) MARK_FAILED=1 ;;
  -h | --help)
    sed -n '2,/^$/p' "$0"
    exit 0
    ;;
  *) die 2 "bilinmeyen argüman (yalnız --prune-only, --mark-failed)" ;;
esac
[[ $KEEP_DAYS =~ ^[1-9][0-9]*$ ]] || die 2 "KOMBIN_BACKUP_KEEP_DAYS pozitif tam sayı olmalı"
[[ $LOCK_WAIT =~ ^[0-9]+$ ]] || die 2 "KOMBIN_BACKUP_LOCK_WAIT saniye olmalı"
[[ $BACKUP_DIR == /* ]] || die 2 "KOMBIN_BACKUP_DIR mutlak yol olmalı"
for c in docker flock rsync sha256sum; do
  command -v "$c" > /dev/null 2>&1 || die 1 "'$c' yok"
done

install -d -m 700 "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# Durum dosyası (gizli bilgi YOK; root 644): panel/yönetici SSH ile okuyabilir. Yedek alma koşusunun
# sonucu her çıkışta yazılır; betik öldürülür/zaman aşımına uğrarsa systemd OnFailure= birimi
# (kombin-backup-failed.service) aynı dosyaya "basarisiz" yazar.
#   sonuc=basarili|basarisiz  zaman=<UTC>  cikis=<kod>  son_basarili=<yedek adı>

# En yeni GEÇERLİ yedek (SHA256SUMS ve media/ var). Saklama süresi dolsa da silinmez: yedekler günlerce
# başarısız olursa (durum dosyası "basarisiz" der) elde en az bir geri dönülebilir yedek kalır.
newest_valid() {
  local d last=''
  for d in "$BACKUP_DIR"/*/; do
    d=${d%/}
    [[ $(basename -- "$d") =~ $NAME_RE && -f $d/SHA256SUMS && -d $d/media ]] && last=$(basename -- "$d")
  done
  printf '%s\n' "$last"
}

write_status() {
  local dir tmp last
  dir=$(dirname -- "$STATUS_FILE")
  install -d -m 755 "$dir" 2> /dev/null || return 0
  last=$(newest_valid 2> /dev/null || true)
  tmp=$(mktemp "$dir/.durum.XXXXXX") || return 0
  printf 'sonuc=%s\nzaman=%s\ncikis=%s\nson_basarili=%s\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$2" "$last" > "$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$STATUS_FILE"
}

if ((MARK_FAILED)); then
  write_status basarisiz systemd
  log "durum dosyasına 'basarisiz' yazıldı: $STATUS_FILE"
  exit 0
fi

WORK=''
cleanup() {
  local rc=$?
  if [[ -n $WORK && -d $WORK ]]; then rm -rf -- "$WORK"; fi
  if ((!PRUNE_ONLY)); then
    if ((rc == 0)); then write_status basarili 0; else write_status basarisiz "$rc"; fi
  fi
  exit "$rc"
}
trap cleanup EXIT

# Kilit: kombin-restore ve kombin-deploy (geçiş sırasında) aynı kilidi alır. Tomodachi'ninkinden ayrıdır.
exec 9>> "$BACKUP_DIR/.lock"
if ((PRUNE_ONLY)); then
  flock -n 9 || die 3 "başka bir Kombin yedeği/geri yüklemesi/yayın geçişi sürüyor"
else
  flock -w "$LOCK_WAIT" 9 || die 3 "kilit $LOCK_WAIT sn içinde alınamadı ($BACKUP_DIR/.lock)"
fi

name_to_epoch() {
  local n=$1
  date -u -d "${n:0:4}-${n:4:2}-${n:6:2} ${n:9:2}:${n:11:2}:${n:13:2}" +%s
}

prune() {
  local now max_age d name keep
  now=$(date -u +%s)
  max_age=$((KEEP_DAYS * 86400 - 7200))
  keep=$(newest_valid)
  for d in "$BACKUP_DIR"/*/ "$BACKUP_DIR"/.incomplete-*/; do
    [[ -d $d ]] || continue
    d=${d%/}
    name=$(basename -- "$d")
    if [[ $name == .incomplete-* ]]; then
      log "yarım kalmış yedek siliniyor: $name"
      rm -rf -- "$d"
      continue
    fi
    [[ $name =~ $NAME_RE ]] || continue
    if ((now - $(name_to_epoch "$name") > max_age)); then
      if [[ $name == "$keep" ]]; then
        log "UYARI: saklama süresi dolan $name SON GEÇERLİ yedek; silinmedi (yeni yedek alınamıyor: $STATUS_FILE)"
        continue
      fi
      log "saklama süresi doldu, siliniyor: $name"
      rm -rf -- "$d"
    fi
  done
}

if ((PRUNE_ONLY)); then
  prune
  exit 0
fi
prune

# --- Ön kontrol ------------------------------------------------------------------------------
# oneoff=False: tek seferlik `kdc run kombin-postgres ...` konteyneri sunucu sanılmasın (soketi yok, pg_dump düşer).
cid=$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT" \
  --filter "label=com.docker.compose.service=$DB_SERVICE" \
  --filter "label=com.docker.compose.oneoff=False" | awk 'NR == 1')
[[ -n $cid ]] || die 1 "$DB_SERVICE çalışmıyor (kdc ps)"
# Medya volume'ü yoksa (ilk yayın api/worker başlamadan, ör. migration'da durduysa) medya boş sayılır:
# yoksa bir sonraki yayının zorunlu ön yedeği her seferinde kod 7 ile dururdu.
media_src=''
if media_src=$(docker volume inspect -f '{{.Mountpoint}}' "$MEDIA_VOLUME" 2> /dev/null); then
  [[ -d $media_src ]] || die 1 "medya volume klasörü yok: $media_src"
else
  media_src=''
  log "UYARI: medya volume'ü yok ($MEDIA_VOLUME; api/worker hiç başlamamış): medya boş yedeklenir"
fi

# En yeni geçerli yedek (sabit bağlantı kaynağı).
prev=''
for d in "$BACKUP_DIR"/*/; do
  d=${d%/}
  [[ $(basename -- "$d") =~ $NAME_RE && -f $d/SHA256SUMS && -d $d/media ]] && prev=$d
done

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
FINAL="$BACKUP_DIR/$STAMP"
[[ -e $FINAL ]] && die 1 "aynı adda yedek var: $FINAL (bir saniye sonra yeniden dene)"
WORK="$BACKUP_DIR/.incomplete-$STAMP"
mkdir -m 700 "$WORK"
log "yedek başlıyor: $STAMP${prev:+ (sabit bağlantı kaynağı $(basename -- "$prev"))}"

# --- 1) Veritabanı ---------------------------------------------------------------------------
psql_q() {
  docker exec -i "$cid" sh -c 'exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA -F " "' <<< "$1"
}
docker exec "$cid" sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -Z 6' > "$WORK/db.dump" ||
  die 1 "pg_dump başarısız"
[[ -s $WORK/db.dump ]] || die 1 "pg_dump boş çıktı verdi"
docker exec -i "$cid" pg_restore -l < "$WORK/db.dump" > /dev/null || die 1 "db.dump doğrulanamadı (pg_restore -l)"
if [[ $(psql_q "SELECT to_regclass('_prisma_migrations') IS NOT NULL;") == t ]]; then
  psql_q "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name;" \
    > "$WORK/migrations.txt" || die 1 "_prisma_migrations okunamadı"
else
  # İlk migration hiç başlamamış (boş veritabanı): liste boş.
  : > "$WORK/migrations.txt"
fi
log "veritabanı yedeği tamam ($(wc -c < "$WORK/db.dump") bayt)"

# --- 2) Medya --------------------------------------------------------------------------------
rsync_args=(-a --numeric-ids --exclude=/uploads/ --exclude=/tmp/)
[[ -n $prev ]] && rsync_args+=("--link-dest=$prev/media")
rc=0
if [[ -n $media_src ]]; then
  rsync "${rsync_args[@]}" "$media_src/" "$WORK/media/" || rc=$?
else
  # Boş medya; kök sahipliği imajdaki /data/media ile aynı (node = 1000), geri yüklemede volume'e geçer.
  install -d -o 1000 -g 1000 -m 755 "$WORK/media"
fi
# 24 = kopyalanırken silinen dosya (o an silinen parça); yedek yine geçerlidir.
if ((rc == 24)); then
  log "UYARI: bazı medya dosyaları kopyalanırken silindi (rsync 24)"
elif ((rc != 0)); then
  die 1 "medya kopyası başarısız (rsync $rc)"
fi
[[ ! -e $WORK/media/uploads && ! -e $WORK/media/tmp ]] || die 1 "medya yedeği yedek dışı klasör içeriyor (uploads/tmp)"
(cd "$WORK/media" && find . -type f -printf '%P\t%s\n' | sort) > "$WORK/media-list.txt"
media_files=$(grep -c . "$WORK/media-list.txt" || true)
media_bytes=$(awk -F '\t' '{ s += $2 } END { print s + 0 }' "$WORK/media-list.txt")
# Bu yedeğin diske eklediği yer: du sabit bağlantıyı bir kez sayar (önceki yedek önce verilince).
new_kb=$(du -sk ${prev:+"$prev"} "$WORK" 2> /dev/null | awk 'END { print $1 }')
log "medya yedeği tamam ($media_files dosya, $media_bytes bayt; bu yedeğin ek disk payı ~${new_kb:-?} KB)"

# --- 3) Bilgi + sağlama ----------------------------------------------------------------------
{
  echo "created_at=$STAMP"
  echo "project=$PROJECT"
  echo "postgres_version=$(psql_q 'SHOW server_version;' | tr -d '[:space:]')"
  echo "db_dump_bytes=$(wc -c < "$WORK/db.dump" | tr -d ' ')"
  echo "media_files=$media_files"
  echo "media_bytes=$media_bytes"
  echo "new_disk_kb=${new_kb:-}"
  echo "link_dest=${prev:+$(basename -- "$prev")}"
  echo "migrations=$(grep -c . "$WORK/migrations.txt" || true)"
  echo "last_migration=$(tail -n 1 "$WORK/migrations.txt")"
} > "$WORK/manifest.txt"
(cd "$WORK" && sha256sum db.dump migrations.txt media-list.txt manifest.txt > SHA256SUMS) ||
  die 1 "sağlama dosyası yazılamadı"
(cd "$WORK" && sha256sum -c --quiet SHA256SUMS) || die 1 "sağlama denetimi başarısız"
sync

mv -T -- "$WORK" "$FINAL" || die 1 "yedek klasörü yerine taşınamadı"
WORK=''
log "yedek hazır: $FINAL"
prune
log "bitti"
