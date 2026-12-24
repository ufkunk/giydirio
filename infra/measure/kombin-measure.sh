#!/usr/bin/env bash
# Giydirio (kombin) yayın öncesi sunucu bellek/yük ölçümü: VERİ TOPLAYICI. Sahibi: devops (Megumi Fushiguro).
# Kaynak: docs/kombin/architecture.md 3.3 "Yayın öncesi ölçüm" ve 6.7 madde 9; adım adım ve kabul
# ölçütleri: docs/kombin/deploy.md "Sunucu bellek/yük ölçümü".
#
# YALNIZ OKUR: hiçbir konteyneri başlatmaz, durdurmaz, ayarını değiştirmez; yük ÜRETMEZ (yük ayrı
# adımdır). Sunucuda KULLANICI ONAYIYLA, root olarak çalıştırılır; kurulmaz (geçici kopya yeterli).
#
#   sudo bash kombin-measure.sh --label taban --domain <tomodachi-alan-adi> [--duration 900] [--out DIR]
#
# Toplananlar (OUT klasörü, varsayılan /var/tmp/kombin-olcum/<UTC zaman>-<etiket>, root 700):
#   stats.tsv     her 5 sn: zaman, konteyner, bellek (MiB), sınır (MiB), CPU %   (docker stats)
#   free.tsv      her 5 sn: zaman, available MiB, swap kullanılan MiB              (/proc/meminfo)
#   vmstat.txt    `vmstat -n 5` (si/so sütunları)
#   health.tsv    her 1 sn: zaman, HTTP kodu, süre (sn)  Tomodachi /api/health, Caddy üzerinden
#   state-baslangic.tsv / state-bitis.tsv   konteyner, OOMKilled, RestartCount, bellek sınırı
#   peak.tsv      bitişte cgroup v2 memory.peak (konteyner başlangıcından beri tepe; MiB)
#   ozet.txt      kabul ölçütlerinin sayısal özeti (yorum deploy.md'de)
# Kişisel veri TOPLANMAZ (log okunmaz; yalnız sayılar ve konteyner adları).
#
# Çıkış: 0 toplandı (ölçütlerin sonucu ozet.txt'tedir), 2 kullanım hatası.

set -Eeuo pipefail
umask 077
export LC_ALL=C
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

LABEL=''
DOMAIN=''
DURATION=900
OUT=''
HEALTH_PATH=/api/health

die() {
  printf 'HATA: %s\n' "$*" >&2
  exit 2
}

while (($#)); do
  case $1 in
    --label) LABEL=${2:-}; shift 2 ;;
    --domain) DOMAIN=${2:-}; shift 2 ;;
    --duration) DURATION=${2:-}; shift 2 ;;
    --out) OUT=${2:-}; shift 2 ;;
    -h | --help) sed -n '2,/^$/p' "$0"; exit 0 ;;
    *) die "bilinmeyen argüman: $1 (--help)" ;;
  esac
done

[[ $LABEL =~ ^[a-z0-9-]{1,32}$ ]] || die "--label küçük harf/rakam/tire (ör. taban, kombin-acik, sonra10dk)"
[[ $DOMAIN =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ && $DOMAIN == *.* ]] || die "--domain Tomodachi alan adı olmalı"
[[ $DURATION =~ ^[0-9]+$ ]] && ((DURATION >= 30 && DURATION <= 7200)) || die "--duration 30..7200 sn"
[[ $EUID -eq 0 ]] || die "root olarak çalıştırılmalı"
for c in docker curl vmstat awk sort; do command -v "$c" > /dev/null 2>&1 || die "'$c' yok"; done

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT=${OUT:-/var/tmp/kombin-olcum/$STAMP-$LABEL}
[[ $OUT == /* ]] || die "--out mutlak yol olmalı"
install -d -m 700 "$OUT"

PIDS=()
cleanup() {
  local p
  for p in "${PIDS[@]}"; do kill "$p" 2> /dev/null || true; done
  wait 2> /dev/null || true
}
trap cleanup EXIT INT TERM

now() { date -u +%s; }

# Konteyner durumu: ad, OOMKilled, RestartCount, bellek sınırı (MiB; 0 = sınırsız).
container_state() {
  local ids
  ids=$(docker ps -q)
  [[ -n $ids ]] || return 0
  # shellcheck disable=SC2086
  docker inspect -f '{{.Name}}	{{.State.OOMKilled}}	{{.RestartCount}}	{{.HostConfig.Memory}}' $ids |
    awk -F '\t' '{ sub(/^\//, "", $1); printf "%s\t%s\t%s\t%d\n", $1, $2, $3, $4 / 1048576 }' | sort
}

meminfo() {
  awk '/^MemAvailable:/ { a = $2 } /^SwapTotal:/ { st = $2 } /^SwapFree:/ { sf = $2 }
       END { printf "%d\t%d\n", a / 1024, (st - sf) / 1024 }' /proc/meminfo
}

echo "olcum: $LABEL, $DURATION sn, klasor $OUT"
container_state > "$OUT/state-baslangic.tsv"
{
  echo "label=$LABEL"
  echo "start_utc=$STAMP"
  echo "duration_s=$DURATION"
  echo "kernel=$(uname -r)"
  echo "docker=$(docker version --format '{{.Server.Version}}' 2> /dev/null || echo '?')"
  echo "mem_total_mib=$(awk '/^MemTotal:/ { printf "%d", $2 / 1024 }' /proc/meminfo)"
} > "$OUT/bilgi.txt"

END=$(($(now) + DURATION))

# 1) docker stats (5 sn)
(
  while (($(now) < END)); do
    t=$(now)
    docker stats --no-stream --format '{{.Name}}	{{.MemUsage}}	{{.CPUPerc}}' 2> /dev/null |
      awk -F '\t' -v t="$t" '
        function mib(s,  n, u) {
          n = s + 0; u = s; gsub(/[0-9. ]/, "", u)
          if (u == "GiB") return n * 1024; if (u == "KiB" || u == "kB") return n / 1024
          if (u == "B") return n / 1048576; return n
        }
        { split($2, m, " / "); c = $3; sub(/%/, "", c)
          printf "%s\t%s\t%.1f\t%.1f\t%s\n", t, $1, mib(m[1]), mib(m[2]), c }' >> "$OUT/stats.tsv" || true
    sleep 5
  done
) &
PIDS+=($!)

# 2) available + swap (5 sn)
(
  while (($(now) < END)); do
    printf '%s\t%s\n' "$(now)" "$(meminfo)" >> "$OUT/free.tsv"
    sleep 5
  done
) &
PIDS+=($!)

# 3) vmstat (5 sn)
vmstat -n 5 $((DURATION / 5 + 1)) > "$OUT/vmstat.txt" 2>&1 &
PIDS+=($!)

# 4) Tomodachi sağlık isteği (1 sn), Caddy üzerinden (sertifika denetimi kapalı: yerel adres).
(
  while (($(now) < END)); do
    r=$(curl -sk -o /dev/null --max-time 5 -w '%{http_code}\t%{time_total}' \
      --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN$HEALTH_PATH" 2> /dev/null || printf '000\t5')
    printf '%s\t%s\n' "$(now)" "$r" >> "$OUT/health.tsv"
    sleep 1
  done
) &
PIDS+=($!)

sleep "$DURATION"
cleanup
PIDS=()

container_state > "$OUT/state-bitis.tsv"

# cgroup v2 memory.peak (çekirdek >= 5.19). Yoksa "yok".
: > "$OUT/peak.tsv"
while read -r id name; do
  [[ -n $id ]] || continue
  f=''
  for cand in "/sys/fs/cgroup/system.slice/docker-$id.scope/memory.peak" "/sys/fs/cgroup/docker/$id/memory.peak"; do
    [[ -r $cand ]] && f=$cand && break
  done
  if [[ -n $f ]]; then
    printf '%s\t%d\n' "${name#/}" "$(($(cat "$f") / 1048576))" >> "$OUT/peak.tsv"
  else
    printf '%s\tyok\n' "${name#/}" >> "$OUT/peak.tsv"
  fi
done < <(docker ps --no-trunc --format '{{.ID}} {{.Names}}')
sort -o "$OUT/peak.tsv" "$OUT/peak.tsv"

# --- Özet (docs/kombin/deploy.md kabul ölçütleri 1-6) ------------------------------------------
{
  echo "# $LABEL ($STAMP, $DURATION sn)"
  echo "## 1. OOM / yeniden başlama (başlangıç -> bitiş değişen konteynerler)"
  join -t $'\t' "$OUT/state-baslangic.tsv" "$OUT/state-bitis.tsv" |
    awk -F '\t' '$2 != $5 || $3 != $6 { printf "  DEGISTI %s: OOMKilled %s->%s, RestartCount %s->%s\n", $1, $2, $5, $3, $6; n++ }
                 END { if (!n) print "  degisiklik yok" }'
  awk -F '\t' 'NR == 1 { s0 = $3 } { if (min == "" || $2 < min) min = $2; s = $3; if ($3 > smax) smax = $3 }
    END { printf "## 2. available en dusuk: %d MiB (esik 300)\n## 3. swap: baslangic %d, en yuksek %d, artis %d MiB (esik +200)\n", min, s0, smax, smax - s0 }' "$OUT/free.tsv"
  # vmstat: si = 7., so = 8. sütun; 5 sn aralıkla ardışık sıfır olmayan en uzun süre.
  awk 'NR > 2 && $7 ~ /^[0-9]+$/ { if ($7 + $8 > 0) { run += 5; if (run > best) best = run } else run = 0 }
    END { printf "   si/so kesintisiz sifirdan buyuk en uzun sure: %d sn (esik 60)\n", best }' "$OUT/vmstat.txt"
  echo "## 4. Tomodachi saglik istekleri"
  awk -F '\t' '{ n++; if ($2 != 200) bad++; print $3 }' "$OUT/health.tsv" | sort -n |
    awk -v total="$(wc -l < "$OUT/health.tsv")" -v bad="$(awk -F '\t' '$2 != 200' "$OUT/health.tsv" | wc -l)" '
      { v[NR] = $1 } END { if (!NR) { print "  olcum yok"; exit }
        i = int(NR * 0.95); if (i < 1) i = 1
        printf "  istek %d, 200 olmayan %d, p95 %.0f ms (esik 500), en yuksek %.0f ms\n", total, bad, v[i] * 1000, v[NR] * 1000 }'
  echo "   (reel isleme suresi Tomodachi tarafinda elle olculur; taban ile karsilastirilir, esik +%25)"
  echo "## 5. Kombin konteynerleri: tepe / sinir (esik %85)"
  awk -F '\t' 'FNR == NR { lim[$1] = $4; next }
    $1 ~ /^kombin-prod-/ && $2 ~ /^[0-9]+$/ { if (lim[$1] > 0) printf "  %s: tepe %d MiB / sinir %d MiB = %%%.0f\n", $1, $2, lim[$1], 100 * $2 / lim[$1]; else printf "  %s: tepe %d MiB (sinir yok)\n", $1, $2 }
    $1 ~ /^kombin-prod-/ && $2 !~ /^[0-9]+$/ { printf "  %s: memory.peak okunamadi (cekirdek < 5.19 veya cgroup v1); docker stats en yuksegine bak\n", $1 }' \
    "$OUT/state-bitis.tsv" "$OUT/peak.tsv"
  awk -F '\t' '$2 ~ /^kombin-prod-/ { if ($3 > m[$2]) m[$2] = $3 } END { for (k in m) printf "  %s: docker stats en yuksek %.0f MiB\n", k, m[k] }' "$OUT/stats.tsv" | sort
  echo "## 6. Kombin toplam bellek (son olcum; 'sonra10dk' etiketli kosuda esik 500 MiB)"
  awk -F '\t' '{ last = $1 } $2 ~ /^kombin-prod-/ { s[$1] += $3 } END { printf "  %.0f MiB\n", s[last] }' "$OUT/stats.tsv"
} > "$OUT/ozet.txt" 2>&1 || true

cat "$OUT/ozet.txt"
echo "klasor: $OUT"
