// Rol komutları (sözleşme 19.1; requirements karar 20: sahip + en çok 2 moderatör; mimari 7.2):
//   grant-moderator <ad>  → rol MODERATOR (kilit 2002 altında sayım; sahip hariç 2 moderatör varsa hata)
//   revoke-moderator <ad> → rol USER
//   set-owner <ad>        → tek sahip; eski sahip önce USER
// Yetkili rol alan hesabın mevcut oturumları en çok 14 güne çekilir (1.2: moderatör/sahip oturumu
// girişten 14 gün mutlak). Askıdaki veya e-postası doğrulanmamış hesaba rol verilmez.
import { SESSION, usernameSchema } from '@kombin/contract';
import type { PrismaClient, Tx } from '../db.ts';
import { DAY_MS, type Clock } from '../lib/clock.ts';
import { withTx } from '../lib/tx.ts';

/** Sahip hariç en çok moderatör sayısı (karar 20). */
export const MAX_MODERATORS = 2;
/** Sözleşme 1.10 advisory kilit ad alanı: moderatör atama. */
export const MODERATOR_LOCK_NAMESPACE = 2002;

export class RoleCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoleCommandError';
  }
}

export interface RoleDeps {
  prisma: PrismaClient;
  clock: Clock;
}

interface TargetRow {
  id: string;
  username: string;
  role: 'USER' | 'MODERATOR' | 'OWNER';
  verified: boolean;
  suspended: boolean;
}

export function parseUsernameArg(args: readonly string[]): string {
  if (args.length !== 1) throw new RoleCommandError('Tek bir kullanıcı adı ver');
  const parsed = usernameSchema.safeParse(args[0]);
  if (!parsed.success) throw new RoleCommandError('Geçersiz kullanıcı adı');
  return parsed.data;
}

async function lockRoles(tx: Tx): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(${MODERATOR_LOCK_NAMESPACE}::int, 0)::text AS locked`;
}

async function loadTarget(tx: Tx, username: string): Promise<TargetRow> {
  const [row] = await tx.$queryRaw<TargetRow[]>`
    SELECT id, username, role::text AS role, email_verified_at IS NOT NULL AS verified,
           suspended_at IS NOT NULL AS suspended
      FROM users WHERE username_key = ${username.toLowerCase()} FOR UPDATE`;
  if (!row) throw new RoleCommandError('Bu kullanıcı adıyla hesap yok');
  return row;
}

function assertEligible(row: TargetRow): void {
  if (!row.verified) throw new RoleCommandError('E-postası doğrulanmamış hesaba rol verilmez');
  if (row.suspended) throw new RoleCommandError('Askıdaki hesaba rol verilmez');
}

/** Mevcut oturumların bitişi en çok `now + 14 gün` (mutlak). */
async function capSessions(tx: Tx, userId: string, now: Date): Promise<void> {
  const cap = new Date(now.getTime() + SESSION.privilegedAbsoluteDays * DAY_MS);
  await tx.$executeRaw`
    UPDATE sessions
       SET absolute_expires_at = LEAST(COALESCE(absolute_expires_at, ${cap}::timestamptz), ${cap}::timestamptz),
           expires_at = LEAST(expires_at, ${cap}::timestamptz)
     WHERE user_id = ${userId}::uuid`;
}

export type RoleResult = { changed: boolean; message: string };

export async function grantModerator(deps: RoleDeps, username: string): Promise<RoleResult> {
  const now = deps.clock.now();
  return withTx(deps.prisma, async (tx) => {
    await lockRoles(tx);
    const target = await loadTarget(tx, username);
    if (target.role === 'OWNER') throw new RoleCommandError('Bu hesap sahip; rolü değişmez');
    if (target.role === 'MODERATOR') {
      return { changed: false, message: `${target.username} zaten moderatör` };
    }
    assertEligible(target);
    const [count] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM users WHERE role = 'MODERATOR'`;
    if ((count?.n ?? 0) >= MAX_MODERATORS) {
      throw new RoleCommandError(
        `En çok ${MAX_MODERATORS} moderatör olabilir; önce birinin rolünü kaldır (revoke-moderator)`,
      );
    }
    await tx.$executeRaw`
      UPDATE users SET role = 'MODERATOR', updated_at = ${now} WHERE id = ${target.id}::uuid`;
    await capSessions(tx, target.id, now);
    return { changed: true, message: `${target.username} artık moderatör` };
  });
}

export async function revokeModerator(deps: RoleDeps, username: string): Promise<RoleResult> {
  const now = deps.clock.now();
  return withTx(deps.prisma, async (tx) => {
    await lockRoles(tx);
    const target = await loadTarget(tx, username);
    if (target.role === 'OWNER') {
      throw new RoleCommandError('Bu hesap sahip; sahipliği set-owner ile başkasına devret');
    }
    if (target.role === 'USER') {
      return { changed: false, message: `${target.username} zaten moderatör değil` };
    }
    await tx.$executeRaw`
      UPDATE users SET role = 'USER', updated_at = ${now} WHERE id = ${target.id}::uuid`;
    return { changed: true, message: `${target.username} artık moderatör değil` };
  });
}

export async function setOwner(deps: RoleDeps, username: string): Promise<RoleResult> {
  const now = deps.clock.now();
  return withTx(deps.prisma, async (tx) => {
    await lockRoles(tx);
    const target = await loadTarget(tx, username);
    if (target.role === 'OWNER') {
      return { changed: false, message: `${target.username} zaten sahip` };
    }
    assertEligible(target);
    // Tek sahip dizini (`users_single_owner_key`): eski sahip önce USER olur.
    const previous = await tx.$queryRaw<{ username: string }[]>`
      UPDATE users SET role = 'USER', updated_at = ${now}
       WHERE role = 'OWNER' RETURNING username`;
    await tx.$executeRaw`
      UPDATE users SET role = 'OWNER', updated_at = ${now} WHERE id = ${target.id}::uuid`;
    await capSessions(tx, target.id, now);
    const was = previous[0] ? ` (önceki sahip ${previous[0].username} artık kullanıcı)` : '';
    return { changed: true, message: `${target.username} artık sahip${was}` };
  });
}
