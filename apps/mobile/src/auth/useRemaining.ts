// Bir bitiş anına kalan saniye (60 sn yeniden gönderme sayacı, `Retry-After` kilitleri).
// Saniyede bir yenilenir; bitince durur.
import { useEffect, useState } from 'react';

export function remainingSeconds(until: number | null, now = Date.now()): number {
  if (until === null) return 0;
  return Math.max(0, Math.ceil((until - now) / 1000));
}

export function useRemainingSeconds(until: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  const remaining = remainingSeconds(until, now);

  useEffect(() => {
    if (until === null) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= until) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [until]);

  return remaining;
}

/**
 * Sunucunun `resendAvailableAt`'inden yerel bitiş anı. Telefon saati sunucudan farklı olabilir;
 * bekleme 0-60 sn aralığına sıkıştırılır (60 sn kuralı, sözleşme 5.3).
 */
export function resendDeadline(resendAvailableAt: string, now = Date.now()): number {
  const parsed = Date.parse(resendAvailableAt);
  const wait = Number.isFinite(parsed) ? parsed - now : 0;
  return now + Math.min(60_000, Math.max(0, wait));
}
