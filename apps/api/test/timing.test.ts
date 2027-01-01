// Zamanlama ölçütünün kendisi (timing.ts), benzetimle ve veritabanısız: gürültülü makinede yanlış alarm
// vermemeli, eşiği belirgin aşan sistematik farkı (hesap varlığı sızıntısı) kaçırmamalı. Sınır gerçek
// testteki gibi aynı koşuda ölçülen argon2 medyanından çıkar: yük sızıntıyı da sınırı da büyütür.
// Rastgelelik tohumludur.
import { describe, expect, it } from 'vitest';
import { ROUNDS, TIMING_RATIO, median, timingSpread } from './timing.ts';

const ARGON_MS = 20;
/** Yüksüz makinede sınıra tam eşit sızıntı (ms). */
const THRESHOLD_LEAK_MS = TIMING_RATIO * ARGON_MS;
const SEEDS = 200;

function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Paylaşımlı makine: 35 ms'lik istek, ±3 ms titreme, %10 olasılıkla 5-60 ms'lik takılma, ~25 turda bir
 * değişen 1-2 kat yavaşlama ve turun ilk isteğine 1,5 ms konum etkisi. `extra[p]`: yolun gerçek farkı.
 * Argon2 referansı `measureTiming`'deki gibi her turun sonunda, aynı yük ve gürültü altında ölçülür.
 */
function simulate(seed: number, extra: readonly number[]): { rounds: number[][]; argon: number[] } {
  const next = rng(seed);
  let load = 1;
  const measure = (ms: number) => {
    const jitter = (next() + next() - 1) * 3;
    const stall = next() < 0.1 ? 5 + next() * 55 : 0;
    return (ms + jitter) * load + stall;
  };
  const argon: number[] = [];
  const rounds = Array.from({ length: ROUNDS }, (_, r) => {
    if (next() < 0.04) load = 1 + next();
    const times = extra.map((leak, p) => measure(35 + leak + (r % extra.length === p ? 1.5 : 0)));
    argon.push(measure(ARGON_MS));
    return times;
  });
  return { rounds, argon };
}

/** Her tohumda ölçülen fark / sınır. 1'in altı gerçek testi geçer, üstü sızıntı olarak yakalanır. */
const ratios = (extra: readonly number[]) =>
  Array.from({ length: SEEDS }, (_, i) => {
    const { rounds, argon } = simulate(i + 1, extra);
    return timingSpread(rounds) / (TIMING_RATIO * median(argon));
  });

describe('zamanlama ölçütü (benzetim)', () => {
  it('fark yoksa gürültülü makinede de eşiğin altında kalır (2 ve 3 yol)', () => {
    for (const extra of [
      [0, 0],
      [0, 0, 0],
    ]) {
      expect(Math.max(...ratios(extra))).toBeLessThan(1);
    }
  });

  it('tam eşikteki fark güvenilir yakalanmaz: oran 1 çevresinde dağılır', () => {
    const result = ratios([THRESHOLD_LEAK_MS, 0]);
    expect(Math.abs(median(result) - 1)).toBeLessThan(0.1);
    expect(Math.min(...result)).toBeLessThan(1);
    expect(Math.max(...result)).toBeGreaterThan(1);
  });

  it('eşiğin 1,5 katı sistematik fark her yolda ve iki yönde de yakalanır', () => {
    const leak = THRESHOLD_LEAK_MS * 1.5;
    for (const extra of [
      [leak, 0],
      [0, leak],
      [leak, 0, 0],
      [0, leak, 0],
      [0, 0, leak],
      [0, leak, leak],
    ]) {
      expect(Math.min(...ratios(extra)), extra.join('/')).toBeGreaterThan(1);
    }
  });

  it('bir yolda argon2 hiç çalışmazsa fark eşiğin çok üstündedir', () => {
    expect(Math.min(...ratios([0, -ARGON_MS, 0]))).toBeGreaterThan(3);
  });

  it('medyan ve geçersiz tur sayısı', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(() => timingSpread([[1, 2, 3]])).toThrow();
  });
});
