// 16.x Moderasyon (KOMBIN-MODERASYON-03, KOMBIN-NFR-02; sözleşme 16, şema 3.8, 4.4, 4.7). Kaydın
// görünürlüğü tek tanımdan (visibility.ts `caseVisibleSql`) okunur; eylem yetkileri (sahibin
// paylaşımı, moderatörün askısı) `users.role` okunarak burada denetlenir.
//
// Eylem transaction'larında kilit sırası (şema 4.7): hedefin `users` satırı (askıda `FOR NO KEY
// UPDATE`, reddet/kaldır'da `FOR KEY SHARE`) → `shares` →
// açık `moderation_cases`. Kayıt önce kilitsiz okunur (hangi satırların kilitleneceği), sonra sırayla
// kilitlenip yeniden okunur: bu arada başka moderatör sonuçlandırdıysa `409 CASE_CLOSED`.
import type {
  CaseOutcome,
  ConflictFlag,
  MediaRef,
  ModerationActionName,
  ModerationCaseDetailResponse,
  ModerationCaseResultResponse,
  ModerationCaseSummary,
  ModerationShare,
  ReportReason,
  Role,
  Share,
} from '@kombin/contract';
import type { AppContext } from '../context.ts';
import { Prisma, type Tx } from '../db.ts';
import { ApiError } from '../errors.ts';
import { HOUR_MS } from '../lib/clock.ts';
import type { TimeCursor } from '../lib/cursor.ts';
import { withTx } from '../lib/tx.ts';
import type { Db } from '../social/access.ts';
import { caseVisibleSql } from './visibility.ts';

/** `deadlineAt = firstReportAt + 24 saat` (16.1). */
export const CASE_DEADLINE_MS = 24 * HOUR_MS;

/**
 * Silinen moderatörün açık `SUSPEND_ACCOUNT` satırlarında `actor_username` yerine yazılan işaret
 * (sözleşme 16.6 rev. 1.12.10, Y1o K-1). Askı sürdükçe saklama başlamadığından ad, silmeden 2 yıllık
 * kilidi (karar 57) aşıp saklanmasın diye ad bununla değiştirilir. `actor_username` `MODERATOR`
 * satırında NOT NULL olmak zorunda (`moderation_actions_actor_chk`); işaret kullanıcı adı biçimine
 * (`^[A-Za-z0-9_]{3,20}$`) uymadığından gerçek bir adla karışmaz.
 */
export const DELETED_ACTOR_USERNAME = '[deleted]';

/** 16.x bütün uçları: `USER` → `403 FORBIDDEN`. */
export function assertModerator(role: Role): void {
  if (role !== 'MODERATOR' && role !== 'OWNER') throw new ApiError('FORBIDDEN');
}

/** `c` kaydı için bakanın işareti (sahip istisnaları; 16 "Kaydı kim görür"). */
function conflictFlagSql(me: string, c = 'c'): Prisma.Sql {
  const cs = Prisma.raw(c);
  return Prisma.sql`(CASE
    WHEN ${cs}.target_user_id = ${me}::uuid THEN 'ABOUT_SELF'
    WHEN EXISTS (SELECT 1 FROM reports fr WHERE fr.case_id = ${cs}.id AND fr.reporter_id = ${me}::uuid)
      THEN 'OWN_REPORT'
    ELSE 'NONE' END)`;
}

interface CaseRow {
  id: string;
  target_type: 'SHARE' | 'USER';
  target_username: string;
  first_report_at: Date;
  auto_hidden_at: Date | null;
  content_deleted_at: Date | null;
  report_count: number;
  conflict_flag: ConflictFlag;
}

function caseSelectSql(me: string, extra: Prisma.Sql = Prisma.empty): Prisma.Sql {
  return Prisma.sql`
    SELECT c.id, c.target_type::text AS target_type, c.target_username, c.first_report_at,
           c.auto_hidden_at, c.content_deleted_at,
           (SELECT count(*)::int FROM reports rc WHERE rc.case_id = c.id) AS report_count,
           ${conflictFlagSql(me)} AS conflict_flag ${extra}
      FROM moderation_cases c`;
}

/** 16.1 `reasons`: nedene göre sayılar, çoktan aza (eşitte neden adına göre). */
const REASONS_SQL = Prisma.sql`, (SELECT coalesce(json_agg(json_build_object('reason', x.reason,
                                  'count', x.n) ORDER BY x.n DESC, x.reason), '[]'::json)
             FROM (SELECT rr.reason::text AS reason, count(*)::int AS n FROM reports rr
                    WHERE rr.case_id = c.id GROUP BY rr.reason) x) AS reasons`;

function caseCore(row: CaseRow) {
  return {
    id: row.id,
    targetType: row.target_type,
    targetUsername: row.target_username,
    firstReportAt: row.first_report_at.toISOString(),
    deadlineAt: new Date(row.first_report_at.getTime() + CASE_DEADLINE_MS).toISOString(),
    reportCount: row.report_count,
    autoHidden: row.auto_hidden_at !== null,
    contentDeleted: row.content_deleted_at !== null,
    conflictFlag: row.conflict_flag,
  };
}

// ---------- 16.1 Liste ----------

export interface CasePage {
  items: ModerationCaseSummary[];
  hasMore: boolean;
  last: TimeCursor | null;
}

/** 16.1: bana görünen açık kayıtlar, eskiden yeniye. Görüntüleme kaydı yazılmaz. */
export async function listCases(
  db: Db,
  me: string,
  role: Role,
  limit: number,
  cursor: TimeCursor | undefined,
): Promise<CasePage> {
  const after = cursor
    ? Prisma.sql`AND (c.first_report_at, c.id) > (${cursor.at}, ${cursor.id}::uuid)`
    : Prisma.empty;
  const rows = await db.$queryRaw<
    (CaseRow & { reasons: { reason: ReportReason; count: number }[] })[]
  >`
    ${caseSelectSql(me, REASONS_SQL)}
     WHERE c.status = 'OPEN' AND ${caseVisibleSql(me, role)} ${after}
     ORDER BY c.first_report_at ASC, c.id ASC
     LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => ({ ...caseCore(row), reasons: row.reasons })),
    hasMore: rows.length > limit,
    last: last ? { at: last.first_report_at, id: last.id } : null,
  };
}

// ---------- 16.2 Detay ----------

interface ModShareRow {
  id: string;
  caption: string;
  created_at: Date;
  photo_id: string | null;
  photo_width: number | null;
  photo_height: number | null;
}

/** Paylaşım içerikleri (açıklama, fotoğraf, kopyalar); görünürlükten bağımsız (kayıt kapsamı). */
async function loadModerationShares(db: Db, ids: readonly string[]): Promise<ModerationShare[]> {
  if (ids.length === 0) return [];
  const rows = await db.$queryRaw<ModShareRow[]>`
    SELECT s.id, s.caption, s.created_at, pm.id AS photo_id, pm.width AS photo_width,
           pm.height AS photo_height
      FROM shares s
      LEFT JOIN media_files pm ON pm.share_id = s.id AND pm.processed_at IS NOT NULL
     WHERE s.id = ANY(${[...ids]}::uuid[]) AND s.status = 'READY'
     ORDER BY s.created_at DESC, s.id DESC`;
  const copies = await db.$queryRaw<
    {
      share_id: string;
      category: Share['items'][number]['category'];
      position: number;
      media_id: string;
      width: number | null;
      height: number | null;
    }[]
  >`
    SELECT c.share_id, c.category::text AS category, c.position::int AS position,
           m.id AS media_id, m.width, m.height
      FROM share_item_copies c
      JOIN media_files m ON m.share_item_copy_id = c.id AND m.processed_at IS NOT NULL
     WHERE c.share_id = ANY(${[...ids]}::uuid[])
     ORDER BY c.share_id, c.position`;
  return rows.map((row) => {
    const photo: MediaRef | null = row.photo_id
      ? {
          mediaId: row.photo_id,
          width: row.photo_width,
          height: row.photo_height,
          sizes: ['small', 'large'],
        }
      : null;
    return {
      id: row.id,
      caption: row.caption,
      createdAt: row.created_at.toISOString(),
      photo,
      items: copies
        .filter((c) => c.share_id === row.id)
        .map((c) => ({
          copy: { mediaId: c.media_id, width: c.width, height: c.height, sizes: ['small'] },
          category: c.category,
          position: c.position,
        })),
    };
  });
}

interface CaseTargetRow {
  share_id: string | null;
  target_user_id: string | null;
  share_author_role: Role | null;
  target_role: Role | null;
}

async function caseTargets(tx: Tx, caseId: string): Promise<CaseTargetRow> {
  const [row] = await tx.$queryRaw<CaseTargetRow[]>`
    SELECT c.share_id, c.target_user_id,
           (SELECT a.role::text FROM shares s JOIN users a ON a.id = s.author_id
             WHERE s.id = c.share_id) AS share_author_role,
           (SELECT t.role::text FROM users t WHERE t.id = c.target_user_id) AS target_role
      FROM moderation_cases c WHERE c.id = ${caseId}::uuid`;
  if (!row) throw new ApiError('NOT_FOUND');
  return row;
}

/** 16.2 `availableActions` ve eylem uçlarının ortak kuralı. */
function actionsFor(
  role: Role,
  targetType: 'SHARE' | 'USER',
  targets: CaseTargetRow,
): ModerationActionName[] {
  const actions: ModerationActionName[] = ['DISMISS'];
  if (
    targetType === 'SHARE' &&
    targets.share_id !== null &&
    (targets.share_author_role !== 'OWNER' || role === 'OWNER')
  ) {
    actions.push('REMOVE_SHARE');
  }
  if (
    targets.target_user_id !== null &&
    targets.target_role !== 'OWNER' &&
    (targets.target_role !== 'MODERATOR' || role === 'OWNER')
  ) {
    actions.push('SUSPEND');
  }
  return actions;
}

async function myUsername(tx: Tx, me: string): Promise<string> {
  const [row] = await tx.$queryRaw<{ username: string }[]>`
    SELECT username FROM users WHERE id = ${me}::uuid`;
  if (!row) throw new ApiError('UNAUTHORIZED');
  return row.username;
}

/** 16.2: kaydı açar (`VIEW_CASE` yazılır) ve içeriği döner. */
export async function openCase(
  ctx: AppContext,
  me: string,
  role: Role,
  caseId: string,
): Promise<ModerationCaseDetailResponse> {
  const now = ctx.clock.now();
  return withTx(ctx.prisma, async (tx) => {
    const [row] = await tx.$queryRaw<CaseRow[]>`
      ${caseSelectSql(me)}
       WHERE c.id = ${caseId}::uuid AND c.status = 'OPEN' AND ${caseVisibleSql(me, role)}`;
    if (!row) throw new ApiError('NOT_FOUND');
    const username = await myUsername(tx, me);
    await tx.$executeRaw`
      INSERT INTO moderation_actions (case_id, action, actor_type, actor_id, actor_username,
                                      target_user_id, target_username, case_first_report_at,
                                      conflict_flag, created_at, retention_starts_at)
      SELECT c.id, 'VIEW_CASE', 'MODERATOR', ${me}::uuid, ${username}, c.target_user_id,
             c.target_username, c.first_report_at, ${row.conflict_flag}::"ConflictFlag",
             ${now}, ${now}
        FROM moderation_cases c WHERE c.id = ${caseId}::uuid`;
    const targets = await caseTargets(tx, caseId);
    const reports = await tx.$queryRaw<
      {
        reason: ReportReason;
        description: string;
        created_at: Date;
        friend_requests_30d: number | null;
      }[]
    >`
      SELECT reason::text AS reason, description, created_at, friend_requests_30d
        FROM reports WHERE case_id = ${caseId}::uuid ORDER BY created_at ASC, id ASC`;
    let share: ModerationShare | null = null;
    let user: ModerationCaseDetailResponse['case']['user'] = null;
    if (row.target_type === 'SHARE') {
      if (targets.share_id !== null) {
        share = (await loadModerationShares(tx, [targets.share_id]))[0] ?? null;
      }
    } else if (targets.target_user_id !== null) {
      const [target] = await tx.$queryRaw<{ username: string; display_name: string }[]>`
        SELECT username, display_name FROM users WHERE id = ${targets.target_user_id}::uuid`;
      const shareIds = await tx.$queryRaw<{ share_id: string }[]>`
        SELECT DISTINCT rs.share_id FROM report_shares rs JOIN reports r ON r.id = rs.report_id
         WHERE r.case_id = ${caseId}::uuid`;
      if (target) {
        user = {
          username: target.username,
          displayName: target.display_name,
          shares: await loadModerationShares(
            tx,
            shareIds.map((s) => s.share_id),
          ),
        };
      }
    }
    return {
      case: {
        ...caseCore(row),
        targetIsModerator: targets.target_role === 'MODERATOR',
        share,
        user,
        reports: reports.map((r) => ({
          reason: r.reason,
          description: r.description,
          createdAt: r.created_at.toISOString(),
          friendRequests30d: r.friend_requests_30d,
        })),
        availableActions: actionsFor(role, row.target_type, targets),
      },
    };
  });
}

// ---------- 16.3-16.5 Eylemler ----------

interface LockedCase {
  id: string;
  target_type: 'SHARE' | 'USER';
  status: 'OPEN' | 'RESOLVED';
  share_id: string | null;
  target_user_id: string | null;
  target_username: string;
  first_report_at: Date;
  conflict_flag: ConflictFlag;
}

/**
 * Kayıt "açık olsaydı bana görünür müydü?": sonuçlanmış kayıtta da `404` ile `409 CASE_CLOSED`
 * ayrımı yapılır (görmediğim kaydın sonuçlandığı sızmaz).
 */
async function visibleIfOpen(tx: Tx, me: string, role: Role, caseId: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT ${caseVisibleSql(me, role, 'v')} AS ok
      FROM (SELECT id, target_user_id, 'OPEN'::"CaseStatus" AS status
              FROM moderation_cases WHERE id = ${caseId}::uuid) v`;
  return row?.ok === true;
}

type ActionKind = 'DISMISS' | 'REMOVE_SHARE' | 'SUSPEND';

async function lockCase(
  tx: Tx,
  me: string,
  role: Role,
  caseId: string,
  kind: ActionKind,
): Promise<{ kase: LockedCase; targets: CaseTargetRow }> {
  if (!(await visibleIfOpen(tx, me, role, caseId))) throw new ApiError('NOT_FOUND');
  const pre = await caseTargets(tx, caseId);
  // Hedefin (paylaşım kaydında yazarın) `users` satırı `shares`'tan önce (K8 inceleme K-2): askıda
  // güncellenir; reddet/kaldır'da eylem satırı ve bildirimin FK denetimi aynı `FOR KEY SHARE`'i
  // alır, `shares`'tan sonra alınsaydı hesap silmeyle ters sırada beklenirdi.
  if (pre.target_user_id !== null) {
    if (kind === 'SUSPEND') {
      await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${pre.target_user_id}::uuid FOR NO KEY UPDATE`;
    } else {
      await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${pre.target_user_id}::uuid FOR KEY SHARE`;
    }
  }
  if (pre.share_id !== null) {
    await tx.$queryRaw`SELECT 1 FROM shares WHERE id = ${pre.share_id}::uuid FOR UPDATE`;
  }
  const [kase] = await tx.$queryRaw<LockedCase[]>`
    SELECT c.id, c.target_type::text AS target_type, c.status::text AS status, c.share_id,
           c.target_user_id, c.target_username, c.first_report_at,
           ${conflictFlagSql(me)} AS conflict_flag
      FROM moderation_cases c WHERE c.id = ${caseId}::uuid FOR UPDATE`;
  if (!kase) throw new ApiError('NOT_FOUND');
  if (kase.status !== 'OPEN') throw new ApiError('CASE_CLOSED');
  if (!(await visibleIfOpen(tx, me, role, caseId))) throw new ApiError('NOT_FOUND');
  return { kase, targets: await caseTargets(tx, caseId) };
}

async function resolveCase(
  tx: Tx,
  kase: LockedCase,
  me: string,
  username: string,
  outcome: CaseOutcome,
  now: Date,
): Promise<ModerationCaseResultResponse> {
  await tx.$executeRaw`
    UPDATE moderation_cases
       SET status = 'RESOLVED', outcome = ${outcome}::"CaseOutcome", resolved_at = ${now},
           resolved_by_id = ${me}::uuid, resolved_by_username = ${username}
     WHERE id = ${kase.id}::uuid`;
  return {
    case: { id: kase.id, status: 'RESOLVED', outcome, resolvedAt: now.toISOString() },
  };
}

async function writeAction(
  tx: Tx,
  input: {
    kase: LockedCase;
    me: string;
    username: string;
    action: 'DISMISS' | 'REMOVE_SHARE' | 'SUSPEND_ACCOUNT';
    shareRestored?: boolean;
    now: Date;
  },
): Promise<void> {
  const { kase, me, username, action, now } = input;
  const retention = action === 'SUSPEND_ACCOUNT' ? null : now;
  await tx.$executeRaw`
    INSERT INTO moderation_actions (case_id, action, actor_type, actor_id, actor_username,
                                    target_user_id, target_username, case_first_report_at,
                                    case_resolved_at, conflict_flag, share_restored, created_at,
                                    retention_starts_at)
    VALUES (${kase.id}::uuid, ${action}::"ModActionType", 'MODERATOR', ${me}::uuid, ${username},
            ${kase.target_user_id}::uuid, ${kase.target_username}, ${kase.first_report_at},
            ${now}, ${kase.conflict_flag}::"ConflictFlag", ${input.shareRestored === true},
            ${now}, ${retention}::timestamptz)`;
}

/** 16.3 Şikayeti reddet. */
export async function dismissCase(
  ctx: AppContext,
  me: string,
  role: Role,
  caseId: string,
): Promise<ModerationCaseResultResponse> {
  const now = ctx.clock.now();
  return withTx(ctx.prisma, async (tx) => {
    const { kase } = await lockCase(tx, me, role, caseId, 'DISMISS');
    const username = await myUsername(tx, me);
    let restored = 0;
    if (kase.share_id !== null) {
      restored = await tx.$executeRaw`
        UPDATE shares SET visibility = 'NORMAL', auto_hidden_at = NULL, updated_at = ${now}
         WHERE id = ${kase.share_id}::uuid AND visibility = 'AUTO_HIDDEN'`;
    }
    const result = await resolveCase(tx, kase, me, username, 'DISMISSED', now);
    await writeAction(tx, {
      kase,
      me,
      username,
      action: 'DISMISS',
      shareRestored: restored > 0,
      now,
    });
    return result;
  });
}

/** 16.4 Paylaşımı kaldır: paylaşım ve medyası silinir, paylaşana `SHARE_REMOVED` bildirimi. */
export async function removeCaseShare(
  ctx: AppContext,
  me: string,
  role: Role,
  caseId: string,
): Promise<ModerationCaseResultResponse> {
  const now = ctx.clock.now();
  return withTx(ctx.prisma, async (tx) => {
    const { kase, targets } = await lockCase(tx, me, role, caseId, 'REMOVE_SHARE');
    if (kase.target_type !== 'SHARE' || kase.share_id === null) {
      throw new ApiError('ACTION_NOT_AVAILABLE');
    }
    if (targets.share_author_role === 'OWNER' && role !== 'OWNER') {
      throw new ApiError('FORBIDDEN');
    }
    const username = await myUsername(tx, me);
    const [share] = await tx.$queryRaw<{ author_id: string }[]>`
      SELECT author_id FROM shares WHERE id = ${kase.share_id}::uuid`;
    const result = await resolveCase(tx, kase, me, username, 'SHARE_REMOVED', now);
    await writeAction(tx, { kase, me, username, action: 'REMOVE_SHARE', now });
    if (share) {
      await tx.$executeRaw`
        INSERT INTO notifications (recipient_id, type, share_id, actor_id, created_at, sort_at)
        VALUES (${share.author_id}::uuid, 'SHARE_REMOVED', NULL, NULL, ${now}, ${now})`;
    }
    // Fotoğraf, kopyalar, beğeniler ve bildirimler cascade (medya dosyaları silme kuyruğuyla).
    await tx.$executeRaw`DELETE FROM shares WHERE id = ${kase.share_id}::uuid`;
    return result;
  });
}

/** 16.5 Hesabı askıya al. Hedef zaten askıdaysa askı alanları ve oturumlar değişmez. */
export async function suspendCaseTarget(
  ctx: AppContext,
  me: string,
  role: Role,
  caseId: string,
): Promise<ModerationCaseResultResponse> {
  const now = ctx.clock.now();
  return withTx(ctx.prisma, async (tx) => {
    const { kase, targets } = await lockCase(tx, me, role, caseId, 'SUSPEND');
    if (kase.target_user_id === null) throw new ApiError('ACTION_NOT_AVAILABLE');
    if (
      targets.target_role === 'OWNER' ||
      (targets.target_role === 'MODERATOR' && role !== 'OWNER')
    ) {
      throw new ApiError('FORBIDDEN');
    }
    const username = await myUsername(tx, me);
    const suspended = await tx.$executeRaw`
      UPDATE users
         SET suspended_at = ${now}, suspended_by_id = ${me}::uuid,
             suspended_was_moderator = (role = 'MODERATOR'), role = 'USER'
       WHERE id = ${kase.target_user_id}::uuid AND suspended_at IS NULL`;
    if (suspended > 0) {
      await tx.$executeRaw`DELETE FROM sessions WHERE user_id = ${kase.target_user_id}::uuid`;
    }
    if (kase.share_id !== null) {
      await tx.$executeRaw`
        UPDATE shares SET visibility = 'SUSPENSION_HIDDEN', auto_hidden_at = NULL,
                          updated_at = ${now}
         WHERE id = ${kase.share_id}::uuid`;
    }
    const result = await resolveCase(tx, kase, me, username, 'ACCOUNT_SUSPENDED', now);
    await writeAction(tx, { kase, me, username, action: 'SUSPEND_ACCOUNT', now });
    return result;
  });
}

// ---------- 16.6 / 16.7 Askıdaki hesaplar ----------

export interface SuspendedRow {
  id: string;
  username: string;
  display_name: string;
  suspended_at: Date;
  suspended_by_username: string | null;
  suspended_was_moderator: boolean;
}

/** 16.6: en yeni askıdan eskiye. */
export async function listSuspended(
  db: Db,
  limit: number,
  cursor: TimeCursor | undefined,
): Promise<SuspendedRow[]> {
  const after = cursor
    ? Prisma.sql`AND (u.suspended_at, u.id) < (${cursor.at}, ${cursor.id}::uuid)`
    : Prisma.empty;
  return db.$queryRaw<SuspendedRow[]>`
    SELECT u.id, u.username, u.display_name, u.suspended_at, u.suspended_was_moderator,
           (SELECT a.actor_username FROM moderation_actions a
             WHERE a.target_user_id = u.id AND a.action = 'SUSPEND_ACCOUNT'
               AND a.retention_starts_at IS NULL
             ORDER BY a.created_at ASC, a.id ASC LIMIT 1) AS suspended_by_username
      FROM users u
     WHERE u.suspended_at IS NOT NULL ${after}
     ORDER BY u.suspended_at DESC, u.id DESC
     LIMIT ${limit + 1}`;
}

/** 16.7 Askıyı kaldır. */
export async function unsuspendUser(
  ctx: AppContext,
  me: string,
  role: Role,
  userId: string,
): Promise<void> {
  const now = ctx.clock.now();
  await withTx(ctx.prisma, async (tx) => {
    const [target] = await tx.$queryRaw<{ username: string; suspended_was_moderator: boolean }[]>`
      SELECT username, suspended_was_moderator FROM users
       WHERE id = ${userId}::uuid AND suspended_at IS NOT NULL FOR NO KEY UPDATE`;
    if (!target) throw new ApiError('NOT_FOUND');
    if (target.suspended_was_moderator && role !== 'OWNER') throw new ApiError('FORBIDDEN');
    const username = await myUsername(tx, me);
    await tx.$executeRaw`
      UPDATE users SET suspended_at = NULL, suspended_by_id = NULL, suspended_was_moderator = false
       WHERE id = ${userId}::uuid`;
    await tx.$executeRaw`
      UPDATE moderation_actions SET retention_starts_at = ${now}
       WHERE target_user_id = ${userId}::uuid AND action = 'SUSPEND_ACCOUNT'
         AND retention_starts_at IS NULL`;
    await tx.$executeRaw`
      INSERT INTO moderation_actions (action, actor_type, actor_id, actor_username, target_user_id,
                                      target_username, created_at, retention_starts_at)
      VALUES ('UNSUSPEND_ACCOUNT', 'MODERATOR', ${me}::uuid, ${username}, ${userId}::uuid,
              ${target.username}, ${now}, ${now})`;
  });
}
