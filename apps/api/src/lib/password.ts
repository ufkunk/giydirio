// Şifre özeti: argon2id (mimari 4.1; Tomodachi ile aynı parametre ailesi). Olmayan hesapta da
// doğrulama, açılışta bir kez üretilmiş sahte özete karşı çalışır (hesap yok / şifre yanlış aynı süre).
import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';

export interface Argon2Params {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
}

/** OWASP önerisi (19 MiB, t=2, p=1); Tomodachi `apps/api/src/lib/password.ts` ile aynı. */
export const PRODUCTION_ARGON2: Argon2Params = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  /** `hash` `null` ise sahte özete karşı doğrular ve her zaman `false` döner. */
  verify(hash: string | null, password: string): Promise<boolean>;
}

export function createPasswordHasher(params: Argon2Params = PRODUCTION_ARGON2): PasswordHasher {
  const options = { type: argon2.argon2id as 2, ...params };
  const dummyHash = argon2.hash(randomBytes(24).toString('base64url'), options);
  return {
    hash: (password) => argon2.hash(password, options),
    async verify(hash, password) {
      const target = hash ?? (await dummyHash);
      let ok: boolean;
      try {
        ok = await argon2.verify(target, password);
      } catch {
        ok = false;
      }
      return hash !== null && ok;
    },
  };
}
