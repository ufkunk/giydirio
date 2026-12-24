// `codes` komutu (sözleşme 19.1; mimari 4.2 "Tahmin olasılığı", 4.3; şema 3.2):
//   list-capped               → son 2 günde günlük kod tavanına ulaşan adresler ve dizi uzunluğu.
//                               Sayaçlarda adres HMAC özetiyle durur; yalnız hesabı olan adresler
//                               `users.email`'in özetiyle eşleştirilip gösterilir.
//   reset-limits <e-posta>    → adresin günlük kod sayacı (`code_email_day`) ve `block-email`
//                               durdurması silinir. E-posta + IP sayaçları IP bilinmeden bulunamaz;
//                               onlar kendi pencerelerinde (saat/gün) düşer.
//   block-email <e-posta> --days <n> → adres için kod gönderimi `n` gün (1-30) durur; yeniden
//                               verilirse süre son komuttan sayılır (şema `code_email_blocks`).
import { emailSchema } from '@kombin/contract';
import { targetEmailHmac } from '../auth/keys.ts';
import type { Config } from '../config.ts';
import type { PrismaClient } from '../db.ts';
import { DAY_MS, utcDay, type Clock } from '../lib/clock.ts';
import { hmacSha256 } from '../lib/crypto.ts';
import { RULES } from '../rate-limit/rules.ts';

export const BLOCK_MAX_DAYS = 30;

export class CodesCommandError extends Error {
  constructor(
    message: string,
    readonly exitCode: 1 | 2 = 2,
  ) {
    super(message);
    this.name = 'CodesCommandError';
  }
}

export interface CodesDeps {
  prisma: PrismaClient;
  clock: Clock;
  config: Pick<Config, 'ipHmacKey' | 'codeHmacKey' | 'emailBlockHmacKey'>;
}

const USAGE =
  'Kullanım: codes list-capped | reset-limits <e-posta> | block-email <e-posta> --days <n>';

function parseEmail(value: string | undefined): string {
  const parsed = emailSchema.safeParse(value ?? '');
  if (!parsed.success) throw new CodesCommandError('Geçersiz e-posta adresi');
  return parsed.data;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a).equals(Buffer.from(b));
}

async function listCapped(deps: CodesDeps): Promise<string[]> {
  const now = deps.clock.now();
  const yesterday = utcDay(new Date(now.getTime() - DAY_MS));
  const streaks = await deps.prisma.$queryRaw<
    { target_email_hmac: Uint8Array; streak_days: number; last_capped_on: Date }[]
  >`
    SELECT target_email_hmac, streak_days, last_capped_on FROM email_code_cap_streaks
     WHERE last_capped_on >= ${yesterday}::date
     ORDER BY streak_days DESC, last_capped_on DESC`;
  if (streaks.length === 0) return ['Son 2 günde günlük kod tavanına ulaşan adres yok'];
  // Kullanıcı sayısı küçük (kapalı ölçek); adresler bellekte özetlenip eşleştirilir.
  const users = await deps.prisma.$queryRaw<{ email: string }[]>`SELECT email FROM users`;
  const hashed = users.map((u) => ({ email: u.email, h: targetEmailHmac(deps.config, u.email) }));
  const lines = [`Tavana ulaşan adres: ${streaks.length}`];
  for (const s of streaks) {
    const match = hashed.find((u) => sameBytes(u.h, s.target_email_hmac));
    const who = match ? match.email : '(hesabı olmayan adres)';
    lines.push(`  ${who}: ${s.streak_days} gün üst üste, son gün ${utcDay(s.last_capped_on)}`);
  }
  return lines;
}

async function resetLimits(deps: CodesDeps, email: string): Promise<string[]> {
  // Sayaç anahtarı `RateLimiter.keyHash` ile aynı: `TARGET_EMAIL` türü ham adresin HMAC'i.
  const counterKey = hmacSha256(deps.config.ipHmacKey, email);
  const emailH = targetEmailHmac(deps.config, email);
  const [counters, blocks] = await deps.prisma.$transaction([
    deps.prisma.$executeRaw`
      DELETE FROM rate_limit_counters
       WHERE rule = ${RULES.codeEmailDay.name} AND key_hash = ${counterKey}`,
    deps.prisma.$executeRaw`DELETE FROM code_email_blocks WHERE target_email_hmac = ${emailH}`,
  ]);
  return [
    `Sıfırlandı: günlük kod sayacı ${counters > 0 ? 'silindi' : 'yoktu'}, ` +
      `kod durdurması ${blocks > 0 ? 'kaldırıldı' : 'yoktu'}`,
  ];
}

async function blockEmail(deps: CodesDeps, email: string, days: number): Promise<string[]> {
  const now = deps.clock.now();
  const until = new Date(now.getTime() + days * DAY_MS);
  await deps.prisma.$executeRaw`
    INSERT INTO code_email_blocks (target_email_hmac, blocked_until, created_at)
    VALUES (${targetEmailHmac(deps.config, email)}, ${until}, ${now})
    ON CONFLICT (target_email_hmac)
      DO UPDATE SET blocked_until = EXCLUDED.blocked_until, created_at = EXCLUDED.created_at`;
  return [`Kod gönderimi durduruldu: ${days} gün (bitiş ${until.toISOString()})`];
}

export async function runCodes(deps: CodesDeps, args: readonly string[]): Promise<string[]> {
  const [sub, ...rest] = args;
  switch (sub) {
    case 'list-capped':
      if (rest.length > 0) throw new CodesCommandError(USAGE);
      return listCapped(deps);
    case 'reset-limits':
      if (rest.length !== 1) throw new CodesCommandError(USAGE);
      return resetLimits(deps, parseEmail(rest[0]));
    case 'block-email': {
      if (rest.length !== 3 || rest[1] !== '--days') throw new CodesCommandError(USAGE);
      const email = parseEmail(rest[0]);
      const raw = rest[2]!;
      const days = /^\d{1,2}$/.test(raw) ? Number(raw) : NaN;
      if (!Number.isInteger(days) || days < 1 || days > BLOCK_MAX_DAYS) {
        throw new CodesCommandError(`--days 1-${BLOCK_MAX_DAYS} arası tam sayı olmalı`);
      }
      return blockEmail(deps, email, days);
    }
    default:
      throw new CodesCommandError(USAGE);
  }
}
