// Giriş kilitleri (g2-hesap-1 "15 dakika kilit" notu, sözleşme 1.9, 1.11).
//
// - `429 LOGIN_LOCKED`: kilit yazılan tanımlayıcı + ağa bağlıdır. İstemci birden çok kilitli adı
//   her birinin bitişiyle hatırlar; süresi dolan kendiliğinden düşer. Karşılaştırma NFC + kırpma +
//   küçük harfle yapılır ("Elif_Y " = "elif_y"). Başka tanımlayıcı yazılınca düğme açılır.
// - `429 RATE_LIMITED` (IP genel): tanımlayıcıdan bağımsız, `Retry-After` dolana kadar.
// Yalnız bellekte tutulur (tanımlayıcı kişisel veridir; diske yazılmaz).
import { normalizeText } from '@kombin/contract';

const identifierLocks = new Map<string, number>();
let globalUntil = 0;

export function normalizeIdentifier(identifier: string): string {
  return normalizeText(identifier).toLowerCase();
}

export function lockIdentifier(identifier: string, seconds: number, now = Date.now()): void {
  identifierLocks.set(normalizeIdentifier(identifier), now + Math.max(1, seconds) * 1000);
}

export function lockAll(seconds: number, now = Date.now()): void {
  globalUntil = Math.max(globalUntil, now + Math.max(1, seconds) * 1000);
}

export type LockKind = 'identifier' | 'global';

/** Bu tanımlayıcı için geçerli kilit (en geç biten), yoksa `null`. */
export function activeLock(
  identifier: string,
  now = Date.now(),
): { kind: LockKind; until: number } | null {
  for (const [key, until] of identifierLocks) {
    if (until <= now) identifierLocks.delete(key);
  }
  const own = identifierLocks.get(normalizeIdentifier(identifier));
  if (own !== undefined && own >= globalUntil) return { kind: 'identifier', until: own };
  if (globalUntil > now) return { kind: 'global', until: globalUntil };
  return own !== undefined ? { kind: 'identifier', until: own } : null;
}

/** Yalnız testler için. */
export function resetLoginLocksForTests(): void {
  identifierLocks.clear();
  globalUntil = 0;
}
