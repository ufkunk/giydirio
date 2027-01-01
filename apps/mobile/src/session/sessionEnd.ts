// Biten oturumun kalıcı kaydı (S-300; mimari 8.5). Silme uygulama kapanınca yarıda kalabilir; kayıt
// jeton silinmeden ÖNCE yazılır ki sonraki açılış kaldığı yerden tamamlasın
// (userData.openStoredSession).
//
// - `expired`: oturum `401` ile düştü (`at`). Jeton, sorgu ve görsel önbelleği silinir; gönderilmemiş
//   yükleme ve paylaşım kuyrukları en çok `UNSENT_MAX_AGE_MS` bekler.
// - `wipe`: çıkış, hesap silme, farklı kullanıcı girişi ya da süre dolması. Her şey silinir.
// Giriş tamamlanınca ve silme bitince kayıt kalkar.
import { FUTURE_TOLERANCE_MS } from '../query/persister.ts';
import { SECURE_KEYS, deleteSecure, readSecureResult, writeSecure } from './secureStorage.ts';

export const UNSENT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Silinemeyen kaydın yerine yazılır: "kayıt yok" demektir. */
const CLEARED = 'cleared';

export type SessionEnd =
  | {
      readonly kind: 'expired';
      /** Oturumun düştüğü an (ms). */
      readonly at: number;
      /** Denetimlerde görülen en ileri saat (ms): saatin geri alındığı bununla anlaşılır. */
      readonly seenAt: number;
    }
  | { readonly kind: 'wipe' };

/** `ok: false`: güvenli depo okunamadı; kayıt var mı bilinmiyor. */
export interface SessionEndRead {
  readonly ok: boolean;
  readonly value: SessionEnd | null;
}

function parse(raw: string): SessionEnd {
  try {
    const { kind, at, seenAt } = JSON.parse(raw) as Record<string, unknown>;
    if (kind === 'expired' && typeof at === 'number' && typeof seenAt === 'number') {
      return { kind, at, seenAt };
    }
  } catch {
    // Bozuk kayıt: aşağıda.
  }
  // Yaşı bilinemeyen kayıt beklemez.
  return { kind: 'wipe' };
}

export async function readSessionEnd(): Promise<SessionEndRead> {
  const raw = await readSecureResult(SECURE_KEYS.sessionEnd);
  if (!raw.ok) return { ok: false, value: null };
  if (raw.value === null || raw.value === CLEARED) return { ok: true, value: null };
  return { ok: true, value: parse(raw.value) };
}

/** Yazılamazsa akış durmaz; silme yine yapılır, kayıt sonraki denetimde yeniden denenir. */
export async function writeSessionEnd(end: SessionEnd): Promise<void> {
  await writeSecure(SECURE_KEYS.sessionEnd, JSON.stringify(end)).catch(() => undefined);
}

/**
 * Giriş: kayıt kalkar. Silinemezse üzerine yazılır; kalan kayıt yeni oturumu sonraki açılışta
 * kapatırdı. `false`: ikisi de olmadı.
 */
export async function clearSessionEnd(): Promise<boolean> {
  if (await deleteSecure(SECURE_KEYS.sessionEnd)) return true;
  return writeSecure(SECURE_KEYS.sessionEnd, CLEARED).then(
    () => true,
    () => false,
  );
}

/**
 * Kuyruklar silinmeli mi? Saat geri alındıysa geçen süre bilinemez ve bekleme sonsuza uzayabilirdi;
 * o zaman da silinir (kalıcı önbellekteki geleceğe tarihli veri kuralıyla aynı pay, persister.ts).
 */
export function mustWipe(end: SessionEnd, now: number = Date.now()): boolean {
  if (end.kind === 'wipe') return true;
  return now - end.at >= UNSENT_MAX_AGE_MS || now < end.seenAt - FUTURE_TOLERANCE_MS;
}

let chain: Promise<unknown> = Promise.resolve();

/**
 * Oturum açma, düşme ve silme adımları birbirine karışmasın diye sırayla çalışır: `401` temizliği
 * sürerken yapılan giriş onun bitmesini bekler.
 */
export function runSessionTask<T>(task: () => Promise<T>): Promise<T> {
  const result = chain.then(task);
  chain = result.catch(() => undefined);
  return result;
}
