// Kurulum kimliği (`X-Install-Id`, sözleşme 1.3): kurulumda bir kez üretilen rastgele UUID v4,
// güvenli depoda. Yalnız auth uçlarında ve 8.1/8.10/8.11'de gönderilir; hata kaydına (17.1) ve
// başka uçlara gönderilmez. Kullanımı M2/M3'te.
import { randomUUID } from 'expo-crypto';
import { uuidSchema } from '@kombin/contract';
import { SECURE_KEYS, readSecure, writeSecure } from './secureStorage.ts';

let cached: string | null = null;

export async function getInstallId(): Promise<string> {
  if (cached) return cached;
  const stored = await readSecure(SECURE_KEYS.installId);
  if (stored && uuidSchema.safeParse(stored).success) {
    cached = stored;
    return stored;
  }
  const created = randomUUID().toLowerCase();
  await writeSecure(SECURE_KEYS.installId, created);
  cached = created;
  return created;
}

/** Yalnız testler için. */
export function resetInstallIdCacheForTests(): void {
  cached = null;
}
