// Hava testlerinin ortak yardımcıları: MET Norway `compact` biçiminde sahte yanıt ve sahte hava
// istemcisi. Testler gerçek MET Norway'e istek atmaz.
import type { Forecast, WeatherUpstream } from '../src/weather/met-client.ts';
import { parseMetForecast } from '../src/weather/met-client.ts';

export interface MetStep {
  /** ISO an (UTC). */
  time: string;
  temp: number;
  symbol?: string;
  precip?: number;
}

/** MET `compact` yanıt gövdesi (yalnız kullanılan alanlar). */
export function metBody(steps: MetStep[]): unknown {
  return {
    type: 'Feature',
    properties: {
      timeseries: steps.map((s) => ({
        time: s.time,
        data: {
          instant: { details: { air_temperature: s.temp } },
          next_1_hours: {
            summary: { symbol_code: s.symbol ?? 'cloudy' },
            details: { precipitation_amount: s.precip ?? 0 },
          },
        },
      })),
    },
  };
}

/** `start`'tan başlayan `hours` saatlik adım; sıcaklık `temps[i]` (yoksa son değer). */
export function hourly(
  start: string,
  temps: number[],
  hours = temps.length,
  symbol = 'cloudy',
): MetStep[] {
  const t0 = new Date(start).getTime();
  return Array.from({ length: hours }, (_, i) => ({
    time: new Date(t0 + i * 3_600_000).toISOString(),
    temp: temps[Math.min(i, temps.length - 1)]!,
    symbol,
  }));
}

export interface FakeUpstream extends WeatherUpstream {
  /** Servise giden (yuvarlanmış) koordinatlar. */
  calls: { lat: number; lon: number }[];
  /** Sonraki yanıt; `Error` verilirse atılır. */
  next: Forecast | Error;
}

export function fakeUpstream(forecast: Forecast | Error): FakeUpstream {
  const fake: FakeUpstream = {
    calls: [],
    next: forecast,
    fetchForecast(lat, lon) {
      fake.calls.push({ lat, lon });
      return fake.next instanceof Error ? Promise.reject(fake.next) : Promise.resolve(fake.next);
    },
  };
  return fake;
}

/** 2026-12-15 İstanbul günü için 48 saatlik tahmin (03:00Z'den; 6..14 °C, öğleden sonra hafif yağmur). */
export function istanbulForecast(): Forecast {
  const steps = hourly(
    '2026-12-15T03:00:00Z',
    [6, 7, 8, 9, 10, 11, 12, 13, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5],
    48,
  );
  for (const s of steps) {
    if (s.time >= '2026-12-15T12:00:00.000Z' && s.time < '2026-12-15T15:00:00.000Z') {
      s.symbol = 'lightrain';
      s.precip = 0.4;
    }
  }
  return parseMetForecast(metBody(steps));
}
