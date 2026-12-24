// Günün hava özeti (sözleşme 10.1 "Gün"; requirements KOMBIN-HAVA-01): `timeZone`'daki bugünün saatlik
// değerlerinden en düşük/en yüksek sıcaklık ve yağış. Tahmin servisi geçmiş saatleri vermez; bu yüzden
// "günün" değerleri şu anki saatten gün sonuna kadarki saatlerdir (gece yarısına yakın istekte tek
// saat). Saf fonksiyon; ağ ve veritabanı yok.
import { seasonFromTempMax, type Season } from '@kombin/contract';
import { todayIn } from '../auth/dates.ts';
import type { Forecast, ForecastStep } from './met-client.ts';
import { conditionText, symbolHasPrecipitation } from './symbols.ts';

export interface DaySummary {
  localDate: string;
  tempNowC: number;
  tempMinC: number;
  tempMaxC: number;
  precipitation: boolean;
  symbol: string;
  conditionText: string;
  season: Season;
}

/** Sembol hiç yoksa (servis yanıtında eksik) gönderilen kod. */
export const UNKNOWN_SYMBOL = 'unknown';

const round1 = (value: number) => {
  const r = Math.round(value * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
};

export function summarizeDay(forecast: Forecast, timeZone: string, now: Date): DaySummary {
  const steps = forecast.steps;
  const localDate = todayIn(timeZone, now);
  let current: ForecastStep = steps[0]!;
  for (const step of steps) {
    if (step.time.getTime() <= now.getTime()) current = step;
    else break;
  }
  // Günün listesi yalnız yerel bugüne düşen adımlardır. Şu anki adım önceki yerel güne düşebilir
  // (ör. Asia/Kolkata 00:10'da 18:00Z adımı = önceki gün 23:30; K6 inceleme K-4): o zaman en düşük/en
  // yüksek ve yağışa girmez, yalnız `tempNowC` ve sembol için kullanılır.
  let day = steps.filter(
    (s) => s.time.getTime() >= current.time.getTime() && todayIn(timeZone, s.time) === localDate,
  );
  if (day.length === 0) day = [current];
  const temps = day.map((s) => s.temperatureC);
  const tempMaxC = round1(Math.max(...temps));
  const symbol = current.symbol ?? day.find((s) => s.symbol !== null)?.symbol ?? null;
  return {
    localDate,
    tempNowC: round1(current.temperatureC),
    tempMinC: round1(Math.min(...temps)),
    tempMaxC,
    precipitation: day.some(
      (s) =>
        (s.precipitationMm !== null && s.precipitationMm > 0) || symbolHasPrecipitation(s.symbol),
    ),
    symbol: symbol ?? UNKNOWN_SYMBOL,
    conditionText: conditionText(symbol),
    season: seasonFromTempMax(tempMaxC),
  };
}
