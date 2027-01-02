#!/usr/bin/env bash
# Giydirio (kombin) SUNUCU kurulumu ve bakımı (root ile; tekrar çalıştırılabilir). Sahibi: devops.
# Kaynak: docs/kombin/architecture.md 3.1 (kurulum sırası adım 2), 3.4, 3.7; adım adım:
# docs/kombin/deploy.md "Sunucu kurulumu". KULLANICI ONAYIYLA çalıştırılır (Actions ÇALIŞTIRMAZ).
#
#   sudo bash kombin-server-setup.sh --pubkey kombin-deploy.pub [--domain <kombin-alan-adi>] \
#        [--support-email <adres>] [--src <kombin/infra klasörü>]
#
# --src verilmezse bu betiğin bulunduğu klasörün bir üstü (kombin deposundaki infra/) kullanılır.
#
# Ne yapar:
#   1. Önkoşullar: Docker + Compose, flock, rsync, python3, curl (eksik rsync/python3 apt ile kurulur).
#      Tomodachi'nin `kombin_ingress` ağı yoksa UYARIR (kurulum sırası adım 1 önce; mimari 3.1).
#   2. `kombin-deploy` sistem kullanıcısı (şifresiz, docker/sudo grubunda DEĞİL). Tomodachi'nin
#      `tomodachi-deploy` kullanıcısından ve anahtarından AYRIDIR.
#   3. authorized_keys (root'a ait), TEK anahtar:
#        restrict,command="/usr/bin/sudo -n /usr/local/sbin/kombin-deploy --ssh \"$SSH_ORIGINAL_COMMAND\"" ssh-ed25519 ...
#   4. Sabit dosyalar (root sahipli; mimari 3.7 madde 1): /usr/local/sbin/{kombin-deploy, kombin-backup,
#      kombin-restore, kdc} (755), /opt/kombin/docker-compose.prod.yml (644). Değişen dosyanın eski ve
#      yeni sha256'sı yazılır. /etc/sudoers.d/kombin-deploy: yalnız `kombin-deploy --ssh *` (visudo).
#   5. Klasörler: /opt/kombin (755), /var/lib/kombin-deploy, /var/log/kombin-deploy (750),
#      /var/backups/kombin (700).
#   6. /opt/kombin/.env YOKSA ve --domain verildiyse üretir (root, 600): veritabanı şifresi, üç HMAC
#      anahtarı ve panel anahtarı `openssl rand` ile; e-posta `disabled` (Brevo anahtarı sonra elle).
#      Var olan .env'in üzerine ASLA yazılmaz; yalnız zorunlu satırların VARLIĞI denetlenir.
#      Hiçbir değer ekrana yazılmaz, yalnız ad ve uzunluk.
#   7. systemd: kombin-backup.{service,timer}, kombin-backup-failed.service (OnFailure: durum dosyası
#      /var/lib/kombin-backup/durum), kombin-backup-prune.{service,timer}. Zamanlayıcılar
#      yalnız kombin-postgres çalışıyorsa (ilk yayından sonra) etkinleştirilir; yoksa komut yazılır.
#   8. sshd'nin bu kullanıcıya anahtarla girişe izin verdiğini denetler; sshd ayarını DEĞİŞTİRMEZ.
#   9. Son satır: sunucunun ED25519 host anahtarı (genel anahtar; gizli değil):  HOSTKEY ssh-ed25519 AAAA...
#
# DOKUNMADIKLARI: Tomodachi (/opt/tomodachi, .env'i, konteynerleri, Caddy bloğu), Docker ayarı, güvenlik
# duvarı, sshd ayarı, çalışan Kombin konteynerleri (compose dosyası değişse bile `up` yapılmaz; değişiklik
# bir sonraki yayında veya `sudo kdc up -d` ile uygulanır).

set -Eeuo pipefail
umask 022
export LC_ALL=C.UTF-8
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

readonly DEPLOY_USER=kombin-deploy
readonly DEPLOY_HOME=/var/lib/kombin-deploy-home
readonly DEPLOY_GECOS='Giydirio (kombin) otomatik yayin'
readonly SBIN=/usr/local/sbin
readonly SUDOERS_FILE=/etc/sudoers.d/kombin-deploy
readonly APP_DIR=/opt/kombin
readonly STATE_DIR=/var/lib/kombin-deploy
readonly LOG_DIR=/var/log/kombin-deploy
readonly BACKUP_DIR=/var/backups/kombin
readonly UNIT_DIR=/etc/systemd/system
readonly KOMBIN_NET=kombin_ingress

say() { printf '%s\n' "$*"; }
ok() { printf 'TAMAM: %s\n' "$*"; }
warn() { printf 'UYARI: %s\n' "$*"; }
die() {
  printf 'DUR: %s\n' "$*" >&2
  exit 1
}

PUBKEY_FILE=''
SRC=''
DOMAIN=''
SUPPORT_EMAIL=''
while (($#)); do
  case $1 in
    --pubkey) PUBKEY_FILE=${2:-}; shift 2 ;;
    --src) SRC=${2:-}; shift 2 ;;
    --domain) DOMAIN=${2:-}; shift 2 ;;
    --support-email) SUPPORT_EMAIL=${2:-}; shift 2 ;;
    -h | --help) sed -n '2,/^$/p' "$0"; exit 0 ;;
    *) die "bilinmeyen argüman: $1" ;;
  esac
done

[[ $EUID -eq 0 ]] || die "root olarak çalıştırılmalı (sudo bash $0 ...)"
[[ -n $PUBKEY_FILE && -r $PUBKEY_FILE ]] || die "--pubkey <dosya> gerekli (Kombin GitHub Actions'ının genel anahtarı)"
if [[ -z $SRC ]]; then SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"; fi
SRC=$(cd "$SRC" && pwd) || die "--src klasörü yok"
DOMAIN=${DOMAIN,,}
if [[ -n $DOMAIN && ! $DOMAIN =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$ ]]; then
  die "--domain geçersiz: $DOMAIN (yalnız alan adı, şema/yol yok)"
fi
if [[ -n $SUPPORT_EMAIL && ! $SUPPORT_EMAIL =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; then
  die "--support-email geçersiz"
fi

declare -A FILES=(
  [deploy/kombin-deploy.sh]="$SBIN/kombin-deploy"
  [deploy/kdc]="$SBIN/kdc"
  [backup/kombin-backup.sh]="$SBIN/kombin-backup"
  [backup/kombin-restore.sh]="$SBIN/kombin-restore"
)
readonly UNITS=(kombin-backup.service kombin-backup-failed.service kombin-backup.timer kombin-backup-prune.service kombin-backup-prune.timer)
for f in "${!FILES[@]}" docker-compose.prod.yml; do
  [[ -f $SRC/$f && ! -L $SRC/$f ]] || die "kaynak dosya yok: $SRC/$f"
done
for u in "${UNITS[@]}"; do [[ -f $SRC/backup/$u ]] || die "kaynak dosya yok: $SRC/backup/$u"; done

# --- 1. Önkoşullar --------------------------------------------------------------------------------
say "== 1/9 Önkoşullar"
command -v docker > /dev/null 2>&1 || die "Docker kurulu değil (Tomodachi Kurulum günü Adım 3)"
docker compose version > /dev/null 2>&1 || die "docker compose eklentisi yok"
for c in flock sudo visudo ssh-keygen sshd sha256sum tar gzip openssl stat install systemctl; do
  command -v "$c" > /dev/null 2>&1 || die "'$c' bulunamadı"
done
need=()
command -v rsync > /dev/null 2>&1 || need+=(rsync)
command -v python3 > /dev/null 2>&1 || need+=(python3)
command -v curl > /dev/null 2>&1 || need+=(curl)
if ((${#need[@]})); then
  say "eksik paketler kuruluyor: ${need[*]}"
  DEBIAN_FRONTEND=noninteractive apt-get install -y "${need[@]}" > /dev/null || {
    apt-get update > /dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y "${need[@]}" > /dev/null
  } || die "paketler kurulamadı: ${need[*]}"
fi
[[ -r /etc/ssh/ssh_host_ed25519_key.pub ]] || die "sunucunun ED25519 host anahtarı yok"
if docker network inspect "$KOMBIN_NET" > /dev/null 2>&1; then
  ok "$KOMBIN_NET ağı var (Tomodachi değişiklik yayını yapılmış)"
else
  warn "$KOMBIN_NET ağı yok: önce Tomodachi değişiklik yayını (docs/deploy.md 'Giydirio (kombin) ortak parçaları'). Kurulum sürer, ama ilk Kombin yayını Caddy ağa bağlanmadan kod 4 ile durur."
fi
ok "docker $(docker version --format '{{.Server.Version}}' 2> /dev/null || echo '?'), compose $(docker compose version --short 2> /dev/null || echo '?')"

# --- 2. Genel anahtar ----------------------------------------------------------------------------
say "== 2/9 Genel anahtar"
mapfile -t key_lines < <(grep -v '^[[:space:]]*$' "$PUBKEY_FILE" | tr -d '\r')
[[ ${#key_lines[@]} -eq 1 ]] || die "genel anahtar dosyasında tam 1 satır olmalı"
read -r key_type key_body _ <<< "${key_lines[0]}"
[[ $key_type == ssh-ed25519 && $key_body =~ ^[A-Za-z0-9+/]+=*$ ]] || die "yalnız ssh-ed25519 genel anahtarı kabul edilir"
key_line="$key_type $key_body kombin-github-actions"
key_fp=$(ssh-keygen -lf - <<< "$key_line" 2> /dev/null | awk '{print $2}') || true
[[ -n $key_fp ]] || die "genel anahtar okunamadı"
if [[ -r /var/lib/tomodachi-deploy/.ssh/authorized_keys ]] &&
  grep -qF "$key_body" /var/lib/tomodachi-deploy/.ssh/authorized_keys; then
  die "bu anahtar Tomodachi'nin yayın anahtarıyla AYNI; Kombin için ayrı anahtar üret (mimari 3.7)"
fi
ok "anahtar parmak izi $key_fp"

# --- 3. Kullanıcı ---------------------------------------------------------------------------------
say "== 3/9 Kullanıcı $DEPLOY_USER"
if id "$DEPLOY_USER" > /dev/null 2>&1; then
  [[ $(getent passwd "$DEPLOY_USER" | cut -d: -f5) == "$DEPLOY_GECOS" ]] ||
    die "'$DEPLOY_USER' kullanıcısı zaten var ve bu betikle oluşturulmamış; dokunulmadı"
  say "kullanıcı zaten var (bu betikle oluşturulmuş)"
else
  useradd --system --home-dir "$DEPLOY_HOME" --no-create-home --shell /bin/sh \
    --comment "$DEPLOY_GECOS" --user-group "$DEPLOY_USER"
  say "kullanıcı oluşturuldu"
fi
usermod -p '*' "$DEPLOY_USER"
usermod -s /bin/sh "$DEPLOY_USER"
if id -nG "$DEPLOY_USER" | tr ' ' '\n' | grep -qxE 'docker|sudo|adm|lxd|root'; then
  die "'$DEPLOY_USER' docker/sudo/adm/lxd grubunda; bu beklenmiyor, elle bakılmalı"
fi
install -d -o root -g root -m 755 "$DEPLOY_HOME" "$DEPLOY_HOME/.ssh"
ok "kullanıcı hazır (şifre yok, docker grubunda değil)"

# --- 4. authorized_keys --------------------------------------------------------------------------
say "== 4/9 authorized_keys (zorunlu komut)"
tmp_ak=$(mktemp "$DEPLOY_HOME/.ssh/.ak.XXXXXX")
# shellcheck disable=SC2016
printf '%s %s\n' \
  'restrict,command="/usr/bin/sudo -n /usr/local/sbin/kombin-deploy --ssh \"$SSH_ORIGINAL_COMMAND\""' \
  "$key_line" > "$tmp_ak"
chown root:root "$tmp_ak"
chmod 644 "$tmp_ak"
mv -f "$tmp_ak" "$DEPLOY_HOME/.ssh/authorized_keys"
ok "authorized_keys yazıldı (tek anahtar; varsa eskisi değişti)"

# --- 5. Sabit dosyalar ve sudoers -----------------------------------------------------------------
say "== 5/9 Sabit dosyalar (root sahipli) ve sudo kuralı"
# $1 = kaynak, $2 = hedef, $3 = izin. CRLF temizlenir; betikler `bash -n` ile denetlenir.
install_fixed() {
  local src=$1 dst=$2 mode=$3 tmp old new
  tmp=$(mktemp)
  tr -d '\r' < "$src" > "$tmp"
  if [[ $mode == 755 ]]; then bash -n "$tmp" || { rm -f "$tmp"; die "sözdizimi hatası: $src"; }; fi
  new=$(sha256sum "$tmp" | cut -c1-12)
  old=$( [[ -f $dst ]] && sha256sum "$dst" | cut -c1-12 || echo yok)
  install -o root -g root -m "$mode" "$tmp" "$dst"
  rm -f "$tmp"
  if [[ $old == "$new" ]]; then say "  aynı   $dst ($new)"; else say "  KURULDU $dst ($old -> $new)"; fi
}
for f in "${!FILES[@]}"; do install_fixed "$SRC/$f" "${FILES[$f]}" 755; done
install -d -o root -g root -m 755 "$APP_DIR"
install_fixed "$SRC/docker-compose.prod.yml" "$APP_DIR/docker-compose.prod.yml" 644
sudo_ver=$(sudo --version 2> /dev/null | head -n 1) || true
tmp_sd=$(mktemp)
cat > "$tmp_sd" << EOF
# Giydirio (kombin) otomatik yayın (kombin/infra/deploy/kombin-server-setup.sh). Yalnız yayın betiği,
# yalnız --ssh ile. Betik gelen komutu kendisi doğrular (deploy <12 hex> | rollback | status).
$DEPLOY_USER ALL=(root) NOPASSWD: $SBIN/kombin-deploy --ssh *
EOF
if ! sd_err=$(visudo -c -q -f "$tmp_sd" 2>&1); then
  rm -f "$tmp_sd"
  die "sudoers kuralı geçersiz (${sudo_ver:-?}): ${sd_err//$'\n'/ | }"
fi
install -o root -g root -m 440 "$tmp_sd" "$SUDOERS_FILE"
rm -f "$tmp_sd"
if ! sd_err=$(visudo -c -q 2>&1); then
  rm -f "$SUDOERS_FILE"
  die "sudoers yapılandırması bütün olarak geçersiz; $SUDOERS_FILE geri alındı: ${sd_err//$'\n'/ | }"
fi
sudo -u "$DEPLOY_USER" -H sudo -n -l "$SBIN/kombin-deploy" --ssh status > /dev/null 2>&1 ||
  die "sudo kuralı çalışmıyor: '$DEPLOY_USER' yayın betiğini --ssh ile çalıştıramıyor"
if sudo -u "$DEPLOY_USER" -H sudo -n -l /usr/bin/id > /dev/null 2>&1; then
  die "sudo kuralı fazla geniş: '$DEPLOY_USER' başka komutları da çalıştırabiliyor; /etc/sudoers.d elle incelenmeli"
fi
ok "sabit dosyalar kuruldu, sudo kuralı çalışıyor (${sudo_ver:-?})"

# --- 6. Klasörler --------------------------------------------------------------------------------
say "== 6/9 Klasörler"
install -d -o root -g root -m 750 "$STATE_DIR" "$LOG_DIR"
install -d -o root -g root -m 700 "$BACKUP_DIR"
install -d -o root -g root -m 755 /var/lib/kombin-backup
ok "$APP_DIR, $STATE_DIR, $LOG_DIR, $BACKUP_DIR"

# --- 7. .env -------------------------------------------------------------------------------------
say "== 7/9 .env ($APP_DIR/.env)"
readonly REQUIRED_KEYS=(KOMBIN_POSTGRES_PASSWORD KOMBIN_DOMAIN KOMBIN_IP_HMAC_KEY KOMBIN_CODE_HMAC_KEY
  KOMBIN_EMAIL_BLOCK_HMAC_KEY KOMBIN_EMAIL_TRANSPORT)
b64() { openssl rand -base64 48 | tr -d '\n'; }
if [[ -f $APP_DIR/.env ]]; then
  say ".env zaten var; üzerine yazılmadı"
elif [[ -n $DOMAIN ]]; then
  (
    set -o noclobber
    umask 077
    cat > "$APP_DIR/.env" << EOF
# Giydirio (kombin) sunucu ortamı. kombin-server-setup.sh üretti. GİZLİ: root 600, repoya/loga yazılmaz.
# Açıklamalar: kombin/infra/env.prod.example + kombin/env.example. KOMBIN_VERSION buraya YAZILMAZ.
KOMBIN_POSTGRES_PASSWORD=$(openssl rand -hex 32)
KOMBIN_DOMAIN=$DOMAIN
LOG_LEVEL=info
KOMBIN_IP_HMAC_KEY=$(b64)
KOMBIN_CODE_HMAC_KEY=$(b64)
KOMBIN_EMAIL_BLOCK_HMAC_KEY=$(b64)
KOMBIN_PANEL_KEY=$(openssl rand -hex 32)
KOMBIN_SUPPORT_EMAIL=$SUPPORT_EMAIL
# brevo olunca KOMBIN_BREVO_API_KEY zorunlu (alan adı + SPF/DKIM sonrası; docs/kombin/deploy.md).
KOMBIN_EMAIL_TRANSPORT=disabled
KOMBIN_BREVO_API_KEY=
KOMBIN_EMAIL_FROM=
KOMBIN_EMAIL_DAILY_LIMIT=300
KOMBIN_EMAIL_DAY_TZ=UTC
KOMBIN_MEDIA_QUOTA_BYTES=23622320128
KOMBIN_MIN_FREE_PERCENT=10
KOMBIN_WEATHER_UPSTREAM_PER_SEC=10
KOMBIN_WEATHER_UPSTREAM_PER_MIN=300
KOMBIN_WEATHER_CONTACT=
KOMBIN_MIN_APP_VERSION=0.0.0
# kombin_ingress (Tomodachi .env ile AYNI; ikisinde de yoksa varsayılanlar):
# KOMBIN_INGRESS_SUBNET=172.30.20.0/24
# KOMBIN_INGRESS_IP_RANGE=172.30.20.128/25
# KOMBIN_CADDY_IP=172.30.20.10
EOF
  ) || die ".env yazılamadı"
  chown root:root "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
  say ".env oluşturuldu"
else
  warn ".env yok ve --domain verilmedi; ilk yayından önce --domain ile yeniden çalıştır"
fi
if [[ -f $APP_DIR/.env ]]; then
  chown root:root "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
  missing=()
  for k in "${REQUIRED_KEYS[@]}"; do
    grep -Eq "^[[:space:]]*$k=.+" "$APP_DIR/.env" || missing+=("$k")
  done
  grep -Eq '^[[:space:]]*(export[[:space:]]+)?KOMBIN_VERSION[[:space:]]*=' "$APP_DIR/.env" &&
    warn ".env'de KOMBIN_VERSION satırı var; yayın betiği durur, silinmeli"
  grep -Eq '^[[:space:]]*KOMBIN_SUPPORT_EMAIL=.+' "$APP_DIR/.env" ||
    warn "KOMBIN_SUPPORT_EMAIL boş: API sağlık ucu 503 döner, ilk yayın sağlıksız biter (mimari 4.6)"
  ((${#missing[@]} == 0)) || warn "zorunlu satır boş/eksik: ${missing[*]}"
  # Yalnız adlar ve uzunluklar (değer yazdırılmaz).
  say "izin: $(stat -c '%a %U' "$APP_DIR/.env") | $(awk -F= '/^[A-Z_]+=/{printf "%s=%d ", $1, length(substr($0, index($0, "=") + 1))}' "$APP_DIR/.env")"
fi

# --- 8. systemd (yedek) --------------------------------------------------------------------------
say "== 8/9 systemd yedek zamanlayıcıları"
for u in "${UNITS[@]}"; do install_fixed "$SRC/backup/$u" "$UNIT_DIR/$u" 644; done
systemctl daemon-reload
# oneoff=False: yalnız tek seferlik `kdc run` konteyneri varken zamanlayıcılar açılmasın.
pg_running=$(docker ps -q --filter label=com.docker.compose.project=kombin-prod \
  --filter label=com.docker.compose.service=kombin-postgres \
  --filter label=com.docker.compose.oneoff=False 2> /dev/null || true)
if [[ -n $pg_running ]]; then
  systemctl enable --now kombin-backup.timer kombin-backup-prune.timer > /dev/null
  ok "zamanlayıcılar etkin: $(systemctl list-timers --no-pager 'kombin-*' 2> /dev/null | grep -c kombin || true) adet"
else
  say "kombin-postgres henüz çalışmıyor: zamanlayıcılar İLK YAYINDAN SONRA açılır:"
  say "  sudo systemctl enable --now kombin-backup.timer kombin-backup-prune.timer"
fi

# --- 9. sshd denetimi ----------------------------------------------------------------------------
say "== 9/9 sshd denetimi (ayar değiştirilmez)"
sshd_cfg=$(sshd -T -C "user=$DEPLOY_USER,host=github-actions,addr=192.0.2.1" 2> /dev/null || true)
if [[ -z $sshd_cfg ]]; then
  warn "sshd -T okunamadı; denetim atlandı"
else
  grep -qx 'pubkeyauthentication yes' <<< "$sshd_cfg" || die "sshd anahtarla girişe izin vermiyor (PubkeyAuthentication)"
  if grep -qE '^(allowusers|allowgroups|denyusers) ' <<< "$sshd_cfg"; then
    warn "sshd'de AllowUsers/AllowGroups/DenyUsers var; '$DEPLOY_USER' giremeyebilir (bu betik değiştirmez)"
  fi
  ok "sshd anahtarla girişe izin veriyor"
fi

say ""
"$SBIN/kombin-deploy" status || true
say ""
say "KURULUM TAMAM"
say "Sunucu host anahtarı parmak izi: $(ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | awk '{print $2}')"
read -r hk_type hk_body _ < /etc/ssh/ssh_host_ed25519_key.pub
say "HOSTKEY $hk_type $hk_body"
