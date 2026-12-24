// Bekleyen e-posta doğrulaması (sözleşme 5.2 "İstemcide bekleyen doğrulama", akis.md S-01 → H-03).
// Kayıttan (5.1) veya "Kodu yeniden gönder"den (5.3) dönen `{ email, challengeId, resendAvailableAt }`
// kod girilene veya 24 saat dolana kadar güvenli depoda tutulur (e-posta hassas sayılır;
// AsyncStorage'a yazılmaz). Başarılı doğrulamada, girişte, çıkışta ve 24 saat sonunda silinir.
//
// ŞİFRE BURADA YOKTUR ve hiçbir zaman eklenmez (H-03 kural (b), Ö-2): uygulama yeniden açılınca kod
// ekranı şifreyi boş alanla yeniden sorar.
import { timestampSchema, uuidSchema } from '@kombin/contract';
import { SECURE_KEYS, deleteSecure, readSecure, writeSecure } from '../session/secureStorage.ts';

/** Doğrulanmamış hesap 24 saatte silinir (KOMBIN-HESAP-01); kayıt da o kadar tutulur. */
export const PENDING_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;

export interface PendingVerification {
  readonly email: string;
  readonly challengeId: string;
  /** ISO zaman (sunucunun `resendAvailableAt`'i). */
  readonly resendAvailableAt: string;
  /** Kaydın ilk yazıldığı an (ms); 24 saat buradan sayılır, yeniden gönderme uzatmaz. */
  readonly savedAt: number;
}

let current: PendingVerification | null = null;

function isValid(value: unknown, now: number): value is PendingVerification {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.email === 'string' &&
    record.email.length > 0 &&
    uuidSchema.safeParse(record.challengeId).success &&
    timestampSchema.safeParse(record.resendAvailableAt).success &&
    typeof record.savedAt === 'number' &&
    now - record.savedAt < PENDING_VERIFICATION_TTL_MS &&
    record.savedAt <= now + 60_000 &&
    Object.keys(record).length === 4
  );
}

/** Açılışta bir kez: güvenli depodaki kayıt okunur; süresi dolmuş veya bozuk kayıt silinir. */
export async function loadPendingVerification(
  now: number = Date.now(),
): Promise<PendingVerification | null> {
  const raw = await readSecure(SECURE_KEYS.pendingVerification);
  current = null;
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isValid(parsed, now)) {
      current = parsed;
      return current;
    }
  } catch {
    // Okunamayan kayıt silinir.
  }
  await deleteSecure(SECURE_KEYS.pendingVerification);
  return null;
}

/** Bellekteki kayıt (24 saat dolduysa yok sayılır). */
export function getPendingVerification(now: number = Date.now()): PendingVerification | null {
  if (current && now - current.savedAt >= PENDING_VERIFICATION_TTL_MS) {
    void clearPendingVerification();
    return null;
  }
  return current;
}

/**
 * Yeni challenge kaydedilir. Aynı e-posta için önceki kaydın `savedAt`'i korunur (hesap kayıttan
 * 24 saat sonra silinir; yeniden gönderme süreyi uzatmaz).
 */
export async function savePendingVerification(
  value: { email: string; challengeId: string; resendAvailableAt: string },
  now: number = Date.now(),
): Promise<void> {
  const previous = getPendingVerification(now);
  const savedAt = previous && previous.email === value.email ? previous.savedAt : now;
  // Alanlar açıkça seçilir: çağıran nesnede başka alan (ör. şifre) olsa da depoya girmez.
  current = {
    email: value.email,
    challengeId: value.challengeId,
    resendAvailableAt: value.resendAvailableAt,
    savedAt,
  };
  try {
    await writeSecure(SECURE_KEYS.pendingVerification, JSON.stringify(current));
  } catch {
    // Güvenli depo yazılamazsa kayıt yalnız bu çalıştırmada bellekte kalır.
  }
}

export async function clearPendingVerification(): Promise<void> {
  current = null;
  await deleteSecure(SECURE_KEYS.pendingVerification);
}

let openOnLaunch = false;

/** Açılışta oturum yok ve bekleyen doğrulama var: giriş ekranı açılınca H-03'e geçilir (S-01 → H-03). */
export function markOpenVerificationOnLaunch(): void {
  openOnLaunch = true;
}

/** Bir kez okunur. */
export function takeOpenVerificationOnLaunch(): boolean {
  const value = openOnLaunch && getPendingVerification() !== null;
  openOnLaunch = false;
  return value;
}

/** Yalnız testler için. */
export function resetPendingVerificationForTests(): void {
  current = null;
  openOnLaunch = false;
}
