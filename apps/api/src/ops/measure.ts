// İşletim ölçümleri (mimari 3.4, 3.5; sözleşme 4.2, 4.3; şema 3.9). Disk doluluğu `statfs` ile
// `1 − bavail / blocks` (ext4'ün root payı dolu sayılır; güvenli yön). Kota sayacı `media_usage`'tan.
// Aynı tanım üç yerde kullanılır: kapasite (yükleme ve kayıt durdurma), panel durumu (4.3) ve
// `ops.measure` eşikleri; %90 disk ve %100 kota uyarısı ile koruma aynı karşılaştırmadır
// (`capacityLimits`).
import { statfs } from 'node:fs/promises';
import type { CapacityProvider, CapacityStatus } from '../capacity.ts';
import type { AppConfig } from '../context.ts';
import type { PrismaClient, Tx } from '../db.ts';
import type { Clock } from '../lib/clock.ts';

type Db = PrismaClient | Tx;

/** Disk doluluğu yüzdesi (0-100, iki ondalık); okunamazsa `null`. */
export async function diskUsedPercent(dir: string): Promise<number | null> {
  try {
    const s = await statfs(dir);
    if (s.blocks <= 0) return null;
    return round2((1 - s.bavail / s.blocks) * 100);
  } catch {
    return null;
  }
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface MediaUsage {
  totalBytes: number;
  shareBytes: number;
}

export async function readMediaUsage(db: Db): Promise<MediaUsage> {
  const [row] = await db.$queryRaw<{ total: bigint; share: bigint }[]>`
    SELECT total_bytes AS total, share_bytes AS share FROM media_usage WHERE id = 1`;
  return { totalBytes: Number(row?.total ?? 0n), shareBytes: Number(row?.share ?? 0n) };
}

export function quotaPercent(usage: MediaUsage, quotaBytes: number): number {
  return round2((usage.totalBytes / quotaBytes) * 100);
}

export interface CapacityLimits {
  /** `toplam ≥ KOMBIN_MEDIA_QUOTA_BYTES` (bayt karşılaştırması; yuvarlanmış yüzde değil). */
  quotaFull: boolean;
  /** Boş alan `KOMBIN_MIN_FREE_PERCENT`'in altında; disk okunamazsa `false`. */
  diskFull: boolean;
}

/**
 * Mimari 3.4 iki koşulun TEK tanımı (K8 inceleme K-3): kapasite koruması (`capacityFrom`) ve
 * `ops.measure`'ın `disk_90` / `quota_100` uyarıları bu fonksiyonu kullanır; böylece uyarı ile
 * yükleme ve kayıt durdurma aynı ölçümde birlikte gelir.
 */
export function capacityLimits(
  usage: MediaUsage,
  diskPercent: number | null,
  config: Pick<AppConfig, 'mediaQuotaBytes' | 'minFreePercent'>,
): CapacityLimits {
  return {
    quotaFull: usage.totalBytes >= config.mediaQuotaBytes,
    diskFull: diskPercent !== null && 100 - diskPercent < config.minFreePercent,
  };
}

/**
 * Mimari 3.4: kota dolu veya boş alan `KOMBIN_MIN_FREE_PERCENT`'in altında → yeni yükleme ve yeni
 * kayıt durur. Disk okunamazsa yalnız kota koşulu uygulanır (ölçüm hatası hizmeti durdurmaz;
 * `ops.measure` günlüğe yazar).
 */
export function capacityFrom(
  usage: MediaUsage,
  diskPercent: number | null,
  config: Pick<AppConfig, 'mediaQuotaBytes' | 'minFreePercent'>,
): CapacityStatus {
  const { quotaFull, diskFull } = capacityLimits(usage, diskPercent, config);
  const open = !quotaFull && !diskFull;
  return { registrationOpen: open, uploadsOpen: open };
}

/** Kapasite sağlayıcı: ölçüm `cacheMs` boyunca bellekte tutulur (her yüklemede `statfs` yok). */
export function createCapacityProvider(deps: {
  prisma: PrismaClient;
  config: Pick<AppConfig, 'mediaQuotaBytes' | 'minFreePercent'>;
  mediaDir: string;
  clock: Clock;
  cacheMs?: number;
}): CapacityProvider {
  const cacheMs = deps.cacheMs ?? 30_000;
  let cached: { at: number; status: CapacityStatus } | null = null;
  return {
    async current() {
      const now = deps.clock.now().getTime();
      if (cached && now - cached.at < cacheMs) return cached.status;
      const [usage, disk] = await Promise.all([
        readMediaUsage(deps.prisma),
        diskUsedPercent(deps.mediaDir),
      ]);
      const status = capacityFrom(usage, disk, deps.config);
      cached = { at: now, status };
      return status;
    },
  };
}
