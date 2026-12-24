// Opak liste imleci (sözleşme 1.8): base64url JSON `[önek, ISO zaman, uuid]`. Önek uca özgüdür; bir
// uçtan alınan imleç başka uçta `400 INVALID_CURSOR` verir.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Kontrol karakterleri (C0, DEL, C1) ve eşsiz UTF-16 vekilleri; görünen adda bulunamazlar (1.5). */
const KEY_FORBIDDEN = /[\p{Cc}\p{Cs}]/u;

export interface TimeCursor {
  at: Date;
  id: string;
}

export function encodeTimeCursor(prefix: string, at: Date, id: string): string {
  return Buffer.from(JSON.stringify([prefix, at.toISOString(), id]), 'utf8').toString('base64url');
}

/** Metin anahtarlı imleç (7.4 görünen ad sırası): `[önek, anahtar, uuid]`. */
export interface KeyCursor {
  key: string;
  id: string;
}

export function encodeKeyCursor(prefix: string, key: string, id: string): string {
  return Buffer.from(JSON.stringify([prefix, key, id]), 'utf8').toString('base64url');
}

export function decodeKeyCursor(prefix: string, cursor: string): KeyCursor | null {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 3 || parsed[0] !== prefix) return null;
    const [, key, id] = parsed as [string, unknown, unknown];
    if (typeof key !== 'string' || key.length > 200 || typeof id !== 'string' || !UUID.test(id)) {
      return null;
    }
    // Anahtar SQL'e parametre olarak gider: kontrol karakteri (`\u0000` Postgres'te hata → 500)
    // veya eşsiz vekil içeren imleç sunucunun üretmediği imleçtir → `400 INVALID_CURSOR`.
    if (KEY_FORBIDDEN.test(key)) return null;
    return { key, id };
  } catch {
    return null;
  }
}

/** Bozuk ya da başka uca ait imleç → `null`. */
export function decodeTimeCursor(prefix: string, cursor: string): TimeCursor | null {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 3 || parsed[0] !== prefix) return null;
    const [, iso, id] = parsed as [string, unknown, unknown];
    if (typeof iso !== 'string' || typeof id !== 'string' || !UUID.test(id)) return null;
    const at = new Date(iso);
    if (Number.isNaN(at.getTime()) || at.toISOString() !== iso) return null;
    return { at, id };
  } catch {
    return null;
  }
}
