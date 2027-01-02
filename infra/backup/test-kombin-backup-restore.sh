#!/usr/bin/env bash
# kombin-backup.sh + kombin-restore.sh UÇTAN UCA denemesi: gerçek postgres:16-alpine ve gerçek Docker
# volume'leriyle (yedek al -> veriyi boz -> geri yükle -> karşılaştır). Sahibi: devops.
#
# YALNIZ GELİŞTİRME BİLGİSAYARINDA (Docker Desktop) ve atılabilir bir docker:cli konteynerinde koşulur;
# SUNUCUDA KOŞULMAZ. Üretimdeki adları (proje kombin-prod, volume kombin_prod_*) kullandığı için bu adlarda
# konteyner/volume VARSA hiçbir şey yapmadan durur; sonunda yalnız kendi oluşturduklarını siler.
# Kombin deposunun kökünde (Git Bash veya PowerShell):
#   docker run --rm -v //var/run/docker.sock:/var/run/docker.sock \
#     -v //var/lib/docker/volumes:/var/lib/docker/volumes -v "${PWD}/infra://infra:ro" \
#     docker:cli sh -c "apk add -q bash rsync coreutils findutils diffutils util-linux > /dev/null && bash /infra/backup/test-kombin-backup-restore.sh"
# Beklenen son satır: "SONUC: 35 gecti, 0 kaldi".
set -uo pipefail
pass=0
fail=0
check() {
  if [[ $2 == "$3" ]]; then
    echo "GECTI  $1"
    pass=$((pass + 1))
  else
    echo "KALDI  $1 (beklenen $2, gelen $3)"
    fail=$((fail + 1))
  fi
}
[[ -f /.dockerenv && -S /var/run/docker.sock && -d /var/lib/docker/volumes ]] || {
  echo "Yalnız başlıktaki komutla (docker.sock + volumes bağlı docker:cli konteyneri) koşulur."
  exit 2
}
for v in kombin_prod_postgres_data kombin_prod_media; do
  if docker volume inspect "$v" > /dev/null 2>&1; then
    echo "DUR: '$v' volume'ü zaten var (gerçek veri olabilir); deneme yapılmadı."
    exit 2
  fi
done
if [[ -n $(docker ps -aq --filter label=com.docker.compose.project=kombin-prod) ]]; then
  echo "DUR: kombin-prod projesine ait konteyner var; deneme yapılmadı."
  exit 2
fi

APP=/opt/kombin
mkdir -p "$APP"
cp /infra/docker-compose.prod.yml "$APP/"
printf 'KOMBIN_POSTGRES_PASSWORD=deneme%s\n' "$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')" > "$APP/.env"
chmod 600 "$APP/.env"
dc() { KOMBIN_VERSION=deneme00000a docker compose --project-directory "$APP" -f "$APP/docker-compose.prod.yml" --env-file "$APP/.env" "$@"; }
# Sahte api/worker: aynı proje ve servis adları, gerçek compose etiketleri (`up` -> oneoff=False,
# `run` -> oneoff=True); içinde uygulama yok. `init`: sleep SIGTERM'de hemen çıksın.
SAHTE=/tmp/sahte-uygulama.yml
cat > "$SAHTE" << 'EOF'
name: kombin-prod
x-s: &s
  image: alpine:3
  command: ['sleep', '900']
  init: true
  network_mode: none
services:
  kombin-api: *s
  kombin-worker: *s
EOF
calisiyor() { docker inspect -f '{{.State.Running}}' "$1" 2> /dev/null || echo yok; }
# Süzgeçsiz ilk kayıt (docker ps en yeni önce): süzgeç olmasa betiğin seçeceği konteyner.
suzgecsiz() {
  docker ps -aq --no-trunc --filter label=com.docker.compose.project=kombin-prod \
    --filter "label=com.docker.compose.service=$1" | awk 'NR == 1'
}
temizle() {
  # Baştaki denetim bu projede hiç konteyner olmadığını gösterdi: hepsi bu denemenindir.
  docker ps -aq --filter label=com.docker.compose.project=kombin-prod | xargs -r docker rm -f > /dev/null 2>&1 || true
  dc down -v --remove-orphans > /dev/null 2>&1 || true
  docker volume rm kombin_prod_postgres_data kombin_prod_media > /dev/null 2>&1 || true
}
trap temizle EXIT

dc up -d --wait --wait-timeout 120 kombin-postgres > /dev/null 2>&1
check "kombin-postgres (user 70:70, bos volume) acilir" 0 $?
pg=$(docker ps -q --filter label=com.docker.compose.project=kombin-prod --filter label=com.docker.compose.service=kombin-postgres)
sql() { docker exec -i "$pg" sh -c 'exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA'; }
sql << 'EOF'
CREATE TABLE _prisma_migrations (id text PRIMARY KEY, migration_name text NOT NULL, finished_at timestamptz, rolled_back_at timestamptz);
INSERT INTO _prisma_migrations VALUES ('1', '20261201000000_init', now(), NULL), ('2', '20261210000000_ikinci', now(), NULL);
CREATE TABLE deneme (id int PRIMARY KEY, ad text COLLATE "tr-TR-x-icu");
INSERT INTO deneme SELECT g, 'satır ' || g FROM generate_series(1, 500) g;
EOF
check "ICU harmanlamasi (tr-TR-x-icu) var" 500 "$(sql <<< 'SELECT count(*) FROM deneme;')"

docker volume create kombin_prod_media > /dev/null
docker run --rm -v kombin_prod_media:/m alpine:3 sh -c '
  mkdir -p /m/items /m/cutouts /m/shares /m/uploads /m/tmp
  for i in 1 2 3; do head -c 2048 /dev/urandom > /m/items/p$i.webp; done
  head -c 1024 /dev/urandom > /m/cutouts/c1.webp
  echo exif > /m/uploads/ham.jpg; echo gecici > /m/tmp/t
  chown -R 1000:1000 /m' > /dev/null
MEDIA=$(docker volume inspect -f '{{.Mountpoint}}' kombin_prod_media)

export KOMBIN_BACKUP_DIR=/tmp/yedek KOMBIN_BACKUP_STATUS=/tmp/yedek-durum/durum
son_yedek() { # en yeni tamamlanmış yedek klasörünün adı
  local d n=''
  for d in "$KOMBIN_BACKUP_DIR"/20*; do [[ -d $d && ${d##*/} =~ ^20[0-9]{6}T[0-9]{6}Z$ ]] && n=${d##*/}; done
  printf '%s\n' "$n"
}
bash /infra/backup/kombin-backup.sh > /tmp/b1.log 2>&1
check "1. yedek cikis 0" 0 $?
y1=$(son_yedek)
check "yedekte uploads/ ve tmp/ yok" "0 0" "$( [[ -e $KOMBIN_BACKUP_DIR/$y1/media/uploads ]] && echo 1 || echo 0) $( [[ -e $KOMBIN_BACKUP_DIR/$y1/media/tmp ]] && echo 1 || echo 0)"
check "yedekte 4 medya dosyasi" 4 "$(grep -c . "$KOMBIN_BACKUP_DIR/$y1/media-list.txt")"
check "migrations.txt 2 satir" 2 "$(grep -c . "$KOMBIN_BACKUP_DIR/$y1/migrations.txt")"
(cd "$KOMBIN_BACKUP_DIR/$y1" && sha256sum -c --quiet SHA256SUMS)
check "SHA256SUMS tutar" 0 $?
check "yedek klasoru 700" 700 "$(stat -c %a "$KOMBIN_BACKUP_DIR")"
check "durum: basarili + son_basarili" "sonuc=basarili|son_basarili=$y1" \
  "$(grep -E '^(sonuc|son_basarili)=' "$KOMBIN_BACKUP_STATUS" | paste -sd '|')"
check "durum dosyasi 644" 644 "$(stat -c %a "$KOMBIN_BACKUP_STATUS")"

# Başarısız yedek (kilit başka işte): durum "basarisiz", son_basarili korunur.
flock "$KOMBIN_BACKUP_DIR/.lock" sleep 4 &
sleep 1
KOMBIN_BACKUP_LOCK_WAIT=0 bash /infra/backup/kombin-backup.sh > /dev/null 2>&1
check "kilit alinamazsa kod 3" 3 $?
wait
check "durum: basarisiz, cikis 3, son_basarili korunur" "sonuc=basarisiz|cikis=3|son_basarili=$y1" \
  "$(grep -E '^(sonuc|cikis|son_basarili)=' "$KOMBIN_BACKUP_STATUS" | paste -sd '|')"
bash /infra/backup/kombin-backup.sh --mark-failed > /dev/null 2>&1
check "--mark-failed (OnFailure birimi) basarisiz yazar" "0 sonuc=basarisiz|cikis=systemd" \
  "$? $(grep -E '^(sonuc|cikis)=' "$KOMBIN_BACKUP_STATUS" | paste -sd '|')"

# 2. yedek, daha yeni bir tek seferlik kombin-postgres konteyneri (kdc run) açıkken alınır.
tek_pg=$(dc run -d --no-deps kombin-postgres sleep 900 2> /dev/null | tail -n 1)
check "deneme kosulu: suzgecsiz ilk kombin-postgres tek seferlik olan" "$(docker inspect -f '{{.Id}}' "$tek_pg")" "$(suzgecsiz kombin-postgres)"
sleep 1
bash /infra/backup/kombin-backup.sh > /tmp/b2.log 2>&1
check "2. yedek cikis 0 (tek seferlik kombin-postgres acikken)" 0 $?
docker rm -f "$tek_pg" > /dev/null
y2=$(son_yedek)
check "degismeyen dosya sabit baglanti (ayni inode)" \
  "$(stat -c %i "$KOMBIN_BACKUP_DIR/$y1/media/items/p1.webp")" "$(stat -c %i "$KOMBIN_BACKUP_DIR/$y2/media/items/p1.webp")"

# Veriyi boz: satır sil, medya sil/ekle.
sql <<< 'DELETE FROM deneme WHERE id > 10; DELETE FROM _prisma_migrations WHERE id = '"'2'"';' > /dev/null
rm -f "$MEDIA/items/p2.webp"
echo yeni > "$MEDIA/items/yeni.webp"

bash /infra/backup/kombin-restore.sh --from "$KOMBIN_BACKUP_DIR/$y1" --confirm yanlis > /dev/null 2>&1
check "geri donme: yanlis --confirm kod 2" 2 $?
bash /infra/backup/kombin-restore.sh --from "$KOMBIN_BACKUP_DIR/$y1" --confirm kombin-prod > /dev/null 2>&1
check "geri donme: dolu hedef --overwrite yoksa kod 5" 5 $?
check "kod 5'te veri degismedi" 10 "$(sql <<< 'SELECT count(*) FROM deneme;')"

echo bozuk >> "$KOMBIN_BACKUP_DIR/$y2/migrations.txt"
bash /infra/backup/kombin-restore.sh --from "$KOMBIN_BACKUP_DIR/$y2" --confirm kombin-prod --overwrite > /dev/null 2>&1
check "geri donme: bozuk yedek (saglama) kod 1" 1 $?
check "bozuk yedekte veri degismedi" 10 "$(sql <<< 'SELECT count(*) FROM deneme;')"

# Çalışan api/worker + onlardan SONRA açılmış tek seferlik konteynerler: geri yükleme gerçek olanları
# durdurmalı, tek seferliklere dokunmamalı (kombin-restore.sh cid_of, oneoff=False).
docker compose -f "$SAHTE" up -d > /dev/null 2>&1
declare -A gercek tek
for s in kombin-api kombin-worker; do
  gercek[$s]=$(suzgecsiz "$s")
  tek[$s]=$(docker inspect -f '{{.Id}}' "$(docker compose -f "$SAHTE" run -d --no-deps "$s" 2> /dev/null | tail -n 1)")
  check "deneme kosulu: $s gercek + tek seferlik calisiyor, suzgecsiz ilk tek seferlik" "true true ${tek[$s]}" \
    "$(calisiyor "${gercek[$s]}") $(calisiyor "${tek[$s]}") $(suzgecsiz "$s")"
done

bash /infra/backup/kombin-restore.sh --from "$KOMBIN_BACKUP_DIR/$y1" --confirm kombin-prod --overwrite --no-start > /tmp/r.log 2>&1
rc=$?
check "geri donme --overwrite cikis 0" 0 "$rc"
[[ $rc == 0 ]] || tail -n 10 /tmp/r.log
for s in kombin-api kombin-worker; do
  check "geri donme gercek $s konteynerini durdurur" false "$(calisiyor "${gercek[$s]}")"
  check "geri donme tek seferlik $s konteynerine dokunmaz" true "$(calisiyor "${tek[$s]}")"
done
docker rm -f "${gercek[@]}" "${tek[@]}" > /dev/null 2>&1
check "satirlar geri geldi" 500 "$(sql <<< 'SELECT count(*) FROM deneme;')"
check "migration listesi geri geldi" 2 "$(sql <<< 'SELECT count(*) FROM _prisma_migrations;')"
check "medya yedekteki gibi (p2 geri, yeni silindi, uploads/tmp silindi)" \
  "$(cat "$KOMBIN_BACKUP_DIR/$y1/media-list.txt")" "$(cd "$MEDIA" && find . -type f -printf '%P\t%s\n' | sort)"
check "medya sahibi uid 1000" 1000 "$(stat -c %u "$MEDIA/items/p2.webp")"

mkdir -p "$KOMBIN_BACKUP_DIR/20200101T000000Z" "$KOMBIN_BACKUP_DIR/.incomplete-20200101T000000Z"
bash /infra/backup/kombin-backup.sh --prune-only > /dev/null 2>&1
check "saklama: 7 gunden eski ve yarim yedek silinir" "0 0" \
  "$( [[ -e $KOMBIN_BACKUP_DIR/20200101T000000Z ]] && echo 1 || echo 0) $( [[ -e $KOMBIN_BACKUP_DIR/.incomplete-20200101T000000Z ]] && echo 1 || echo 0)"

# Yedekler günlerce başarısızsa: süresi dolmuş olsa da SON GEÇERLİ yedek silinmez, eskileri silinir.
Y2=/tmp/yedek-eski
for n in 20200102T000000Z 20200103T000000Z; do
  mkdir -p "$Y2/$n/media" && : > "$Y2/$n/SHA256SUMS"
done
KOMBIN_BACKUP_DIR=$Y2 bash /infra/backup/kombin-backup.sh --prune-only > /dev/null 2>&1
check "saklama: son gecerli yedek korunur, daha eskisi silinir" "0 1" \
  "$( [[ -e $Y2/20200102T000000Z ]] && echo 1 || echo 0) $( [[ -e $Y2/20200103T000000Z ]] && echo 1 || echo 0)"

# İlk yayın migration'da durmuş (api/worker hiç başlamamış): medya volume'ü yok, yedek yine alınır.
docker volume rm kombin_prod_media > /dev/null
sleep 1
bash /infra/backup/kombin-backup.sh > /tmp/b3.log 2>&1
rc=$?
y3=$(son_yedek)
check "medya volume'u yokken yedek cikis 0, medya bos, kok uid 1000" "0 0 1000" \
  "$rc $(grep -c . "$KOMBIN_BACKUP_DIR/$y3/media-list.txt") $(stat -c %u "$KOMBIN_BACKUP_DIR/$y3/media")"

echo "SONUC: $pass gecti, $fail kaldi"
((fail == 0))
