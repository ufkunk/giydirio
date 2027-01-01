// Zamanlama ölçümü (sözleşme 5.1, 5.2, 5.4; mimari 4.1): hesap varlığı yanıt süresinden anlaşılmamalı.
// Hesap kısmı (`timingSpread`) saf fonksiyondur; gürültüye dayanıklılığı ve sızıntıyı yakalama gücü
// veritabanısız `timing.test.ts` ile sınanır.

/** Yollar arası fark, aynı ortamda ölçülen tek argon2id süresinin bu oranından küçük olmalı. */
export const TIMING_RATIO = 0.2;
const WARMUP = 3;
/** 2'ye ve 3'e bölünür: iki ve üç yollu ölçümde her yol her sıraya eşit sayıda gelir. */
export const ROUNDS = 150;
/** `measureTiming` her yolu tam bu kadar çağırır. */
export const SAMPLES_PER_PATH = WARMUP + ROUNDS;

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Yollar arasındaki sistematik süre farkı (ms). `rounds[r][p]`: r. turda p. yolun süresi; tur r,
 * r. yoldan başlar (dönüşümlü sıra).
 *
 * Eşleştirilmiş fark: aynı turdaki iki yol aynı anlık yük altında çalışır, makinenin yavaşlaması
 * ikisini birlikte etkiler. Her yol çifti için tur farklarının İŞARETLİ medyanı alınır: rastgele gürültü
 * ve tek tük takılmalar medyanda söner, sistematik fark kalır. Medyan, turun başlangıç yoluna göre ayrı
 * ayrı hesaplanıp ortalanır; böylece sıradaki konumun etkisi götürür. Sonuç, çiftlerin en büyüğüdür.
 */
export function timingSpread(rounds: readonly (readonly number[])[]): number {
  const paths = rounds[0]?.length ?? 0;
  if (paths < 2 || rounds.length % paths !== 0) {
    throw new Error('tur sayısı yol sayısına bölünmeli');
  }
  let spread = 0;
  for (let a = 0; a < paths; a++) {
    for (let b = a + 1; b < paths; b++) {
      let sum = 0;
      for (let first = 0; first < paths; first++) {
        const group = rounds.filter((_, r) => r % paths === first);
        sum += median(group.map((r) => r[a]! - r[b]!));
      }
      spread = Math.max(spread, Math.abs(sum / paths));
    }
  }
  return spread;
}

/**
 * Yolları ölçer: önce `WARMUP` tur sayılmaz (JIT, bağlantı havuzu, planlayıcı önbelleği), sonra `ROUNDS`
 * tur dönüşümlü sırayla. Argon2 referansı her turda bir kez, aynı anlık yük altında ölçülür.
 */
export async function measureTiming(input: {
  paths: Record<string, () => Promise<number>>;
  argon: () => Promise<unknown>;
}): Promise<{ spread: number; argon: number; describe: () => string }> {
  const names = Object.keys(input.paths);
  const argon: number[] = [];
  const rounds: number[][] = [];
  for (let r = 0; r < WARMUP; r++) for (const name of names) await input.paths[name]!();
  for (let r = 0; r < ROUNDS; r++) {
    const times = new Array<number>(names.length).fill(0);
    for (let j = 0; j < names.length; j++) {
      const p = (r + j) % names.length;
      times[p] = await input.paths[names[p]!]!();
    }
    rounds.push(times);
    const t = performance.now();
    await input.argon();
    argon.push(performance.now() - t);
  }
  const spread = timingSpread(rounds);
  const argonMedian = median(argon);
  return {
    spread,
    argon: argonMedian,
    describe: () =>
      `yol medyanları ${names
        .map((name, p) => `${name} ${median(rounds.map((r) => r[p]!)).toFixed(1)}`)
        .join(', ')} ms; eşleştirilmiş fark ${spread.toFixed(2)} ms; ` +
      `argon2 ${argonMedian.toFixed(1)} ms, sınır ${(TIMING_RATIO * argonMedian).toFixed(2)} ms`,
  };
}
