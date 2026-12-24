// Hava servisi önbelleği ve tavanı (sözleşme 10.1, 1.9; mimari 5.1, 5.2). API sürecinin belleğinde,
// tek süreç:
// - Bölge önbelleği: anahtar = en az 3 km²'lik ızgara hücresine kabalaştırılmış koordinat
//   (`coarsenLocation`, @kombin/contract; KOMBIN-HAVA-01 rev. 16.23, karar 56), en çok 30 dk, en çok
//   5.000 kayıt (LRU). Kullanıcı kimliği tutmaz, diske yazılmaz (KOMBIN-HAVA-01 "konum saklanmaz").
// - Aynı anahtar için süren istek varsa yenisi açılmaz, onun sonucu beklenir.
// - Servise giden istekler (önbellek ıskası) sistem genelinde saniyede ve dakikada sınırlıdır; tavan
//   doluysa servise gidilmez, `503 WEATHER_UNAVAILABLE` ve panel sayacı `weather_upstream_capped`.
import { coarsenLocation, type CoarseLocation } from '@kombin/contract';
import { ApiError } from '../errors.ts';
import type { Clock } from '../lib/clock.ts';
import { OPS_COUNTERS } from '../ops/counters.ts';
import type { Forecast, WeatherUpstream } from './met-client.ts';

export const WEATHER_CACHE_TTL_MS = 30 * 60 * 1000;
export const WEATHER_CACHE_MAX_ENTRIES = 5000;
/**
 * Önbellekte tutulan tahmin aralığı (K6 inceleme Ö-1): şu anki adımdan bu kadar sonrasına kadar.
 * Kayıt en çok 30 dk yaşar; yerel gün en geç 24 saat sonra biter (UTC+14 dahil): 36 saat yeter.
 * MET yanıtı ~85 adım (~9 gün) taşır; 5.000 kayıtta bütün seri tutulmasın.
 */
export const WEATHER_CACHE_HORIZON_MS = 36 * 60 * 60 * 1000;

/**
 * Tahmini `now` için gereken adımlara kırpar: `now`'dan önceki son adım (şu anki saat) ve
 * `now + WEATHER_CACHE_HORIZON_MS`'e kadarki adımlar. Hiç adım kalmazsa son adım tutulur.
 */
export function trimForecast(forecast: Forecast, now: Date): Forecast {
  const steps = forecast.steps;
  const nowMs = now.getTime();
  let start = 0;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i]!.time.getTime() <= nowMs) start = i;
    else break;
  }
  const end = nowMs + WEATHER_CACHE_HORIZON_MS;
  const kept = steps.slice(start).filter((s) => s.time.getTime() <= end);
  return { steps: kept.length > 0 ? kept : steps.slice(-1) };
}

/** Panel sayacı anahtarı (sözleşme 10.1). */
export const WEATHER_UPSTREAM_CAPPED = OPS_COUNTERS.weatherUpstreamCapped;

export interface CachedForecast {
  forecast: Forecast;
  fetchedAt: Date;
}

interface Entry extends CachedForecast {
  expiresAt: number;
}

export interface WeatherServiceOptions {
  upstream: WeatherUpstream;
  clock: Clock;
  perSecond: number;
  perMinute: number;
  /** Tavan dolunca çağrılır (panel sayacı); hatası yanıtı değiştirmez. */
  onCapped?: () => Promise<void>;
  /** Servis hatasında çağrılır (yalnız hata türü; koordinat yok). */
  onUpstreamError?: (kind: string) => void;
  ttlMs?: number;
  maxEntries?: number;
}

/**
 * Önbellek anahtarı: kabalaştırılmış koordinat (en çok 2 ondalık; `toFixed(2)` kayıpsız). Ham değer
 * anahtara girmez.
 */
export function weatherCacheKey(coarse: CoarseLocation): string {
  return `${coarse.lat.toFixed(2)},${coarse.lon.toFixed(2)}`;
}

class FixedWindow {
  private start = -1;
  private count = 0;
  constructor(
    private readonly sizeMs: number,
    private readonly limit: number,
  ) {}
  /** Pencerede yer varsa ayırır. */
  tryTake(nowMs: number): boolean {
    const start = Math.floor(nowMs / this.sizeMs) * this.sizeMs;
    if (start !== this.start) {
      this.start = start;
      this.count = 0;
    }
    if (this.count >= this.limit) return false;
    this.count++;
    return true;
  }
  /** Ayrılan yeri geri verir (öbür pencere dolu çıktıysa). */
  giveBack(nowMs: number): void {
    if (Math.floor(nowMs / this.sizeMs) * this.sizeMs === this.start && this.count > 0) {
      this.count--;
    }
  }
}

export class WeatherService {
  private readonly cache = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<Entry>>();
  private readonly perSecond: FixedWindow;
  private readonly perMinute: FixedWindow;
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(private readonly options: WeatherServiceOptions) {
    this.perSecond = new FixedWindow(1000, options.perSecond);
    this.perMinute = new FixedWindow(60_000, options.perMinute);
    this.ttlMs = options.ttlMs ?? WEATHER_CACHE_TTL_MS;
    this.maxEntries = options.maxEntries ?? WEATHER_CACHE_MAX_ENTRIES;
  }

  /** Önbellekteki kayıt sayısı (test ve izleme; koordinat dışarı verilmez). */
  get size(): number {
    return this.cache.size;
  }

  /**
   * Süresi dolan kayıtları siler: önbellek 30 dakikadan eski konum bölgesi tutmasın (trafik olmasa da;
   * `app.ts` dakikada bir çağırır, her ıskada da çağrılır).
   */
  purgeExpired(nowMs = this.options.clock.now().getTime()): void {
    for (const [key, entry] of this.cache) {
      if (entry.expiresAt <= nowMs) this.cache.delete(key);
    }
  }

  /**
   * Koordinatın tahmini; ulaşılamazsa `503 WEATHER_UNAVAILABLE`. Gelen koordinat istemcide yuvarlanmış
   * olsa da olmasa da kural burada yeniden uygulanır (KOMBIN-HAVA-01 (e)); servise ve önbellek
   * anahtarına yalnız kabalaştırılmış değer gider.
   */
  async forecast(latitude: number, longitude: number): Promise<CachedForecast> {
    const coarse = coarsenLocation(latitude, longitude);
    const { lat, lon } = coarse;
    const key = weatherCacheKey(coarse);
    const nowMs = this.options.clock.now().getTime();

    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > nowMs) {
      // LRU: son kullanılan sona.
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }
    if (hit) this.cache.delete(key);

    const pending = this.inflight.get(key);
    if (pending) return pending;

    if (!this.perSecond.tryTake(nowMs)) return this.capped();
    if (!this.perMinute.tryTake(nowMs)) {
      this.perSecond.giveBack(nowMs);
      return this.capped();
    }

    const request = this.fetchEntry(lat, lon);
    this.inflight.set(key, request);
    try {
      const entry = await request;
      this.store(key, entry);
      return entry;
    } finally {
      this.inflight.delete(key);
    }
  }

  private async fetchEntry(lat: number, lon: number): Promise<Entry> {
    let forecast: Forecast;
    try {
      forecast = await this.options.upstream.fetchForecast(lat, lon);
    } catch (err) {
      this.options.onUpstreamError?.((err as { kind?: string })?.kind ?? 'unknown');
      throw new ApiError('WEATHER_UNAVAILABLE');
    }
    const fetchedAt = this.options.clock.now();
    return {
      forecast: trimForecast(forecast, fetchedAt),
      fetchedAt,
      expiresAt: fetchedAt.getTime() + this.ttlMs,
    };
  }

  private store(key: string, entry: Entry): void {
    this.purgeExpired();
    this.cache.set(key, entry);
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  private async capped(): Promise<never> {
    try {
      await this.options.onCapped?.();
    } catch {
      // Panel sayacı yazılamadıysa yanıt yine 503'tür.
    }
    throw new ApiError('WEATHER_UNAVAILABLE');
  }
}
