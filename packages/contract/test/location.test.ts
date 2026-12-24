// KOMBIN-HAVA-01 rev. 16.23 (karar 56) yuvarlama testleri (a)-(d); mimari 5.2.
import { describe, expect, it } from 'vitest';
import {
  COARSE_LAT_STEP_DEG,
  COARSE_LOCATION_MIN_CELL_KM2,
  coarseLongitudeStep,
  coarsenLocation,
} from '../src/index.ts';

const c = (lat: number, lon: number) => coarsenLocation(lat, lon);

/** Tekrarlanabilir sözde rastgele sayı (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TWO_DECIMALS = /^-?\d+(\.\d{1,2})?$/;

describe('coarsenLocation (KOMBIN-HAVA-01)', () => {
  it('(a) gereksinimdeki örnek değerler', () => {
    expect(c(41.0123, 29.0789)).toEqual({ lat: 41.02, lon: 29.08 });
    expect(c(41.0099, 29.0099)).toEqual({ lat: 41, lon: 29 });
    expect(c(60.1699, 24.9384)).toEqual({ lat: 60.16, lon: 24.92 });
    expect(c(78.2232, 15.6267)).toEqual({ lat: 78.22, lon: 15.6 });
    expect(c(85.1, 40.3)).toEqual({ lat: 85.1, lon: 0 });
    expect(c(10, 179.995)).toEqual({ lat: 10, lon: -180 });
  });

  it('(a) −0 yazılmaz', () => {
    const r = c(-0.004, -0.004);
    expect(Object.is(r.lat, 0)).toBe(true);
    expect(Object.is(r.lon, 0)).toBe(true);
    expect(Object.is(c(-0, -0).lat, 0)).toBe(true);
    expect(Object.is(c(-0, -0).lon, 0)).toBe(true);
    expect(Object.is(c(-85, -40).lon, 0)).toBe(true);
  });

  it('(b) bant yuvarlanmış enleme göre seçilir', () => {
    expect(c(50.009, 30.025)).toEqual({ lat: 50, lon: 30.02 });
    expect(c(50.011, 30.025)).toEqual({ lat: 50.02, lon: 30.04 });
    // 70 sınırı
    expect(c(70.009, 10.03)).toEqual({ lat: 70, lon: 10.04 });
    expect(c(70.011, 10.03)).toEqual({ lat: 70.02, lon: 10 });
    // 80 sınırı
    expect(c(80.009, 10.05)).toEqual({ lat: 80, lon: 10.08 });
    expect(c(80.011, 10.05)).toEqual({ lat: 80.02, lon: 0 });
    // Kutuplar
    expect(c(90, 123.45)).toEqual({ lat: 90, lon: 0 });
    expect(c(89.995, 1)).toEqual({ lat: 90, lon: 0 });
  });

  it('(b) negatif enlemlerde bantlar simetrik', () => {
    expect(c(-50.009, -30.025)).toEqual({ lat: -50, lon: -30.02 });
    expect(c(-50.011, -30.025)).toEqual({ lat: -50.02, lon: -30.04 });
    expect(c(-70.009, -10.03)).toEqual({ lat: -70, lon: -10.04 });
    expect(c(-70.011, -10.03)).toEqual({ lat: -70.02, lon: -10 });
    expect(c(-80.009, -10.05)).toEqual({ lat: -80, lon: -10.08 });
    expect(c(-80.011, -10.05)).toEqual({ lat: -80.02, lon: 0 });
    expect(c(-90, -77)).toEqual({ lat: -90, lon: 0 });
    expect(c(-33.8688, 151.2093)).toEqual({ lat: -33.86, lon: 151.2 });
  });

  it('boylam adımı yuvarlanmış enleme göre', () => {
    expect(coarseLongitudeStep(0)).toBe(0.02);
    expect(coarseLongitudeStep(50)).toBe(0.02);
    expect(coarseLongitudeStep(-50)).toBe(0.02);
    expect(coarseLongitudeStep(50.02)).toBe(0.04);
    expect(coarseLongitudeStep(70)).toBe(0.04);
    expect(coarseLongitudeStep(70.02)).toBe(0.08);
    expect(coarseLongitudeStep(-80)).toBe(0.08);
    expect(coarseLongitudeStep(80.02)).toBeNull();
    expect(coarseLongitudeStep(-90)).toBeNull();
    expect(COARSE_LAT_STEP_DEG).toBe(0.02);
  });

  it('tam ortadaki değerler sıfırdan uzağa yuvarlanır (telefon ve sunucu aynı)', () => {
    expect(c(10, 30.03)).toEqual({ lat: 10, lon: 30.04 });
    expect(c(10, -30.03)).toEqual({ lat: 10, lon: -30.04 });
    expect(c(41.01, 0)).toEqual({ lat: 41.02, lon: 0 });
    expect(c(-41.01, 0)).toEqual({ lat: -41.02, lon: 0 });
    expect(c(60, 24.94)).toEqual({ lat: 60, lon: 24.96 }); // 0,04° adımda orta
    expect(c(75, 15.64)).toEqual({ lat: 75, lon: 15.68 }); // 0,08° adımda orta
  });

  it('boylam ±180 sarması', () => {
    expect(c(10, 180)).toEqual({ lat: 10, lon: -180 });
    expect(c(10, -180)).toEqual({ lat: 10, lon: -180 });
    expect(c(10, 179.99)).toEqual({ lat: 10, lon: -180 }); // orta → 180 → −180
    expect(c(10, 179.989)).toEqual({ lat: 10, lon: 179.98 });
    expect(c(10, -179.995)).toEqual({ lat: 10, lon: -180 });
    expect(c(60, 179.98)).toEqual({ lat: 60, lon: -180 });
    expect(c(75, 179.97)).toEqual({ lat: 75, lon: -180 });
    // Aralık dışı boylam sarılır.
    expect(c(10, 190)).toEqual({ lat: 10, lon: -170 });
    expect(c(10, -190.02)).toEqual({ lat: 10, lon: 169.98 });
  });

  it('geçersiz girdi RangeError (değer mesajda yok)', () => {
    expect(() => c(Number.NaN, 0)).toThrow(RangeError);
    expect(() => c(0, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => c(90.0001, 0)).toThrow('Geçersiz koordinat');
    expect(() => c(-91, 0)).toThrow(RangeError);
  });

  it('(c) idempotent; çıktı en çok 2 ondalık ve aralıkta (10.000 nokta)', () => {
    const rand = rng(56);
    for (let i = 0; i < 10_000; i++) {
      const lat = rand() * 180 - 90;
      const lon = rand() * 360 - 180;
      const once = c(lat, lon);
      expect(c(once.lat, once.lon)).toEqual(once);
      expect(String(once.lat)).toMatch(TWO_DECIMALS);
      expect(String(once.lon)).toMatch(TWO_DECIMALS);
      expect(Object.is(once.lat, -0) || Object.is(once.lon, -0)).toBe(false);
      expect(once.lon).toBeGreaterThanOrEqual(-180);
      expect(once.lon).toBeLessThan(180);
      // Hücre girdiyi içerir: enlem ±0,01°, boylam ± adımın yarısı (sarma hariç).
      expect(Math.abs(once.lat - lat)).toBeLessThanOrEqual(0.01 + 1e-9);
      const step = coarseLongitudeStep(once.lat);
      if (step === null) {
        expect(once.lon).toBe(0);
      } else if (Math.abs(lon) < 179) {
        expect(Math.abs(once.lon - lon)).toBeLessThanOrEqual(step / 2 + 1e-9);
      }
    }
  });

  it('(c) bant sınırlarına yakın noktalarda da idempotent', () => {
    for (const edge of [50, 70, 80, 90]) {
      for (const sign of [1, -1]) {
        for (let d = -0.03; d <= 0.03; d += 0.0005) {
          const lat = Math.max(-90, Math.min(90, sign * (edge + d)));
          const once = c(lat, 12.345);
          expect(c(once.lat, once.lon)).toEqual(once);
        }
      }
    }
  });

  it('(d) her olası φr için hücre alanı ≥ 3 km²', () => {
    const R = 6371;
    const rad = (d: number) => (d * Math.PI) / 180;
    let min = Infinity;
    for (let k = -4500; k <= 4500; k++) {
      const phi = c(k / 50, 0).lat;
      expect(phi).toBe(k / 50);
      const lo = Math.max(-90, phi - 0.01);
      const hi = Math.min(90, phi + 0.01);
      const step = coarseLongitudeStep(phi);
      const dLambda = step === null ? 2 * Math.PI : rad(step);
      const area = R * R * dLambda * (Math.sin(rad(hi)) - Math.sin(rad(lo)));
      expect(area, `φr = ${phi}`).toBeGreaterThanOrEqual(COARSE_LOCATION_MIN_CELL_KM2);
      min = Math.min(min, area);
    }
    // En küçük hücre 50°'de ≈ 3,18 km² (gereksinim tablosu).
    expect(min).toBeCloseTo(3.18, 2);
  });
});
