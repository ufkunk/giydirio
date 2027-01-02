#!/usr/bin/env bash
# kombin-server-setup.sh denemesi: gerçek useradd/sudo/visudo/sshd ile, sahte docker ve systemctl ile.
# Sahibi: devops. Yalnız atılabilir bir konteynerde root olarak koşulur (paket kurar, kullanıcı ekler).
# Kombin deposunun kökünde (PowerShell veya Git Bash):
#   docker run --rm -v "${PWD}/infra://infra:ro" ubuntu:24.04 bash //infra/deploy/test-kombin-server-setup.sh
# (ubuntu:26.04 ile sudo-rs denenir.) Beklenen son satır: "SONUC: 30 gecti, 0 kaldi".
set -uo pipefail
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

export DEBIAN_FRONTEND=noninteractive
if ! { apt-get update -qq > /dev/null && apt-get install -y -qq --no-install-recommends \
  sudo openssh-server openssl rsync python3 curl ca-certificates > /dev/null; }; then
  echo "paketler kurulamadı (ağ gerekli)"
  exit 2
fi
mkdir -p /run/sshd
[[ -f /etc/ssh/ssh_host_ed25519_key.pub ]] || ssh-keygen -A > /dev/null
echo "sudo: $(sudo --version | head -n 1)"

# Sahte docker ve systemctl (/usr/local/bin, betiğin PATH'inde /usr/bin'den önce).
cat > /usr/local/bin/docker << 'EOF'
#!/bin/bash
echo "$*" >> /tmp/docker-calls
case "$1 $2" in
  'compose version') [[ ${3:-} == --short ]] && echo 2.99.0; exit 0 ;;
  'version --format') echo 28.0.0; exit 0 ;;
  'network inspect') exit 1 ;;
esac
if [[ $1 == ps ]]; then
  # /tmp/pg-tekseferlik: tek seferlik `run` konteyneri, yalnız oneoff=False süzgeciyle elenir.
  if [[ -f /tmp/pg-tekseferlik && $* != *'label=com.docker.compose.oneoff=False'* ]]; then echo tekseferlik; fi
  if [[ -f /tmp/pg-calisiyor ]]; then echo gercek; fi
  exit 0
fi
exit 1
EOF
cat > /usr/local/bin/systemctl << 'EOF'
#!/bin/bash
echo "$*" >> /tmp/systemctl-calls
exit 0
EOF
chmod 755 /usr/local/bin/docker /usr/local/bin/systemctl

S=/infra/deploy/kombin-server-setup.sh
ssh-keygen -q -t ed25519 -N '' -C deneme -f /tmp/k > /dev/null
out=$(bash "$S" --pubkey /tmp/k.pub --domain Kombin.Example.com --support-email destek@kombin.example.com 2>&1)
rc=$?
check "ilk kurulum cikis 0" 0 "$rc"
[[ $rc == 0 ]] || printf '%s\n' "$out" | tail -n 15

check "kullanici var" 0 "$(id kombin-deploy > /dev/null 2>&1; echo $?)"
check "kullanici docker grubunda degil" 1 "$(id -nG kombin-deploy | grep -qw docker; echo $?)"
ak=/var/lib/kombin-deploy-home/.ssh/authorized_keys
check "authorized_keys root 644" "644 root" "$(stat -c '%a %U' "$ak")"
# shellcheck disable=SC2016
grep -q '^restrict,command="/usr/bin/sudo -n /usr/local/sbin/kombin-deploy --ssh \\"\$SSH_ORIGINAL_COMMAND\\"" ssh-ed25519 ' "$ak"
check "authorized_keys zorunlu komut + restrict" 0 $?
for f in kombin-deploy kombin-backup kombin-restore kdc; do
  check "/usr/local/sbin/$f root 755" "755 root" "$(stat -c '%a %U' /usr/local/sbin/$f 2> /dev/null)"
done
check "compose root 644" "644 root" "$(stat -c '%a %U' /opt/kombin/docker-compose.prod.yml)"
check "yedek klasoru 700" "700" "$(stat -c '%a' /var/backups/kombin)"
check "sudoers 440" "440" "$(stat -c '%a' /etc/sudoers.d/kombin-deploy)"

check ".env root 600" "600 root" "$(stat -c '%a %U' /opt/kombin/.env)"
check ".env alan adi kucuk harf" 1 "$(grep -c '^KOMBIN_DOMAIN=kombin.example.com$' /opt/kombin/.env)"
check ".env postgres sifresi 64 hex" 1 "$(grep -cE '^KOMBIN_POSTGRES_PASSWORD=[0-9a-f]{64}$' /opt/kombin/.env)"
check ".env uc HMAC anahtari farkli" 3 "$(grep -E '^KOMBIN_(IP|CODE|EMAIL_BLOCK)_HMAC_KEY=' /opt/kombin/.env | cut -d= -f2- | sort -u | wc -l)"
check ".env KOMBIN_VERSION yok" 0 "$(grep -c '^KOMBIN_VERSION' /opt/kombin/.env)"
pw=$(sed -n 's/^KOMBIN_POSTGRES_PASSWORD=//p' /opt/kombin/.env)
check "sifre ciktiya yazilmaz" 1 "$(grep -qF "$pw" <<< "$out"; echo $?)"
check "HOSTKEY satiri" 1 "$(grep -c '^HOSTKEY ssh-ed25519 ' <<< "$out")"
check "zamanlayicilar postgres yokken acilmaz" 1 "$(grep -q 'enable' /tmp/systemctl-calls; echo $?)"

# Yetki: yalnız yayın betiği, yalnız --ssh.
sudo -u kombin-deploy sudo -n /usr/local/sbin/kombin-deploy --ssh status > /dev/null 2>&1
check "kombin-deploy --ssh status sudo ile calisir" 0 $?
sudo -u kombin-deploy sudo -n /usr/local/sbin/kombin-deploy --ssh 'rm -rf /' > /dev/null 2>&1
check "izinsiz SSH komutu kod 2" 2 $?
sudo -u kombin-deploy sudo -n /usr/bin/id > /dev/null 2>&1
check "baska komut sudo ile calismaz" 1 $?
/usr/local/sbin/kdc ps > /dev/null 2>&1
check "kdc release.env yokken kod 2" 2 $?

# Tekrar çalıştırma: .env'e dokunulmaz.
sum=$(sha256sum /opt/kombin/.env)
out=$(bash "$S" --pubkey /tmp/k.pub --domain baska.example.com 2>&1)
check "ikinci kurulum cikis 0" 0 $?
check "ikinci kurulumda .env ayni" "$sum" "$(sha256sum /opt/kombin/.env)"

# Zamanlayıcılar yalnız GERÇEK kombin-postgres çalışırken açılır (tek seferlik `run` konteyneri sayılmaz).
: > /tmp/pg-tekseferlik
: > /tmp/systemctl-calls
bash "$S" --pubkey /tmp/k.pub > /dev/null 2>&1
check "yalniz tek seferlik konteyner varken zamanlayici acilmaz" "0 1" "$? $(grep -q 'enable' /tmp/systemctl-calls; echo $?)"
: > /tmp/pg-calisiyor
bash "$S" --pubkey /tmp/k.pub > /dev/null 2>&1
check "gercek postgres calisirken zamanlayicilar acilir" "0 0" "$? $(grep -q 'enable --now kombin-backup.timer' /tmp/systemctl-calls; echo $?)"
rm -f /tmp/pg-tekseferlik /tmp/pg-calisiyor

# Tomodachi'nin anahtarıyla aynı anahtar reddedilir.
mkdir -p /var/lib/tomodachi-deploy/.ssh
printf 'restrict,command="x" %s\n' "$(cut -d' ' -f1-2 /tmp/k.pub)" > /var/lib/tomodachi-deploy/.ssh/authorized_keys
bash "$S" --pubkey /tmp/k.pub > /dev/null 2>&1
check "Tomodachi ile ayni anahtar reddedilir" 1 $?
rm -rf /var/lib/tomodachi-deploy

printf 'ssh-rsa AAAAB3Nza deneme\n' > /tmp/rsa.pub
bash "$S" --pubkey /tmp/rsa.pub > /dev/null 2>&1
check "ed25519 olmayan anahtar reddedilir" 1 $?

echo "SONUC: $pass gecti, $fail kaldi"
((fail == 0))
