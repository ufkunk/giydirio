// Moderatörün açık kaydı görmesi (şema 4.4, sözleşme 16 "Kaydı kim görür"). Tek tanım: 6.8 rozet
// sayısı (K7), 16.1 liste, 16.2 detay ve 9.1 moderatör medya dalı (K8) bu parçayı kullanır; ayrı bir
// sayım kuralı yazılmaz.
import type { Role } from '@kombin/contract';
import { Prisma } from '../db.ts';
import type { Db } from '../social/access.ts';

/**
 * `c` takma adlı `moderation_cases` satırı `$me` (rolü `role`) için görünür mü? Rol `USER` ise hiçbir
 * kayıt görünmez. Sahip hakkındaki kayıt yalnız sahibe (`ABOUT_SELF`); diğerlerinde hedef ben değilim
 * ve kayıtta şikayetim yok; sahip istisnası (`OWN_REPORT`): sahibin şikayetçi olduğu kaydı görebilecek
 * başka `MODERATOR` yoksa sahip görür.
 */
export function caseVisibleSql(me: string, role: Role, c = 'c'): Prisma.Sql {
  if (role === 'USER') return Prisma.sql`FALSE`;
  const cs = Prisma.raw(c);
  const isOwner = role === 'OWNER';
  const aboutOwner = Prisma.sql`EXISTS (SELECT 1 FROM users o
    WHERE o.id = ${cs}.target_user_id AND o.role = 'OWNER')`;
  const iReported = Prisma.sql`EXISTS (SELECT 1 FROM reports r
    WHERE r.case_id = ${cs}.id AND r.reporter_id = ${me}::uuid)`;
  const otherModeratorCanSee = Prisma.sql`EXISTS (SELECT 1 FROM users mu
    WHERE mu.role = 'MODERATOR' AND mu.id <> ${me}::uuid
      AND mu.id IS DISTINCT FROM ${cs}.target_user_id
      AND NOT EXISTS (SELECT 1 FROM reports r2 WHERE r2.case_id = ${cs}.id AND r2.reporter_id = mu.id))`;
  const normal = Prisma.sql`(${cs}.target_user_id IS DISTINCT FROM ${me}::uuid AND NOT ${iReported})`;
  const ownReport = isOwner
    ? Prisma.sql`(${iReported} AND NOT ${otherModeratorCanSee})`
    : Prisma.sql`FALSE`;
  const aboutSelf = isOwner ? Prisma.sql`${cs}.target_user_id = ${me}::uuid` : Prisma.sql`FALSE`;
  return Prisma.sql`(${cs}.status = 'OPEN' AND CASE WHEN ${aboutOwner} THEN ${aboutSelf}
    ELSE (${normal} OR ${ownReport}) END)`;
}

/**
 * 9.1 moderatör medya dalı (şema 4.4 "Medya kapsamı"): `s` takma adlı paylaşımı kapsayan (kaydın
 * paylaşımı veya kullanıcı kaydındaki `report_shares`), bana görünen açık bir kaydı kendim açtım
 * (`VIEW_CASE`). Paylaşımın görünürlüğü (`AUTO_HIDDEN`, `SUSPENSION_HIDDEN`) bu dalı etkilemez.
 */
export function moderatorCanSeeShareSql(me: string, role: Role, s = 's'): Prisma.Sql {
  if (role === 'USER') return Prisma.sql`FALSE`;
  const share = Prisma.raw(s);
  return Prisma.sql`EXISTS (SELECT 1 FROM moderation_cases mc
    WHERE ${caseVisibleSql(me, role, 'mc')}
      AND (mc.share_id = ${share}.id
           OR EXISTS (SELECT 1 FROM report_shares rs JOIN reports rr ON rr.id = rs.report_id
                       WHERE rr.case_id = mc.id AND rs.share_id = ${share}.id))
      AND EXISTS (SELECT 1 FROM moderation_actions ma
                   WHERE ma.case_id = mc.id AND ma.actor_id = ${me}::uuid
                     AND ma.action = 'VIEW_CASE'))`;
}

/** 6.8 `openModerationCases`: `USER` için `null`; yetkiliye görünen açık kayıt sayısı (en çok `cap`). */
export async function countVisibleOpenCases(
  db: Db,
  me: string,
  role: Role,
  cap: number,
): Promise<number | null> {
  if (role === 'USER') return null;
  const [row] = await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM (
      SELECT 1 FROM moderation_cases c
       WHERE c.status = 'OPEN' AND ${caseVisibleSql(me, role)}
       LIMIT ${cap}) x`;
  return row?.n ?? 0;
}
