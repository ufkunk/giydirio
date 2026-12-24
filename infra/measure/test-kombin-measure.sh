#!/usr/bin/env bash
# kombin-measure.sh denemesi (sahte docker, curl ve vmstat ile; gerçek Docker ve ağ GEREKMEZ). Sahibi: devops.
# Yalnız atılabilir bir konteynerde root olarak koşulur; ~35 sn sürer. Kombin deposunun kökünde:
#   docker run --rm --network none -v "${PWD}/infra://infra:ro" debian:bookworm-slim bash //infra/measure/test-kombin-measure.sh
# Beklenen son satır: "SONUC: 9 gecti, 0 kaldi".
set -uo pipefail
pass=0
fail=0
check() { # ad beklenen-desen metin
  if grep -qE -- "$2" <<< "$3"; then
    echo "GECTI  $1"
    pass=$((pass + 1))
  else
    echo "KALDI  $1 (beklenen /$2/)"
    fail=$((fail + 1))
  fi
}
[[ -f /.dockerenv && $EUID -eq 0 ]] || {
  echo "Yalnız atılabilir bir konteynerde root olarak koşulur (başlıktaki komut)."
  exit 2
}

B=$(mktemp -d)
cat > "$B/docker" << 'EOF'
#!/bin/bash
echo "$*" >> /tmp/olcum-docker-calls
case $1 in
  ps)
    if [[ $* == *no-trunc* ]]; then printf 'aaa111 kombin-prod-kombin-api-1\nbbb222 tomodachi-prod-api-1\n'
    else printf 'aaa111\nbbb222\n'; fi ;;
  inspect)
    # İkinci çağrıda (bitiş) Tomodachi api'si bir kez yeniden başlamış görünür.
    n=$(grep -c '^inspect' /tmp/olcum-docker-calls)
    r=0; ((n > 1)) && r=1
    printf '/kombin-prod-kombin-api-1\tfalse\t0\t335544320\n/tomodachi-prod-api-1\tfalse\t%s\t1073741824\n' "$r" ;;
  stats)
    printf 'kombin-prod-kombin-api-1\t200MiB / 320MiB\t3.5%%\ntomodachi-prod-api-1\t0.5GiB / 1GiB\t10.0%%\n' ;;
  version) echo 28.0.0 ;;
  *) exit 1 ;;
esac
EOF
cat > "$B/curl" << 'EOF'
#!/bin/bash
printf '200\t0.120'
EOF
cat > "$B/vmstat" << 'EOF'
#!/bin/bash
echo 'procs -----------memory---------- ---swap-- -----io---- -system-- ------cpu-----'
echo ' r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st'
for s in 0 0 5 5 0 0; do echo " 1  0      0 100000  1000 200000   $s    0     0     0  100  200  5  1 94  0  0"; done
EOF
chmod 755 "$B"/*
mkdir -p /usr/local/sbin
cp "$B"/* /usr/local/sbin/

O=/tmp/olcum-out
out=$(bash /infra/measure/kombin-measure.sh --label deneme --domain ornek.example.com --duration 30 --out "$O" 2>&1)
rc=$?
echo "$out" | sed 's/^/    /'
check "cikis 0" '^' "$([[ $rc == 0 ]] && echo ok)"
check "stats.tsv MiB'e cevrildi (0.5GiB -> 512)" $'tomodachi-prod-api-1\t512.0\t1024.0' "$(cat "$O/stats.tsv")"
check "health.tsv 200" $'\t200\t0.120' "$(cat "$O/health.tsv")"
check "ozet: yeniden baslayan Tomodachi yakalandi" 'DEGISTI tomodachi-prod-api-1: OOMKilled false->false, RestartCount 0->1' "$out"
check "ozet: si/so 10 sn" 'en uzun sure: 10 sn' "$out"
check "ozet: p95 120 ms" 'p95 120 ms' "$out"
check "ozet: Kombin stats tepe 200" 'kombin-prod-kombin-api-1: docker stats en yuksek 200 MiB' "$out"
check "ozet: Kombin toplam 200" '^  200 MiB' "$out"
check "klasor 700" '^700$' "$(stat -c %a "$O")"
echo "SONUC: $pass gecti, $fail kaldi"
((fail == 0))
