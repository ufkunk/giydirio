#!/usr/bin/env bash
# Giydirio (teknik ad kombin) yayın betiği (SUNUCU tarafı). Sahibi: devops (Megumi Fushiguro).
# Kaynak: docs/kombin/architecture.md 3.1, 3.7; kurulum ve kullanım: docs/kombin/deploy.md.
#
# Kurulum (kullanıcı onaylı sunucu adımı, Actions DEĞİL): /usr/local/sbin/kombin-deploy, root, 755.
# Depodaki kopya değişince sunucudaki kendiliğinden DEĞİŞMEZ; güncelleme de kullanıcı onaylı bakım adımıdır.
# Tomodachi'nin yayın betiğinden (tomodachi-deploy) AYRIDIR: ayrı kilit, ayrı klasörler, ayrı SSH anahtarı.
#
# GitHub Actions (kombin deposu, depo düzeyi secret'lar, yalnız main) `kombin-deploy` kullanıcısıyla bağlanır.
# authorized_keys'teki zorunlu komut yalnız şunu çalıştırır:
#   /usr/bin/sudo -n /usr/local/sbin/kombin-deploy --ssh "$SSH_ORIGINAL_COMMAND"
# İzin verilen SSH komutları (başka her şey reddedilir; gelen komut yazdırılmaz):
#   deploy <12 haneli kısa commit>   imaj arşivi stdin'den (docker save kombin-api:<s> kombin-migrate:<s> | gzip)
#   rollback                         bir önceki başarılı sürüme dön
#   status                           çalışan sürüm ve konteyner durumu
#
# Yayın YALNIZ imaj ve sürüm etiketi alır (mimari 3.7 madde 1-2). Compose dosyası, .env, Caddy bloğu ve bu
# betik sunucuda sabittir; paketle gelmez. İzin verilen imajlar: kombin-api:<sürüm>, kombin-migrate:<sürüm>.
#
# deploy adımları:
#   1. Kilit (/run/lock/kombin-deploy.lock). Tomodachi'nin kilidinden ayrıdır.
#   2. Önkoşullar: araçlar, sabit dosyalar (root sahipli, başkası yazamaz; .env 600), .env'de KOMBIN_VERSION
#      yok, disk. kombin_ingress ağı: yoksa oluşturulur, varsa ayarı .env ile aynı olmalı (mimari 3.1).
#      Tomodachi Caddy'sinin bu ağdaki IP'si KOMBIN_CADDY_IP olmalı (yanlış TRUST_PROXY = IP sınırları
#      kandırılabilir); Caddy ağa bağlı değilse veya IP farklıysa dur (kod 4).
#   3. Arşivi al (en çok 2 GB), gzip denetimi; içindeki manifest.json / index.json / repositories'teki
#      bütün imaj adları kombin-api:<sürüm> ve kombin-migrate:<sürüm> olmalı (yüklemeden ÖNCE).
#   4. `docker load`. Önce ve sonra bütün etiketlerin listesi alınır: izin verilenler dışında ARŞİVİN
#      imajlarına bağlanmış yeni/değişen etiket varsa eski hâline döndürülür, yüklenenler silinir, dur
#      (kod 5). Arşivle ilgisiz eşzamanlı değişikliklere (Tomodachi derlemesi) dokunulmaz. `Loaded image:`
#      satırları da yalnız izin verilen iki ad olmalı.
#   5. Tehlikeli anahtar denetimi: yeni sürümle `docker compose config` çıktısında privileged, docker.sock,
#      host ağı/pid/ipc/uts/userns/cgroup, cap_add, devices, unconfined, bind bağlama ... varsa dur (kod 4).
#   6. Veritabanı volume'ü varsa yayın öncesi yedek (/usr/local/sbin/kombin-backup; alınamazsa kod 7).
#   7. Yedek kilidi (/var/backups/kombin/.lock): geçiş boyunca günlük yedek/temizlik/geri yükleme çalışmaz.
#   8. Migration yeni migrate imajıyla ayrı (`run --rm --no-deps kombin-migrate`); başarısızsa kod 8,
#      api/worker'a dokunulmaz.
#   9. release.env'e yeni sürüm, `up -d`; konteyneri yeni imajda olmayan api/worker zorla yeniden oluşturulur.
#  10. Sağlık: api "healthy" + yeni imaj, worker "healthy" + 20 sn yeniden başlamadı, Kombin bloğu açıksa
#      Caddy üzerinden https://<KOMBIN_DOMAIN>/api/health. HTTPS yanıt vermezken Tomodachi yayını sürüyorsa
#      veya Caddy çalışmıyor/yeni başladıysa 300 sn daha beklenir; hâlâ öyleyse uyarıyla sürüm TUTULUR
#      (iç sağlık geçti; sorun Tomodachi tarafında).
#  11. Başarısızsa önceki sürüme döner (migrate atlanır). Veritabanı geri ALINMAZ (yedekten geri dönme ayrı:
#      kombin-restore).
#  12. Son 3 sürümün imaj etiketleri tutulur, daha eskiler silinir. Yalnız `kombin-` önekli etiketler;
#      `docker image prune`/`system prune` ÇALIŞTIRILMAZ (Tomodachi'ye dokunulmaz).
#
# Çıkış kodları:
#   0 tamam | 2 geçersiz komut | 3 kilit alınamadı | 4 önkoşul/ayar/ağ/tehlikeli anahtar | 5 arşiv geçersiz
#   7 yayın öncesi yedek alınamadı | 8 migration başarısız (api/worker'a dokunulmadı)
#   10 yeni sürüm sağlıksız, önceki sürüme dönüldü | 11 yeni sürüm sağlıksız VE geri dönüş başarısız (acil)
#   12 ilk yayın sağlıksız (dönülecek sürüm yok) | 13 geri dönüş başarısız veya dönülecek sürüm yok
#
# Gizlilik: .env yazdırılmaz; yalnız gizli olmayan satırlar okunur (KOMBIN_DOMAIN, ağ adresleri) ve
# KOMBIN_VERSION'ın varlığı. api/worker logları kişisel veri içerebileceği için Actions çıktısına basılmaz.

set -Eeuo pipefail
umask 022
trap '' HUP PIPE
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export LC_ALL=C.UTF-8
unset KOMBIN_VERSION COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES

# Testler (test-kombin-deploy.sh) bu yolları ortamdan değiştirebilir; kurulu betik root ile ve boş
# ortamla (sudo) çalıştığı için üretimde her zaman aşağıdaki varsayılanlar geçerlidir.
APP_DIR=${KOMBIN_TEST_APP_DIR:-/opt/kombin}
STATE_DIR=${KOMBIN_TEST_STATE_DIR:-/var/lib/kombin-deploy}
LOG_DIR=${KOMBIN_TEST_LOG_DIR:-/var/log/kombin-deploy}
LOCK_FILE=${KOMBIN_TEST_LOCK_FILE:-/run/lock/kombin-deploy.lock}
BACKUP_DIR=${KOMBIN_TEST_BACKUP_DIR:-/var/backups/kombin}
readonly APP_DIR STATE_DIR LOG_DIR LOCK_FILE BACKUP_DIR
readonly COMPOSE_FILE=docker-compose.prod.yml
readonly ENV_FILE=$APP_DIR/.env
readonly RELEASE_ENV=$APP_DIR/release.env
readonly BACKUP_CMD=/usr/local/sbin/kombin-backup
readonly PROJECT=kombin-prod
readonly PG_VOLUME=kombin_prod_postgres_data
# Tomodachi Caddy'sinin Kombin bloğu (açıksa HTTPS denetimi yapılır). Tomodachi .env'i OKUNMAZ.
# Sabit yol: Tomodachi .env'indeki TOMODACHI_CADDY_SITES_DIR varsayılanı. O değer değiştirilirse burası da
# (yalnız HTTPS denetiminin açık/kapalı kararını etkiler; yanlışsa denetim atlanır, yayın durmaz).
readonly CADDY_SITE_FILE=${KOMBIN_TEST_CADDY_SITE_FILE:-/etc/tomodachi/caddy-sites/kombin.caddy}
# Tomodachi yayın kilidi: tutuluyorsa Tomodachi o an yayın yapıyor (Caddy yeniden oluşturulabilir).
readonly TOMODACHI_LOCK_FILE=${KOMBIN_TEST_TOMODACHI_LOCK:-/run/lock/tomodachi-deploy.lock}
readonly HTTPS_EXTRA_WAIT=300
readonly CADDY_CONTAINER_RE='^tomodachi-prod-caddy-[0-9]+$'
readonly KOMBIN_NET=kombin_ingress
# Varsayılanlar Tomodachi'nin docker-compose.prod.yml ve remote-deploy.sh'ı ile AYNI olmalı.
readonly KOMBIN_NET_DEFAULT_SUBNET=172.30.20.0/24
readonly KOMBIN_NET_DEFAULT_IP_RANGE=172.30.20.128/25
readonly KOMBIN_NET_DEFAULT_CADDY_IP=172.30.20.10
readonly DOMAIN_RE='^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$'
readonly VERSION_RE='^[0-9a-f]{12}$'
readonly IMAGES=(kombin-api kombin-migrate)
readonly KEEP_RELEASES=3
readonly MAX_ARCHIVE_BYTES=$((2 * 1024 * 1024 * 1024))
readonly MIN_FREE_KB=$((4 * 1024 * 1024))
readonly API_HEALTH_TIMEOUT=240
readonly WORKER_HEALTH_TIMEOUT=180
readonly HTTPS_TIMEOUT=60
readonly WORKER_STABLE_SECONDS=20
readonly DEPLOY_LOCK_WAIT=900
readonly BACKUP_LOCK_WAIT=3600

VERB=''
VER=''
VIA_SSH=0
TEE_PID=''
CURRENT=''
PREVIOUS=''
ARCHIVE_IDS=''
TMP_PATHS=()

log() { printf '%s [kombin-yayin] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
warn() {
  log "UYARI: $*"
  if ((VIA_SSH)); then printf '::warning::%s\n' "$*"; fi
}
die() {
  local code=$1
  shift
  log "HATA: $*"
  if ((VIA_SSH)); then printf '::error::%s\n' "$*"; fi
  exit "$code"
}

usage() {
  cat << 'EOF'
Kullanım (root):
  kombin-deploy status
  kombin-deploy rollback
  kombin-deploy deploy <12 haneli kısa commit> < imajlar.tar.gz
  kombin-deploy --ssh "<SSH_ORIGINAL_COMMAND>"   (yalnız authorized_keys zorunlu komutu)
EOF
  exit "${1:-2}"
}

on_exit() {
  local rc=$? p
  for p in "${TMP_PATHS[@]}"; do
    [[ -n $p ]] && rm -rf -- "$p"
  done
  if [[ -n $TEE_PID ]]; then
    exec 1>&- 2>&-
    wait "$TEE_PID" 2> /dev/null || true
  fi
  exit "$rc"
}
trap on_exit EXIT

# --- Argümanlar ---------------------------------------------------------------------------------

parse_ssh_command() {
  local cmd=$1
  if [[ $cmd =~ ^deploy\ ([0-9a-f]{12})$ ]]; then
    VERB=deploy
    VER=${BASH_REMATCH[1]}
  elif [[ $cmd == rollback || $cmd == status ]]; then
    VERB=$cmd
  else
    printf 'HATA: izin verilmeyen komut. Yalnız: deploy <12 haneli commit>, rollback, status\n' >&2
    exit 2
  fi
}

parse_args() {
  case ${1:-} in
    --ssh)
      [[ $# -eq 2 ]] || exit 2
      VIA_SSH=1
      parse_ssh_command "$2"
      ;;
    deploy)
      [[ $# -eq 2 && $2 =~ $VERSION_RE ]] || usage 2
      VERB=deploy
      VER=$2
      ;;
    rollback | status)
      [[ $# -eq 1 ]] || usage 2
      VERB=$1
      ;;
    -h | --help) usage 0 ;;
    *) usage 2 ;;
  esac
}

# --- Yardımcılar ---------------------------------------------------------------------------------

start_log() {
  install -d -o root -g root -m 750 "$LOG_DIR"
  find "$LOG_DIR" -maxdepth 1 -type f -name '*.log' -mtime +60 -delete 2> /dev/null || true
  local name
  name="$(date -u +%Y%m%dT%H%M%SZ)-$VERB${VER:+-$VER}"
  LOG_FILE="$LOG_DIR/$name.log"
  exec > >(tee -p -a "$LOG_FILE") 2>&1
  TEE_PID=$!
  log "log dosyası: $LOG_FILE"
}

take_deploy_lock() {
  exec 7> "$LOCK_FILE"
  if ! flock -n 7; then
    log "başka bir Kombin yayını/geri dönüşü sürüyor; en çok $DEPLOY_LOCK_WAIT sn beklenecek"
    flock -w "$DEPLOY_LOCK_WAIT" 7 || die 3 "yayın kilidi alınamadı ($LOCK_FILE)"
  fi
}

# Yedek kilidi (kombin-backup ve kombin-restore ile ortak). Geçiş ve sağlık denetimi boyunca tutulur.
take_backup_lock() {
  install -d -o root -g root -m 700 "$BACKUP_DIR"
  exec 8>> "$BACKUP_DIR/.lock"
  if ! flock -n 8; then
    log "Kombin yedeği/temizliği/geri yüklemesi sürüyor; bitmesi bekleniyor (en çok $BACKUP_LOCK_WAIT sn)"
    flock -w "$BACKUP_LOCK_WAIT" 8 || die 3 "yedek kilidi alınamadı ($BACKUP_DIR/.lock)"
  fi
  log "yedek kilidi alındı"
}

release_backup_lock() { exec 8>&- || true; }

state_get() {
  local f="$STATE_DIR/$1"
  if [[ -f $f ]]; then head -n 1 "$f"; fi
}

state_set() {
  printf '%s\n' "$2" > "$STATE_DIR/.$1.tmp"
  mv -f "$STATE_DIR/.$1.tmp" "$STATE_DIR/$1"
}

history_add() {
  local f="$STATE_DIR/history"
  printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" >> "$f"
  if (($(wc -l < "$f") > 200)); then
    tail -n 200 "$f" > "$f.tmp" && mv -f "$f.tmp" "$f"
  fi
}

# Elle komutlar (kdc kısayolu) çalışan sürümü buradan okur. Gizli değildir (root, 644).
write_release_env() {
  printf '# kombin-deploy yazar; elle değiştirme.\nKOMBIN_VERSION=%s\n' "$1" > "$RELEASE_ENV.tmp"
  chmod 644 "$RELEASE_ENV.tmp"
  mv -f "$RELEASE_ENV.tmp" "$RELEASE_ENV"
}

# $1 = sürüm; gerisi compose argümanları. KOMBIN_VERSION ortamdan verilir (--env-file'dan önceliklidir).
dc() {
  local ver=$1
  shift
  KOMBIN_VERSION=$ver docker compose --project-directory "$APP_DIR" -f "$APP_DIR/$COMPOSE_FILE" \
    --env-file "$ENV_FILE" "$@"
}

images_exist() {
  local img
  for img in "${IMAGES[@]}"; do
    docker image inspect "$img:$1" > /dev/null 2>&1 || return 1
  done
}

# .env'deki gizli OLMAYAN bir değişken (son satır; CR, boşluk ve saran tırnak temizlenir).
env_get() {
  local v
  v=$(sed -nE "s/^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=//p" "$ENV_FILE" 2> /dev/null | tail -n 1 | tr -d '\r') || v=''
  v=${v#"${v%%[![:space:]]*}"}
  v=${v%"${v##*[![:space:]]}"}
  if ((${#v} >= 2)) && [[ $v == \"*\" || $v == \'*\' ]]; then v=${v:1:${#v}-2}; fi
  printf '%s\n' "$v"
}

# Tek seferlik `kdc run` konteynerleri (sunucu komutları) aynı servis etiketini taşır ve daha yenidir;
# oneoff=False olmazsa sağlık denetimi onlara bakıp sağlıklı yayını geri alabilirdi.
container_of() {
  docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=$1" \
    --filter "label=com.docker.compose.oneoff=False" 2> /dev/null | awk 'NR == 1' || true
}

service_running() {
  local cid
  cid=$(container_of "$1")
  [[ -n $cid && $(docker inspect -f '{{.State.Running}}' "$cid" 2> /dev/null) == true ]]
}

# --- Ağ (mimari 3.1 "kombin_ingress ağının yaşam döngüsü"; Tomodachi remote-deploy.sh ile aynı kural) ---

valid_ipv4() {
  local IFS=. o
  [[ $1 =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
  for o in $1; do ((10#$o <= 255)) || return 1; done
}

ip_to_int() {
  local IFS=. a b c d
  read -r a b c d <<< "$1"
  printf '%s\n' "$(((10#$a << 24) + (10#$b << 16) + (10#$c << 8) + 10#$d))"
}

valid_cidr() {
  local ip=${1%/*} n=${1#*/} mask
  [[ $1 == */* && $n =~ ^[0-9]{1,2}$ ]] && ((10#$n >= 8 && 10#$n <= 30)) && valid_ipv4 "$ip" || return 1
  mask=$(((0xFFFFFFFF << (32 - 10#$n)) & 0xFFFFFFFF))
  (($(ip_to_int "$ip") & ~mask & 0xFFFFFFFF)) && return 1
  return 0
}

cidr_contains() {
  local n=${1#*/} mask
  mask=$(((0xFFFFFFFF << (32 - 10#$n)) & 0xFFFFFFFF))
  (((($(ip_to_int "${1%/*}") ^ $(ip_to_int "$2")) & mask) == 0))
}

kombin_net_settings() {
  KN_SUBNET=$(env_get KOMBIN_INGRESS_SUBNET)
  KN_RANGE=$(env_get KOMBIN_INGRESS_IP_RANGE)
  KN_CADDY_IP=$(env_get KOMBIN_CADDY_IP)
  KN_SUBNET=${KN_SUBNET:-$KOMBIN_NET_DEFAULT_SUBNET}
  KN_RANGE=${KN_RANGE:-$KOMBIN_NET_DEFAULT_IP_RANGE}
  KN_CADDY_IP=${KN_CADDY_IP:-$KOMBIN_NET_DEFAULT_CADDY_IP}
  valid_cidr "$KN_SUBNET" || die 4 "KOMBIN_INGRESS_SUBNET geçersiz (ör. 172.30.20.0/24)"
  valid_cidr "$KN_RANGE" || die 4 "KOMBIN_INGRESS_IP_RANGE geçersiz (ör. 172.30.20.128/25)"
  valid_ipv4 "$KN_CADDY_IP" || die 4 "KOMBIN_CADDY_IP geçersiz (ör. 172.30.20.10)"
  if ! cidr_contains "$KN_SUBNET" "${KN_RANGE%/*}" || ((10#${KN_RANGE#*/} < 10#${KN_SUBNET#*/})); then
    die 4 "KOMBIN_INGRESS_IP_RANGE ($KN_RANGE) KOMBIN_INGRESS_SUBNET ($KN_SUBNET) içinde değil"
  fi
  cidr_contains "$KN_SUBNET" "$KN_CADDY_IP" || die 4 "KOMBIN_CADDY_IP ($KN_CADDY_IP) alt ağ ($KN_SUBNET) dışında"
  if cidr_contains "$KN_RANGE" "$KN_CADDY_IP"; then
    die 4 "KOMBIN_CADDY_IP ($KN_CADDY_IP) ip_range ($KN_RANGE) içinde; alt yarıdan seçilmeli"
  fi
}

kombin_net_inspect() {
  docker network inspect -f '{{.Driver}} {{.Internal}} {{range .IPAM.Config}}{{.Subnet}} {{.IPRange}} {{end}}' \
    "$KOMBIN_NET" 2> /dev/null | sed 's/ *$//'
}

ensure_kombin_ingress() {
  local want have
  kombin_net_settings
  want="bridge true $KN_SUBNET $KN_RANGE"
  if have=$(kombin_net_inspect) && [[ -n $have ]]; then
    [[ $have == "$want" ]] ||
      die 4 "$KOMBIN_NET ağı var ama ayarı farklı (sunucuda: '$have', .env: '$want'); hiçbir konteynere dokunulmadı"
    log "$KOMBIN_NET ağı var, ayarı .env ile aynı ($KN_SUBNET, ip_range $KN_RANGE)"
    return 0
  fi
  log "$KOMBIN_NET ağı yok; oluşturuluyor (internal, $KN_SUBNET, ip_range $KN_RANGE)"
  if ! docker network create --driver bridge --internal --subnet "$KN_SUBNET" --ip-range "$KN_RANGE" \
    "$KOMBIN_NET" > /dev/null; then
    have=$(kombin_net_inspect) || have=''
    [[ -n $have ]] || die 4 "$KOMBIN_NET ağı oluşturulamadı (alt ağ çakışması olabilir: docker network ls)"
    [[ $have == "$want" ]] || die 4 "$KOMBIN_NET ağı başka bir ayarla oluşturulmuş ('$have')"
  fi
}

# Tomodachi Caddy'sinin kombin_ingress'teki adresi KOMBIN_CADDY_IP olmalı (TRUST_PROXY ile aynı).
check_caddy_ip() {
  local lines name ip found=''
  lines=$(docker network inspect -f '{{range .Containers}}{{.Name}} {{.IPv4Address}}{{"\n"}}{{end}}' \
    "$KOMBIN_NET" 2> /dev/null) || lines=''
  while read -r name ip; do
    [[ -n $name ]] || continue
    [[ $name =~ $CADDY_CONTAINER_RE ]] || continue
    found=${ip%/*}
  done <<< "$lines"
  [[ -n $found ]] ||
    die 4 "Tomodachi Caddy'si $KOMBIN_NET ağına bağlı değil (kurulum sırası adım 1: Tomodachi değişiklik yayını yapılmadı ya da Caddy şu an yeniden oluşturuluyor; birkaç dakika sonra yeniden dene)"
  [[ $found == "$KN_CADDY_IP" ]] ||
    die 4 "Caddy'nin $KOMBIN_NET adresi ($found) KOMBIN_CADDY_IP ($KN_CADDY_IP) ile aynı değil; TRUST_PROXY yanlış olurdu. İki .env birlikte düzeltilmeli"
  log "Caddy $KOMBIN_NET adresi: $found (TRUST_PROXY ile aynı)"
}

# --- Önkoşullar ----------------------------------------------------------------------------------

# Sabit dosya: root sahipli, grup/diğerleri yazamaz (mimari 3.7 madde 1).
check_fixed_file() {
  local f=$1 st
  [[ -f $f && ! -L $f ]] || die 4 "$f yok veya sembolik bağlantı (kurulum: docs/kombin/deploy.md)"
  st=$(stat -c '%u %a' "$f")
  [[ ${st%% *} == 0 ]] || die 4 "$f root'a ait değil"
  (((8#${st##* } & 8#022) == 0)) || die 4 "$f grup/diğerleri tarafından yazılabilir ($st)"
}

preflight() {
  local c avail
  for c in docker flock gzip tar sha256sum python3 stat; do
    command -v "$c" > /dev/null 2>&1 || die 4 "'$c' yok"
  done
  docker compose version > /dev/null 2>&1 || die 4 "docker compose eklentisi yok"
  check_fixed_file "$APP_DIR/$COMPOSE_FILE"
  check_fixed_file "$ENV_FILE"
  [[ $(stat -c '%a' "$ENV_FILE") == 600 ]] || die 4 "$ENV_FILE izni 600 olmalı"
  if grep -Eq '^[[:space:]]*(export[[:space:]]+)?KOMBIN_VERSION[[:space:]]*=' "$ENV_FILE"; then
    die 4 ".env içinde KOMBIN_VERSION var; sürümü yayın betiği yönetir, o satır silinmeli"
  fi
  install -d -o root -g root -m 750 "$STATE_DIR"
  avail=$(df -Pk /var/lib/docker 2> /dev/null | awk 'NR==2{print $4}')
  if [[ $avail =~ ^[0-9]+$ ]] && ((avail < MIN_FREE_KB)); then
    die 4 "diskte 4 GB'tan az boş yer var (/var/lib/docker); önce yer açılmalı"
  fi
}

# Çözülmüş compose yapılandırmasında yetki yükselten anahtarlar (mimari 3.7 madde 3). Sabit compose
# değişmediği sürece hiç tetiklenmez; elle yapılan bir hatayı yakalar.
check_dangerous_keys() {
  local ver=$1 cfg bad
  cfg=$(dc "$ver" config 2> /dev/null) || die 4 "compose yapılandırması geçersiz (çoğunlukla .env'de eksik zorunlu değişken; değerler yazdırılmaz)"
  bad=$(grep -nE '^[[:space:]]*(-[[:space:]]+)?(privileged:[[:space:]]*true|cap_add:|devices:|driver_opts:|device_cgroup_rules:|volumes_from:|(pid|ipc|uts|userns_mode|cgroup|network_mode):[[:space:]]*"?(host|container:|service:)|type:[[:space:]]*(bind|npipe|cluster))' <<< "$cfg" |
    cut -d: -f1 | tr '\n' ' ' || true)
  [[ -z $bad ]] || die 4 "compose yapılandırmasında izin verilmeyen anahtar var (çözülmüş config satırları: $bad); yayın yapılmadı"
  if grep -qE 'docker\.sock|unconfined|label[:=]disable|/var/run/docker|/proc|/sys/' <<< "$cfg"; then
    die 4 "compose yapılandırmasında docker.sock, unconfined veya sistem klasörü başvurusu var; yayın yapılmadı"
  fi
  # Kullanıcılar (mimari 3.1): api/worker/migrate 1000:1000, postgres 70:70; başka/eksik kullanıcı yok.
  bad=$(grep -E '^    user: ' <<< "$cfg" | sed -E 's/^    user: *//; s/["'\'']//g' | sort | uniq -c |
    awk '{ printf "%s=%s ", $2, $1 }' || true)
  [[ $bad == '1000:1000=3 70:70=1 ' ]] ||
    die 4 "compose yapılandırmasında servis kullanıcıları beklenenden farklı ($bad); yayın yapılmadı"
  # Yalnız bu projenin adlandırılmış volume'leri ve tmpfs.
  bad=$(awk '/^volumes:/ { v = 1; next } /^[^ ]/ { v = 0 } v && /^    name: / { sub(/^    name: */, ""); print }' <<< "$cfg" |
    tr -d "\"'" | grep -Ev '^kombin_prod_(postgres_data|media)$' || true)
  [[ -z $bad ]] || die 4 "compose yapılandırmasında beklenmeyen volume var: $(tr '\n' ' ' <<< "$bad")"
}

# --- Arşiv ---------------------------------------------------------------------------------------

receive_archive() {
  local out=$1 size
  [[ -t 0 ]] && die 5 "imaj arşivi stdin'den verilmeli"
  head -c $((MAX_ARCHIVE_BYTES + 1)) > "$out"
  size=$(stat -c %s "$out")
  ((size > 0)) || die 5 "arşiv boş (stdin'den veri gelmedi)"
  ((size <= MAX_ARCHIVE_BYTES)) || die 5 "arşiv çok büyük (en çok 2 GB)"
  log "arşiv alındı: $((size / 1024 / 1024)) MB, sha256 $(sha256sum "$out" | cut -c1-64)"
}

# Arşivdeki bütün imaj adları izin verilenler mi? (yüklemeden ÖNCE; docker load başka bir etiketi,
# ör. postgres:16-alpine veya tomodachi-*'i ezebilirdi). $1 = metadata klasörü, $2 = sürüm.
check_archive_names() {
  python3 -I - "$1" "$2" << 'PY'
import json, os, sys
d, ver = sys.argv[1], sys.argv[2]
allowed = {"kombin-api:" + ver, "kombin-migrate:" + ver}

def norm(n):
    for p in ("docker.io/library/", "library/"):
        if n.startswith(p):
            n = n[len(p):]
    return n

def fail(msg):
    print("arşiv: " + msg)
    sys.exit(1)

seen = set()
p = os.path.join(d, "manifest.json")
if not os.path.isfile(p):
    fail("manifest.json yok (docker save çıktısı değil)")
m = json.load(open(p, encoding="utf-8"))
if not isinstance(m, list) or not m:
    fail("manifest.json biçimi beklenmiyor")
for e in m:
    tags = e.get("RepoTags") or []
    if not tags:
        fail("etiketsiz imaj var")
    for t in tags:
        t = norm(str(t))
        if t not in allowed:
            fail("izin verilmeyen imaj adı (manifest.json)")
        seen.add(t)
p = os.path.join(d, "index.json")
if os.path.isfile(p):
    idx = json.load(open(p, encoding="utf-8"))
    for mf in idx.get("manifests") or []:
        ann = mf.get("annotations") or {}
        n = ann.get("io.containerd.image.name")
        if n is not None and norm(str(n)) not in allowed:
            fail("izin verilmeyen imaj adı (index.json)")
        r = ann.get("org.opencontainers.image.ref.name")
        if r is not None and str(r) != ver and norm(str(r)) not in allowed:
            fail("izin verilmeyen imaj etiketi (index.json)")
p = os.path.join(d, "repositories")
if os.path.isfile(p):
    repos = json.load(open(p, encoding="utf-8"))
    for repo, tags in repos.items():
        for tag in tags:
            if norm(repo + ":" + tag) not in allowed:
                fail("izin verilmeyen imaj adı (repositories)")
if seen != allowed:
    fail("arşivde iki imaj birlikte olmalı: kombin-api ve kombin-migrate (aynı sürüm)")
PY
}

validate_archive() {
  local pkg=$1 ver=$2 meta out
  gzip -t "$pkg" 2> /dev/null || die 5 "arşiv bozuk (gzip)"
  meta=$(mktemp -d "$STATE_DIR/.meta-XXXXXX")
  TMP_PATHS+=("$meta")
  # Yalnız üst düzeydeki üst bilgi dosyaları açılır (katmanlar açılmaz).
  tar -xzf "$pkg" -C "$meta" --no-same-owner --no-same-permissions \
    manifest.json index.json repositories > /dev/null 2>&1 || true
  [[ -f $meta/manifest.json && ! -L $meta/manifest.json ]] || die 5 "arşivde manifest.json yok (docker save çıktısı değil)"
  local f
  for f in index.json repositories; do
    [[ ! -L $meta/$f ]] || die 5 "arşivde $f sembolik bağlantı; hiçbir şey yüklenmedi"
  done
  out=$(check_archive_names "$meta" "$ver" 2>&1) || die 5 "${out:-arşiv adları denetlenemedi}; hiçbir şey yüklenmedi"
  ARCHIVE_IDS=$(archive_ids "$meta") || ARCHIVE_IDS=''
  log "arşiv adları: yalnız kombin-api:$ver ve kombin-migrate:$ver"
}

tags_snapshot() {
  docker image ls --no-trunc --format '{{.Repository}}:{{.Tag}} {{.ID}}' 2> /dev/null |
    grep -v '^<none>:<none> ' | sort || true
}

# Arşivdeki imajların kimlikleri (yüklemeden önce, üst bilgiden): manifest.json "Config" özetleri
# (klasik imaj deposu) ve index.json manifest özetleri (containerd imaj deposu). sha256:<hex> satırları.
archive_ids() {
  python3 -I - "$1" << 'PY'
import json, os, re, sys
d = sys.argv[1]
ids = set()
def add(v):
    m = re.search(r"([0-9a-f]{64})", str(v or ""))
    if m:
        ids.add("sha256:" + m.group(1))
p = os.path.join(d, "manifest.json")
if os.path.isfile(p):
    for e in json.load(open(p, encoding="utf-8")) or []:
        add(e.get("Config"))
p = os.path.join(d, "index.json")
if os.path.isfile(p):
    for mf in json.load(open(p, encoding="utf-8")).get("manifests") or []:
        add(mf.get("digest"))
for i in sorted(ids):
    print(i)
PY
}

# docker load + sonrası denetim. Önceki/sonraki etiket listesi karşılaştırılır, ama YALNIZ bu arşivden
# gelen imajlara (ARCHIVE_IDS + yüklenen iki etiketin kimliği) bağlanan etiketler için: izin verilen iki
# etiket dışında arşiv imajına bağlanmış etiket eski imajına geri bağlanır, yeni beliren silinir.
# Aynı anda başka bir projenin (ör. Tomodachi derlemesi) eklediği/değiştirdiği etiketlere DOKUNULMAZ.
load_images() {
  local pkg=$1 ver=$2 before after out line tag id old ids bad=0
  before=$(tags_snapshot)
  out=$(docker load -i "$pkg" 2>&1) || {
    log "docker load başarısız"
    bad=1
  }
  after=$(tags_snapshot)
  ids=$ARCHIVE_IDS
  for tag in "kombin-api:$ver" "kombin-migrate:$ver"; do
    id=$(awk -v t="$tag" '$1 == t { print $2; exit }' <<< "$after")
    [[ -n $id ]] && ids+=$'\n'$id
  done
  while read -r tag id; do
    [[ -n $tag ]] || continue
    [[ $tag == "kombin-api:$ver" || $tag == "kombin-migrate:$ver" ]] && continue
    old=$(awk -v t="$tag" '$1 == t { print $2; exit }' <<< "$before")
    [[ $old == "$id" ]] && continue
    # Arşivden gelmeyen imaja bağlı değişiklik: eşzamanlı başka bir iş; dokunulmaz.
    grep -qxF -- "$id" <<< "$ids" || continue
    bad=1
    if [[ -n $old ]]; then
      log "UYARI: yükleme '$tag' etiketini değiştirdi; eski imaja geri bağlanıyor"
      docker tag "$old" "$tag" > /dev/null 2>&1 || log "geri bağlanamadı: $tag"
    else
      log "UYARI: yükleme beklenmeyen etiket ekledi: $tag; siliniyor"
      docker image rm "$tag" > /dev/null 2>&1 || true
    fi
  done <<< "$after"
  while IFS= read -r line; do
    [[ $line == 'Loaded image: '* ]] || continue
    tag=${line#Loaded image: }
    tag=${tag#docker.io/library/}
    [[ $tag == "kombin-api:$ver" || $tag == "kombin-migrate:$ver" ]] || bad=1
  done <<< "$out"
  if ((bad)); then
    if [[ $ver != "$CURRENT" && $ver != "$PREVIOUS" ]]; then
      docker image rm "kombin-api:$ver" "kombin-migrate:$ver" > /dev/null 2>&1 || true
    fi
    die 5 "imaj yüklemesi beklenmeyen sonuç verdi; yüklenenler silindi, yayın yapılmadı"
  fi
  images_exist "$ver" || die 5 "yükleme sonrası kombin-api:$ver / kombin-migrate:$ver yok"
  log "imajlar yüklendi: kombin-api:$ver, kombin-migrate:$ver"
}

# --- Geçiş ve sağlık -----------------------------------------------------------------------------

ensure_postgres() {
  dc "$1" up -d --wait --wait-timeout 180 kombin-postgres
}

run_migrations() {
  log "migration uygulanıyor (yeni sürümün migrate imajı, api/worker'a dokunulmadan)"
  ensure_postgres "$1" || {
    log "kombin-postgres başlatılamadı"
    return 1
  }
  dc "$1" run --rm --no-deps kombin-migrate
}

# $2 = yayin: `up -d` (migration önceden uygulandı, migrate hemen biter). geri: migrate atlanır.
activate() {
  local ver=$1 mode=$2
  write_release_env "$ver" || return 1
  if [[ $mode == geri ]]; then
    log "servisler $ver ile başlatılıyor (migrate atlanır)"
    ensure_postgres "$ver" || return 1
    dc "$ver" up -d --no-deps kombin-api kombin-worker || return 1
  else
    log "servisler $ver ile başlatılıyor (docker compose up -d)"
    dc "$ver" up -d || return 1
  fi
  recreate_stale "$ver"
}

# Compose imaj değişimini her zaman fark etmeyebilir (Tomodachi 6f55eaa olayı): yeni imajda olmayan
# api/worker zorla yeniden oluşturulur; postgres'e dokunulmaz.
recreate_stale() {
  local ver=$1 svc want cid have stale=()
  want=$(docker image inspect -f '{{.Id}}' "kombin-api:$ver" 2> /dev/null) || return 1
  for svc in kombin-api kombin-worker; do
    cid=$(container_of "$svc")
    have=''
    if [[ -n $cid ]]; then have=$(docker inspect -f '{{.Image}}' "$cid" 2> /dev/null || true); fi
    [[ $have == "$want" ]] || stale+=("$svc")
  done
  ((${#stale[@]} > 0)) || return 0
  log "yeni imajla yeniden oluşturuluyor: ${stale[*]}"
  dc "$ver" up -d --no-deps --force-recreate "${stale[@]}"
}

# $1 = servis, $2 = süre: konteyner "healthy" olana kadar bekler.
wait_healthy() {
  local svc=$1 deadline=$((SECONDS + $2)) cid status=''
  while ((SECONDS < deadline)); do
    cid=$(container_of "$svc")
    if [[ -n $cid ]]; then
      status=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2> /dev/null || true)
      if [[ $status == healthy ]]; then
        log "$svc: healthy"
        return 0
      fi
    fi
    sleep 5
  done
  log "$svc sağlıklı olmadı (son durum: ${status:-konteyner yok})"
  return 1
}

runs_version() {
  local svc=$1 ver=$2 want cid
  want=$(docker image inspect -f '{{.Id}}' "kombin-api:$ver" 2> /dev/null) || return 1
  cid=$(container_of "$svc")
  [[ -n $cid && $(docker inspect -f '{{.Image}}' "$cid" 2> /dev/null) == "$want" ]] || {
    log "$svc $ver imajıyla çalışmıyor"
    return 1
  }
}

check_worker_stable() {
  local cid before after
  cid=$(container_of kombin-worker)
  [[ -n $cid ]] || return 1
  before=$(docker inspect -f '{{.RestartCount}}' "$cid")
  sleep "$WORKER_STABLE_SECONDS"
  after=$(docker inspect -f '{{.RestartCount}} {{.State.Running}}' "$cid" 2> /dev/null || echo 'x false')
  [[ $after == "$before true" ]] || {
    log "kombin-worker $WORKER_STABLE_SECONDS sn içinde durdu veya yeniden başladı"
    return 1
  }
}

# Kombin bloğu açıksa (Tomodachi Caddy'sinde kombin.caddy var) Caddy üzerinden uçtan uca denetim.
check_https() {
  local domain deadline=$((SECONDS + HTTPS_TIMEOUT))
  if [[ ! -f $CADDY_SITE_FILE ]]; then
    log "Kombin Caddy bloğu kapalı ($CADDY_SITE_FILE yok): HTTPS denetimi atlandı"
    return 0
  fi
  domain=$(env_get KOMBIN_DOMAIN)
  [[ -n $domain && $domain =~ $DOMAIN_RE ]] || {
    log "KOMBIN_DOMAIN okunamadı"
    return 1
  }
  command -v curl > /dev/null 2>&1 || {
    warn "curl yok; HTTPS denetimi atlandı"
    return 0
  }
  https_ok "$domain" "$deadline" && return 0
  # Kombin'in iç sağlığı zaten doğrulandı. HTTPS'in yanıt vermemesi Tomodachi tarafından olabilir
  # (Tomodachi yayını Caddy'yi yeniden oluşturuyor): o durumda sağlıklı sürüm GERİ ALINMAZ.
  if tomodachi_busy; then
    warn "Tomodachi yayını sürüyor veya Caddy yeni başladı/çalışmıyor; HTTPS denetimi $HTTPS_EXTRA_WAIT sn daha bekleniyor"
    https_ok "$domain" $((SECONDS + HTTPS_EXTRA_WAIT)) && return 0
    if tomodachi_busy; then
      warn "HTTPS hâlâ yanıt vermiyor ama neden Tomodachi tarafı (yayın/Caddy); Kombin iç sağlık denetimi geçti, sürüm tutuluyor. Sonra: Run workflow -> durum"
      return 0
    fi
  fi
  log "Caddy üzerinden https://$domain/api/health yanıt vermedi (Caddy çalışıyor, Tomodachi yayını yok)"
  return 1
}

# $1 = alan adı, $2 = SECONDS cinsinden son an.
https_ok() {
  local domain=$1 deadline=$2 body
  while ((SECONDS < deadline)); do
    body=$(curl -fsS -k --max-time 10 --resolve "$domain:443:127.0.0.1" "https://$domain/api/health" 2> /dev/null || true)
    if [[ $body == *'"status":"ok"'* ]]; then
      log "Caddy üzerinden https://$domain/api/health: ok"
      return 0
    fi
    sleep 5
  done
  return 1
}

# 0: Tomodachi yayın kilidi tutuluyor, ya da Tomodachi Caddy'si çalışmıyor / son 120 sn içinde başladı.
tomodachi_busy() {
  local name started now
  if [[ -e $TOMODACHI_LOCK_FILE ]] && ! flock -n "$TOMODACHI_LOCK_FILE" true 2> /dev/null; then
    return 0
  fi
  name=$(docker ps --format '{{.Names}}' 2> /dev/null | grep -E "$CADDY_CONTAINER_RE" | head -n 1 || true)
  [[ -n $name ]] || return 0
  started=$(docker inspect -f '{{.State.StartedAt}}' "$name" 2> /dev/null || true)
  started=$(date -u -d "$started" +%s 2> /dev/null || echo 0)
  now=$(date -u +%s)
  ((now - started < 120))
}

health_check() {
  local ver=$1 strict=$2
  wait_healthy kombin-api "$API_HEALTH_TIMEOUT" || return 1
  runs_version kombin-api "$ver" || return 1
  runs_version kombin-worker "$ver" || return 1
  wait_healthy kombin-worker "$WORKER_HEALTH_TIMEOUT" || return 1
  check_worker_stable || return 1
  if ! check_https; then
    if ((strict)); then return 1; fi
    warn "HTTPS henüz yanıt vermiyor (ilk yayın / yeni blok: sertifika alınıyor olabilir)"
  fi
}

show_diagnostics() {
  local ver=$1
  log "konteyner durumu:"
  dc "$ver" ps -a --format '{{.Service}}: {{.Status}}' 2>&1 | sed 's/^/  /' || true
  log "migrate son 30 satır:"
  dc "$ver" logs --no-color --tail 30 kombin-migrate 2>&1 | sed 's/^/  /' || true
  log "api/worker logları kişisel veri içerebileceği için burada gösterilmez. Sunucuda: kdc logs --tail 50 kombin-api kombin-worker"
}

restore_version() {
  local id=$1
  images_exist "$id" || {
    log "$id imajları yok (silinmiş); geri dönülemez"
    return 1
  }
  if ! activate "$id" geri; then
    warn "geri dönüşte compose hata verdi; konteynerlerin sağlığına bakılıyor"
  fi
  health_check "$id" 1
}

# Yalnız kombin-(api|migrate):<12 hex> etiketleri; son KEEP_RELEASES sürüm + current/previous kalır.
prune_releases() {
  local keep tag id
  keep=$({
    state_get current
    state_get previous
    if [[ -f $STATE_DIR/history ]]; then awk '$3 == "basarili" {print $2}' "$STATE_DIR/history" | tac; fi
  } | awk -v n="$KEEP_RELEASES" 'NF && !seen[$0]++ && c < n { print; c++ }' || true)
  while read -r tag; do
    [[ -n $tag ]] || continue
    id=${tag##*:}
    [[ $id =~ $VERSION_RE ]] || continue
    grep -qxF "$id" <<< "$keep" && continue
    log "eski imaj siliniyor: $tag"
    docker image rm "$tag" > /dev/null 2>&1 || true
  done < <(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E '^kombin-(api|migrate):' || true)
}

# --- Komutlar ------------------------------------------------------------------------------------

cmd_status() {
  local cur prev
  cur=$(state_get current)
  prev=$(state_get previous)
  echo "çalışan sürüm : ${cur:-yok}"
  echo "önceki sürüm  : ${prev:-yok}"
  if [[ -f $STATE_DIR/history ]]; then
    echo "son işlemler (UTC, sürüm, sonuç):"
    tail -n 5 "$STATE_DIR/history" | sed 's/^/  /'
  fi
  if [[ -n $cur && -f $APP_DIR/$COMPOSE_FILE && -f $ENV_FILE ]]; then
    echo "konteynerler:"
    dc "$cur" ps -a --format '{{.Service}}: {{.Status}}' 2>&1 | sed 's/^/  /' || true
  fi
  echo "Caddy bloğu   : $([[ -f $CADDY_SITE_FILE ]] && echo açık || echo kapalı)"
  echo "yayın betiği  : $(readlink -f -- "${BASH_SOURCE[0]}") (sha256 $(sha256sum "${BASH_SOURCE[0]}" | cut -c1-12))"
}

cmd_deploy() {
  local pkg strict=0 rc=0 target
  take_deploy_lock
  preflight
  CURRENT=$(state_get current)
  PREVIOUS=$(state_get previous)
  log "yeni sürüm: $VER | çalışan: ${CURRENT:-yok}"
  ensure_kombin_ingress
  check_caddy_ip

  find "$STATE_DIR" -maxdepth 1 \( -name '.incoming-*' -o -name '.meta-*' \) -exec rm -rf -- {} + 2> /dev/null || true
  pkg="$STATE_DIR/.incoming-$VER.tar.gz"
  TMP_PATHS+=("$pkg")
  receive_archive "$pkg"
  exec 0< /dev/null
  validate_archive "$pkg" "$VER"
  load_images "$pkg" "$VER"
  rm -f -- "$pkg"

  check_dangerous_keys "$VER"

  # Veritabanı volume'ü varsa (veri olabilir) migration'dan önce yedek zorunludur.
  if docker volume inspect "$PG_VOLUME" > /dev/null 2>&1; then
    if ! service_running kombin-postgres; then
      log "kombin-postgres çalışmıyor; yedek için başlatılıyor"
      ensure_postgres "$VER" || die 7 "kombin-postgres başlatılamadı; yedek alınamadı, çalışan sürüme dokunulmadı"
    fi
    [[ -x $BACKUP_CMD ]] || die 7 "yedek betiği yok ($BACKUP_CMD; kurulum: docs/kombin/deploy.md)"
    log "yayın öncesi yedek ($BACKUP_CMD)"
    rc=0
    "$BACKUP_CMD" < /dev/null || rc=$?
    ((rc == 0)) || die 7 "yayın öncesi yedek başarısız (çıkış $rc); çalışan sürüme dokunulmadı"
  else
    log "veritabanı volume'ü yok (ilk kurulum): yayın öncesi yedek atlandı"
  fi

  take_backup_lock
  [[ -n $CURRENT ]] && strict=1

  rc=0
  run_migrations "$VER" || rc=$?
  if ((rc != 0)); then
    history_add "$VER" migration-basarisiz
    die 8 "migration başarısız (çıkış $rc); api/worker'a dokunulmadı, çalışan sürüm (${CURRENT:-yok}) devam ediyor"
  fi

  rc=0
  activate "$VER" yayin || rc=$?
  if ((rc == 0)) && health_check "$VER" "$strict"; then
    if [[ -n $CURRENT && $CURRENT != "$VER" ]]; then state_set previous "$CURRENT"; fi
    state_set current "$VER"
    history_add "$VER" basarili
    release_backup_lock
    prune_releases
    log "YAYIN TAMAM: $VER"
    return 0
  fi

  if ((rc != 0)); then log "geçiş başarısız (docker compose up; çıkış $rc)"; fi
  history_add "$VER" basarisiz
  show_diagnostics "$VER"
  warn "migration uygulandıysa geri dönülen eski kod yeni şemayla çalışır; veri geri dönüşü gerekirse docs/kombin/deploy.md 'Yedekten geri dönme' (yayın öncesi yedek $BACKUP_DIR altında en yeni klasör)."
  target=$CURRENT
  [[ $target == "$VER" ]] && target=$PREVIOUS
  if [[ -z $target ]]; then
    die 12 "yeni sürüm ($VER) sağlıksız ve dönülecek önceki sürüm yok"
  fi
  log "önceki sürüme ($target) dönülüyor"
  if restore_version "$target"; then
    # Aynı sürüm yeniden yayınlanıp sağlıksız çıktıysa dönülen sürüm "previous"tur: durum ona göre.
    if [[ $target != "$CURRENT" ]]; then
      state_set current "$target"
      history_add "$target" geri-donus
    fi
    die 10 "yeni sürüm ($VER) sağlıksızdı; önceki sürüm ($target) yeniden çalışıyor"
  fi
  show_diagnostics "$target"
  die 11 "yeni sürüm ($VER) sağlıksız VE önceki sürüme ($target) dönüş de başarısız. Sunucuya bakılmalı."
}

cmd_rollback() {
  take_deploy_lock
  preflight
  CURRENT=$(state_get current)
  PREVIOUS=$(state_get previous)
  [[ -n $PREVIOUS ]] || die 13 "dönülecek önceki sürüm yok"
  ensure_kombin_ingress
  check_caddy_ip
  check_dangerous_keys "$PREVIOUS"
  log "geri dönüş: ${CURRENT:-yok} -> $PREVIOUS (veritabanı geri alınmaz)"
  take_backup_lock
  if restore_version "$PREVIOUS"; then
    state_set current "$PREVIOUS"
    if [[ -n $CURRENT ]]; then state_set previous "$CURRENT"; fi
    history_add "$PREVIOUS" geri-donus
    log "GERİ DÖNÜŞ TAMAM: çalışan sürüm $PREVIOUS"
    return 0
  fi
  history_add "$PREVIOUS" geri-donus-basarisiz
  show_diagnostics "$PREVIOUS"
  die 13 "geri dönüş başarısız. Sunucuya bakılmalı."
}

main() {
  parse_args "$@"
  [[ $EUID -eq 0 ]] || {
    echo "HATA: root olarak çalıştırılmalı (sudo kombin-deploy ...)" >&2
    exit 2
  }
  case $VERB in
    status) cmd_status ;;
    deploy)
      start_log
      cmd_deploy
      ;;
    rollback)
      start_log
      cmd_rollback
      ;;
  esac
}

# Testler fonksiyonları `source` ile alır; doğrudan çalıştırılınca main koşar.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
