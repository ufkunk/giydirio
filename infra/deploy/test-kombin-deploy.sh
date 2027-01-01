#!/usr/bin/env bash
# kombin-deploy.sh mantık denemesi (gerçek Docker ve ağ GEREKMEZ; sahte `docker` ile). Sahibi: devops.
# Denenenler: SSH komut süzgeci, status, arşivdeki imaj adı denetimi (python3), docker load sonrası
# etiket denetimi ve geri alma (yalnız arşiv imajları; eşzamanlı yabancı etikete dokunulmaz),
# tehlikeli compose anahtarları, HTTPS toleransı (Tomodachi yayını/Caddy yeniden başlaması), kombin_ingress ağı ve Caddy IP denetimi,
# sabit dosya izinleri, eski imaj temizliği (yalnız kombin- önekli), yasak prune/down komutları.
#
# Yalnız atılabilir bir konteynerde root olarak koşulur; python3 olan bir imaj gerekir. Kombin
# deposunun kökünde (PowerShell veya Git Bash):
#   docker run --rm --network none -v "${PWD}/infra://infra:ro" python:3-slim bash //infra/deploy/test-kombin-deploy.sh
# (python:3-slim yerine python3 ve bash içeren herhangi bir Debian/Ubuntu imajı olur; ağ gerekmez.)
# Beklenen son satır: "SONUC: 60 gecti, 0 kaldi".
set -uo pipefail
S=/infra/deploy/kombin-deploy.sh
pass=0
fail=0
check() { # ad beklenen gelen
  if [[ $2 == "$3" ]]; then
    echo "GECTI  $1"
    pass=$((pass + 1))
  else
    echo "KALDI  $1 (beklenen $2, gelen $3)"
    fail=$((fail + 1))
  fi
}

[[ -f /.dockerenv && $EUID -eq 0 ]] || {
  echo "Yalnız atılabilir bir konteynerde root olarak koşulur (başlıktaki komut)."
  exit 2
}
command -v python3 > /dev/null || {
  echo "python3 gerekli (başlıktaki komut)"
  exit 2
}

T=$(mktemp -d)
mkdir -p "$T/bin" "$T/app" "$T/state" "$T/log" "$T/backup"
export KOMBIN_TEST_APP_DIR=$T/app KOMBIN_TEST_STATE_DIR=$T/state KOMBIN_TEST_LOG_DIR=$T/log
export KOMBIN_TEST_LOCK_FILE=$T/lock KOMBIN_TEST_BACKUP_DIR=$T/backup
V=0123456789ab

# Sahte docker. Durum $T/f altında: tags ("ad:etiket id" satırları), net (ağ inspect çıktısı), netc
# (ağdaki konteynerler), config.yml (compose config çıktısı), load-add (docker load'un ekleyeceği satırlar).
cat > "$T/bin/docker" << 'EOF'
#!/bin/bash
f=$FAKE
echo "$*" >> "$f/calls"
case $1 in
  image)
    case $2 in
      ls) if [[ $* == *'.ID'* ]]; then cat "$f/tags" 2> /dev/null; else awk '{print $1}' "$f/tags" 2> /dev/null; fi ;;
      inspect) grep -q "^${*: -1} " "$f/tags" 2> /dev/null || exit 1; awk -v t="${*: -1}" '$1 == t {print $2}' "$f/tags" ;;
      rm) shift 2; for t; do [[ $t == -* ]] && continue; grep -v "^$t " "$f/tags" > "$f/tags.n"; mv "$f/tags.n" "$f/tags"; done ;;
      *) exit 1 ;;
    esac
    ;;
  tag)
    id=$(awk -v t="$2" '$1 == t {print $2}' "$f/tags"); [[ -n $id ]] || id=$2
    grep -v "^$3 " "$f/tags" > "$f/tags.n"; echo "$3 $id" >> "$f/tags.n"; mv "$f/tags.n" "$f/tags"
    ;;
  load)
    while read -r t id; do
      grep -v "^$t " "$f/tags" > "$f/tags.n"; echo "$t $id" >> "$f/tags.n"; mv "$f/tags.n" "$f/tags"
      echo "Loaded image: $t"
    done < "$f/load-add"
    # Yükleme sırasında başka bir işin (ör. Tomodachi derlemesi) eklediği etiketler (Loaded satırı yok).
    if [[ -f $f/concurrent-add ]]; then
      while read -r t id; do
        grep -v "^$t " "$f/tags" > "$f/tags.n"; echo "$t $id" >> "$f/tags.n"; mv "$f/tags.n" "$f/tags"
      done < "$f/concurrent-add"
    fi
    ;;
  ps)
    # Gerçek docker gibi en yeni önce: tek seferlik `run` konteyneri yalnız oneoff=False süzgeciyle elenir.
    if [[ -f $f/oneoff && $* != *'label=com.docker.compose.oneoff=False'* ]]; then cat "$f/oneoff"; fi
    cat "$f/ps" 2> /dev/null
    ;;
  inspect) [[ -f $f/started ]] || exit 1; cat "$f/started" ;;
  network)
    case $2 in
      inspect)
        [[ -f $f/net ]] || exit 1
        if [[ $4 == *Containers* ]]; then cat "$f/netc" 2> /dev/null; else cat "$f/net"; fi
        ;;
      create) [[ -f $f/create-fails ]] && exit 1; printf 'bridge true %s %s \n' "$7" "$9" > "$f/net" ;;
      *) exit 1 ;;
    esac
    ;;
  compose)
    for a; do [[ $a == config ]] && { cat "$f/config.yml"; exit 0; }; done
    exit 1
    ;;
  *) exit 1 ;;
esac
EOF
chmod 755 "$T/bin/docker"
F=$T/f
mkdir -p "$F"
reset() { rm -rf "$F" && mkdir -p "$F" && : > "$F/tags"; }
# $1 = fonksiyon ve argümanları (betik source edilir, main koşmaz). Betik kendi PATH'ini kurduğu için
# sahte docker PATH'e source'tan SONRA eklenir; gerçek docker yoksa da sahte bulunmazsa test kalır.
fn() {
  # shellcheck disable=SC1090
  (export FAKE=$F && source "$S" && export PATH=$T/bin:$PATH && "$@") 2>&1
}
fn2() { # iki fonksiyon art arda
  # shellcheck disable=SC1090
  (export FAKE=$F && source "$S" && export PATH=$T/bin:$PATH && "$1" && "$2") 2>&1
}

# 1) SSH komut süzgeci ve status ------------------------------------------------------------------
bash "$S" --ssh 'rm -rf /' > /dev/null 2>&1
check "izinsiz komut reddedilir" 2 $?
bash "$S" --ssh 'deploy abc' > /dev/null 2>&1
check "kisa surum reddedilir" 2 $?
bash "$S" --ssh "deploy $(printf 'a%.0s' {1..40})" > /dev/null 2>&1
check "40 haneli commit reddedilir (yalniz 12)" 2 $?
bash "$S" --ssh "deploy $V; id" > /dev/null 2>&1
check "ek komut reddedilir" 2 $?
bash "$S" --ssh 'deploy 0123456789AB' > /dev/null 2>&1
check "buyuk harfli surum reddedilir" 2 $?
bash "$S" --ssh status fazla > /dev/null 2>&1
check "fazla arguman reddedilir" 2 $?
out=$(bash "$S" --ssh 'rm -rf /' 2>&1)
grep -q 'rm -rf' <<< "$out"
check "gelen komut yazdirilmaz" 1 $?
reset
out=$(PATH=$T/bin:$PATH FAKE=$F bash "$S" --ssh status 2>&1)
check "status calisir" 0 $?
grep -q 'çalışan sürüm : yok' <<< "$out"
check "status ciktisi" 0 $?

# 2) Arşivdeki imaj adları (yüklemeden önce) ------------------------------------------------------
M=$T/meta
adlar() { # $1 = manifest RepoTags JSON dizileri (virgülle), $2 = index.json içeriği (isteğe bağlı), $3 = repositories
  rm -rf "$M" && mkdir -p "$M"
  printf '[%s]' "$1" > "$M/manifest.json"
  [[ -n ${2:-} ]] && printf '%s' "$2" > "$M/index.json"
  [[ -n ${3:-} ]] && printf '%s' "$3" > "$M/repositories"
  fn check_archive_names "$M" "$V" > /dev/null
}
ok_m="{\"RepoTags\":[\"kombin-api:$V\"]},{\"RepoTags\":[\"kombin-migrate:$V\"]}"
adlar "$ok_m"
check "arsiv: iki izinli imaj gecer" 0 $?
adlar "$ok_m,{\"RepoTags\":[\"postgres:16-alpine\"]}"
check "arsiv: postgres:16-alpine etiketi reddedilir" 1 $?
adlar "{\"RepoTags\":[\"kombin-api:$V\",\"tomodachi-web:latest\"]},{\"RepoTags\":[\"kombin-migrate:$V\"]}"
check "arsiv: ayni imaja ikinci (tomodachi) etiket reddedilir" 1 $?
adlar "{\"RepoTags\":[\"kombin-api:ffffffffffff\"]},{\"RepoTags\":[\"kombin-migrate:$V\"]}"
check "arsiv: baska surum reddedilir" 1 $?
adlar "{\"RepoTags\":[\"kombin-api:$V\"]}"
check "arsiv: migrate imaji eksik reddedilir" 1 $?
adlar "$ok_m,{\"RepoTags\":[]}"
check "arsiv: etiketsiz imaj reddedilir" 1 $?
adlar "$ok_m" "{\"manifests\":[{\"annotations\":{\"io.containerd.image.name\":\"docker.io/library/kombin-api:$V\",\"org.opencontainers.image.ref.name\":\"$V\"}}]}"
check "arsiv: index.json izinli adlar gecer" 0 $?
adlar "$ok_m" '{"manifests":[{"annotations":{"io.containerd.image.name":"docker.io/library/tomodachi-web:latest"}}]}'
check "arsiv: index.json'da tomodachi adi reddedilir" 1 $?
adlar "$ok_m" '' '{"tomodachi-api":{"latest":"abc"}}'
check "arsiv: repositories'te tomodachi adi reddedilir" 1 $?
rm -rf "$M" && mkdir -p "$M"
fn check_archive_names "$M" "$V" > /dev/null
check "arsiv: manifest.json yoksa reddedilir" 1 $?

# 3) docker load sonrası etiket denetimi ----------------------------------------------------------
reset
printf 'postgres:16-alpine sha256:pg\ntomodachi-web:latest sha256:web\n' > "$F/tags"
printf 'kombin-api:%s sha256:k1\nkombin-migrate:%s sha256:k2\n' "$V" "$V" > "$F/load-add"
out=$(CURRENT='' PREVIOUS='' fn load_images /dev/null "$V")
check "load: izinli iki imaj yuklenir" 0 $?
reset
printf 'postgres:16-alpine sha256:pg\ntomodachi-web:latest sha256:web\n' > "$F/tags"
printf 'kombin-api:%s sha256:k1\nkombin-migrate:%s sha256:k2\npostgres:16-alpine sha256:k1\n' "$V" "$V" > "$F/load-add"
out=$(CURRENT='' PREVIOUS='' fn load_images /dev/null "$V")
check "load: baska etiketi ezen arsiv kod 5" 5 $?
check "load: ezilen etiket eski imaja geri baglanir" "postgres:16-alpine sha256:pg" "$(grep '^postgres:' "$F/tags")"
grep -q '^kombin-' "$F/tags"
check "load: basarisizlikta yuklenen kombin imajlari silinir" 1 $?
reset
printf 'kombin-api:%s sha256:k1\nkombin-migrate:%s sha256:k2\nkotu:yeni sha256:k2\n' "$V" "$V" > "$F/load-add"
CURRENT='' PREVIOUS='' fn load_images /dev/null "$V" > /dev/null
check "load: arsiv imajina yeni yabanci etiket kod 5" 5 $?
grep -q '^kotu:yeni ' "$F/tags"
check "load: yabanci etiket silinir" 1 $?
reset
printf 'kombin-api:%s sha256:k1\nkombin-migrate:%s sha256:k2\nkotu:yeni sha256:z\n' "$V" "$V" > "$F/load-add"
CURRENT='' PREVIOUS='' ARCHIVE_IDS='sha256:z' fn load_images /dev/null "$V" > /dev/null
check "load: ust bilgideki arsiv kimligine bagli yabanci etiket kod 5" 5 $?
# Eşzamanlı Tomodachi derlemesi: yeni etiket belirir ve var olan etiket değişir; arşivle ilgisiz.
reset
printf 'tomodachi-web:latest sha256:web\n' > "$F/tags"
printf 'kombin-api:%s sha256:k1\nkombin-migrate:%s sha256:k2\n' "$V" "$V" > "$F/load-add"
printf 'tomodachi-api:aaaaaaaaaaaa sha256:tyeni\ntomodachi-web:latest sha256:web2\n' > "$F/concurrent-add"
CURRENT='' PREVIOUS='' fn load_images /dev/null "$V" > /dev/null
check "load: eszamanli yabanci etiket belirir, yayin surer" 0 $?
check "load: eszamanli yabanci etiketlere dokunulmaz" \
  "tomodachi-api:aaaaaaaaaaaa sha256:tyeni|tomodachi-web:latest sha256:web2" \
  "$(grep '^tomodachi-' "$F/tags" | sort | paste -sd '|')"
# Üst bilgiden arşiv kimlikleri (klasik ve containerd).
rm -rf "$M" && mkdir -p "$M"
h1=$(printf 'a%.0s' {1..64}); h2=$(printf 'b%.0s' {1..64})
printf '[{"Config":"blobs/sha256/%s","RepoTags":["kombin-api:%s"]}]' "$h1" "$V" > "$M/manifest.json"
printf '{"manifests":[{"digest":"sha256:%s"}]}' "$h2" > "$M/index.json"
check "arsiv kimlikleri: Config ve index digest" "sha256:$h1|sha256:$h2" "$(fn archive_ids "$M" | paste -sd '|')"

# 4) Tehlikeli compose anahtarları ----------------------------------------------------------------
cfg_ok() {
  cat << 'EOF'
name: kombin-prod
services:
  kombin-api:
    image: kombin-api:0123456789ab
    user: 1000:1000
    volumes:
      - type: volume
        source: kombin_media
        target: /data/media
  kombin-migrate:
    user: 1000:1000
  kombin-postgres:
    user: 70:70
    volumes:
      - type: volume
        source: kombin_postgres_data
        target: /var/lib/postgresql/data
  kombin-worker:
    user: 1000:1000
volumes:
  kombin_media:
    name: kombin_prod_media
  kombin_postgres_data:
    name: kombin_prod_postgres_data
x-hardening:
  user: 1000:1000
EOF
}
tehlike() { # $1 = sed ifadesi (boşsa değiştirilmez)
  reset
  if [[ -n $1 ]]; then cfg_ok | sed "$1" > "$F/config.yml"; else cfg_ok > "$F/config.yml"; fi
  fn check_dangerous_keys "$V" > /dev/null
}
tehlike ''
check "compose: sabit yapilandirma gecer" 0 $?
tehlike '/^  kombin-api:/a\    privileged: true'
check "compose: privileged reddedilir" 4 $?
tehlike '/^  kombin-api:/a\    cap_add:\n      - SYS_ADMIN'
check "compose: cap_add reddedilir" 4 $?
tehlike '/^  kombin-api:/a\    network_mode: host'
check "compose: host agi reddedilir" 4 $?
tehlike '/^  kombin-api:/a\    pid: host'
check "compose: pid host reddedilir" 4 $?
tehlike 's/type: volume/type: bind/'
check "compose: bind baglama reddedilir" 4 $?
tehlike 's#target: /data/media#target: /var/run/docker.sock#'
check "compose: docker.sock reddedilir" 4 $?
tehlike '/^  kombin-api:/a\    devices:\n      - /dev/sda'
check "compose: devices reddedilir" 4 $?
tehlike '/^  kombin-api:/a\    security_opt:\n      - seccomp:unconfined'
check "compose: unconfined reddedilir" 4 $?
tehlike '0,/^    user: 1000:1000/s//    user: "0:0"/'
check "compose: root kullanici reddedilir" 4 $?
tehlike '/^  kombin-worker:/,/^volumes:/{/^    user: /d}'
check "compose: kullanicisiz servis reddedilir" 4 $?
tehlike '/^  kombin_media:/i\  baska:\n    name: tomodachi_prod_media_data'
check "compose: baska volume reddedilir" 4 $?
tehlike '/^    name: kombin_prod_media/a\    driver_opts:\n      type: none\n      o: bind\n      device: /opt/tomodachi'
check "compose: driver_opts bind volume reddedilir" 4 $?

# 4b) HTTPS toleransı: Tomodachi yayını sürüyor mu / Caddy yeni mi başladı --------------------------
reset
export KOMBIN_TEST_TOMODACHI_LOCK=$T/tomodachi.lock
: > "$KOMBIN_TEST_TOMODACHI_LOCK"
printf 'tomodachi-prod-caddy-1\n' > "$F/ps"
date -u -d '-1 hour' +%Y-%m-%dT%H:%M:%SZ > "$F/started"
fn tomodachi_busy > /dev/null
check "tomodachi_busy: kilit bos, Caddy eski: degil" 1 $?
flock "$KOMBIN_TEST_TOMODACHI_LOCK" sleep 5 &
sleep 1
fn tomodachi_busy > /dev/null
check "tomodachi_busy: Tomodachi yayin kilidi tutuluyor" 0 $?
wait
date -u +%Y-%m-%dT%H:%M:%SZ > "$F/started"
fn tomodachi_busy > /dev/null
check "tomodachi_busy: Caddy yeni basladi" 0 $?
: > "$F/ps"
fn tomodachi_busy > /dev/null
check "tomodachi_busy: Caddy calismiyor" 0 $?
unset KOMBIN_TEST_TOMODACHI_LOCK

# 5) kombin_ingress ağı ve Caddy IP --------------------------------------------------------------
printf 'KOMBIN_POSTGRES_PASSWORD=x\n' > "$T/app/.env"
reset
fn ensure_kombin_ingress > /dev/null
check "ag yoksa olusturulur" "0 1" "$? $(grep -c '^network create --driver bridge --internal --subnet 172.30.20.0/24 --ip-range 172.30.20.128/25 kombin_ingress$' "$F/calls")"
printf 'bridge true 172.30.99.0/24 172.30.99.128/25\n' > "$F/net"
fn ensure_kombin_ingress > /dev/null
check "ag farkli ayarla varsa kod 4" 4 $?
reset
printf 'bridge true 172.30.20.0/24 172.30.20.128/25\n' > "$F/net"
printf 'tomodachi-prod-caddy-1 172.30.20.10/24\nkombin-prod-kombin-api-1 172.30.20.130/24\n' > "$F/netc"
fn2 kombin_net_settings check_caddy_ip > /dev/null
check "caddy IP dogru: gecer" 0 $?
printf 'kombin-prod-kombin-api-1 172.30.20.130/24\n' > "$F/netc"
fn2 kombin_net_settings check_caddy_ip > /dev/null
check "caddy aga bagli degil: kod 4" 4 $?
printf 'tomodachi-prod-caddy-1 172.30.20.11/24\n' > "$F/netc"
fn2 kombin_net_settings check_caddy_ip > /dev/null
check "caddy IP farkli (TRUST_PROXY yanlis olurdu): kod 4" 4 $?
printf 'KOMBIN_CADDY_IP=172.30.20.200\n' > "$T/app/.env"
fn kombin_net_settings > /dev/null
check "KOMBIN_CADDY_IP ip_range icinde: kod 4" 4 $?
printf 'KOMBIN_POSTGRES_PASSWORD=x\n' > "$T/app/.env"

# 6) Sabit dosyalar ------------------------------------------------------------------------------
echo x > "$T/sabit" && chown root:root "$T/sabit" && chmod 644 "$T/sabit"
fn check_fixed_file "$T/sabit" > /dev/null
check "sabit dosya root 644 gecer" 0 $?
chmod 664 "$T/sabit"
fn check_fixed_file "$T/sabit" > /dev/null
check "grup yazabilir sabit dosya kod 4" 4 $?
ln -sf "$T/sabit" "$T/bag"
fn check_fixed_file "$T/bag" > /dev/null
check "sembolik baglanti kod 4" 4 $?

# 7) Eski imaj temizliği -------------------------------------------------------------------------
reset
for v in 000000000001 000000000002 000000000003 000000000004 000000000005; do
  printf 'kombin-api:%s sha256:a%s\nkombin-migrate:%s sha256:m%s\n' "$v" "$v" "$v" "$v" >> "$F/tags"
done
printf 'tomodachi-api:000000000001 sha256:t\npostgres:16-alpine sha256:pg\n' >> "$F/tags"
printf '000000000005\n' > "$T/state/current"
printf '000000000002\n' > "$T/state/previous"
printf 't 000000000001 basarili\nt 000000000002 basarili\nt 000000000003 basarisiz\nt 000000000004 basarili\nt 000000000005 basarili\n' > "$T/state/history"
fn prune_releases > /dev/null
check "temizlik: current, previous ve son basarili 3 surum kalir" \
  "000000000002 000000000004 000000000005" \
  "$(sed -n 's/^kombin-api:\([0-9a-f]*\) .*/\1/p' "$F/tags" | sort | tr '\n' ' ' | sed 's/ $//')"
check "temizlik: tomodachi ve diger imajlara dokunulmaz" 2 "$(grep -cE '^(tomodachi-api|postgres):' "$F/tags")"
rm -f "$T/state/current" "$T/state/previous" "$T/state/history"

# 7b) Sunucu komutu konteyneri (`kdc run`) çalışırken api/worker doğru bulunur -----------------------
reset
echo asilapi > "$F/ps"
echo tekseferlik > "$F/oneoff"
check "container_of: tek seferlik run konteyneri secilmez" asilapi "$(fn container_of kombin-api)"

# 8) Yasak komutlar (mimari 3.7: Kombin başka projelere dokunmaz) --------------------------------
grep -v '^[[:space:]]*#' "$S" | grep -Eq 'docker (image|system|volume|network|builder) prune|compose[^|]* down|network rm'
check "betikte prune/down/network rm yok (yorumlar haric)" 1 $?
# Sahte docker gerçekten çağrıldı mı (testler boşuna geçmesin): yukarıdaki bölümler en az bir kez çağırdı.
[[ -s $F/calls ]]
check "sahte docker kullanildi" 0 $?

echo "SONUC: $pass gecti, $fail kaldi"
((fail == 0))
