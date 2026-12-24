// MET Norway Locationforecast 2.0 adaptörü (mimari 5.1). Yalnız yuvarlanmış koordinat gider; kullanıcı
// kimliği, oturum veya istemci başlığı gitmez. `User-Agent` uygulamanın genel adı + genel iletişimdir
// (config `KOMBIN_WEATHER_CONTACT`; kişisel bilgi yok). Adres (koordinat içerir) hiçbir yerde loglanmaz;
// hata nesneleri adres ve gövde taşımaz (`WeatherUpstreamError`).

/** Saatlik tahmin satırı (yalnız kullanılan alanlar). */
export interface ForecastStep {
  /** UTC an. */
  time: Date;
  /** Hava sıcaklığı (°C). */
  temperatureC: number;
  /** Sonraki 1 (yoksa 6, 12) saatin sembolü (`lightrain`, `partlycloudy_day` ...). */
  symbol: string | null;
  /** Sonraki 1 (yoksa 6) saatin yağış miktarı (mm). */
  precipitationMm: number | null;
}

export interface Forecast {
  steps: ForecastStep[];
}

/** Hava servisine ulaşılamadı (zaman aşımı, ağ, HTTP hatası, bozuk/çok büyük yanıt). Ayrıntı taşımaz. */
export class WeatherUpstreamError extends Error {
  constructor(readonly kind: 'timeout' | 'network' | 'status' | 'parse' | 'size') {
    super(`Hava servisi hatası: ${kind}`);
    this.name = 'WeatherUpstreamError';
  }
}

/** Yuvarlanmış koordinat için tahmin döner; hatada `WeatherUpstreamError` atar. */
export interface WeatherUpstream {
  fetchForecast(lat: number, lon: number): Promise<Forecast>;
}

export const MET_FORECAST_URL = 'https://api.met.no/weatherapi/locationforecast/2.0/compact';

/** Zaman aşımı (mimari 5.2: 4 sn; hava kartı 5 sn hedefi, KOMBIN-NFR-03). */
export const WEATHER_TIMEOUT_MS = 4000;

/**
 * Yanıt gövdesi üst sınırı (K6 inceleme K-3). `compact` yanıtı ~9 günlük seri için birkaç on KB'dir;
 * 1 MiB bol paydır ve bozuk/kötü niyetli bir yanıtın belleği doldurmasını önler.
 */
export const MET_MAX_BODY_BYTES = 1024 * 1024;

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Gövdeyi en çok `limit` bayt okur; aşılırsa okumayı keser ve `size` hatası atar. */
async function readBodyLimited(response: Response, limit: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => {});
    throw new WeatherUpstreamError('size');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw new WeatherUpstreamError('size');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function obj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function period(data: Record<string, unknown>, name: string) {
  const p = obj(data[name]);
  if (!p) return null;
  const symbol = obj(p.summary)?.symbol_code;
  return {
    symbol: typeof symbol === 'string' && /^[a-z_]{1,40}$/.test(symbol) ? symbol : null,
    precipitationMm: num(obj(p.details)?.precipitation_amount),
  };
}

/** `compact` yanıtını ayrıştırır; beklenen biçimde değilse `parse` hatası. */
export function parseMetForecast(body: unknown): Forecast {
  const series = obj(obj(body)?.properties)?.timeseries;
  if (!Array.isArray(series)) throw new WeatherUpstreamError('parse');
  const steps: ForecastStep[] = [];
  for (const raw of series) {
    const entry = obj(raw);
    const data = obj(entry?.data);
    if (!entry || !data || typeof entry.time !== 'string') continue;
    const time = new Date(entry.time);
    const temperatureC = num(obj(obj(data.instant)?.details)?.air_temperature);
    if (Number.isNaN(time.getTime()) || temperatureC === null) continue;
    const next = period(data, 'next_1_hours') ?? period(data, 'next_6_hours');
    const symbol = next?.symbol ?? period(data, 'next_12_hours')?.symbol ?? null;
    steps.push({ time, temperatureC, symbol, precipitationMm: next?.precipitationMm ?? null });
  }
  if (steps.length === 0) throw new WeatherUpstreamError('parse');
  steps.sort((a, b) => a.time.getTime() - b.time.getTime());
  return { steps };
}

export function createMetNorwayClient(options: {
  userAgent: string;
  fetch?: FetchLike;
  timeoutMs?: number;
  maxBodyBytes?: number;
}): WeatherUpstream {
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? WEATHER_TIMEOUT_MS;
  const maxBodyBytes = options.maxBodyBytes ?? MET_MAX_BODY_BYTES;
  return {
    async fetchForecast(lat, lon) {
      // `lat`/`lon` `coarsenLocation` çıktısıdır (en çok 2 ondalık); `toFixed(2)` değeri değiştirmez.
      const url = `${MET_FORECAST_URL}?lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}`;
      let response: Response;
      try {
        response = await doFetch(url, {
          method: 'GET',
          headers: { 'user-agent': options.userAgent, accept: 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error',
        });
      } catch (err) {
        const name = (err as Error)?.name;
        throw new WeatherUpstreamError(
          name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network',
        );
      }
      // 203: MET'in "ürün sürümü eskiyecek" uyarısı; veri geçerlidir.
      if (response.status !== 200 && response.status !== 203) {
        await response.body?.cancel().catch(() => {});
        throw new WeatherUpstreamError('status');
      }
      let body: unknown;
      try {
        body = JSON.parse(await readBodyLimited(response, maxBodyBytes));
      } catch (err) {
        if (err instanceof WeatherUpstreamError) throw err;
        const name = (err as Error)?.name;
        throw new WeatherUpstreamError(
          name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'parse',
        );
      }
      return parseMetForecast(body);
    },
  };
}
