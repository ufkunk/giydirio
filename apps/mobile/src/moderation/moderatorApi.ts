// Moderatör istekleri (sözleşme 16.1-16.7; yalnız MODERATOR / OWNER, `USER` her uçta 403).
// Yanıtlar katı doğrulanmaz (1.1 ileriye uyum): ekranın dayandığı alanlar denetlenir, biçimi bozuk
// satır atlanır. Şikayet edenin kimliği hiçbir yanıtta yoktur, istemci de aramaz.
//
// Önbellek (KOMBIN-NFR-02, g6-ayarlar-9 notu "kapsamdaki içerik cihaza yazılmaz"): bütün anahtarlar
// `['moderation', …]` ile başlar; kalıcı önbelleğe yazılmaz (query/queryClient.ts) ve ekran
// kapanınca bellekten de düşer (`gcTime: 0`). Medya önbelleksiz yüklenir (ShareImage `noCache`).
import type {
  CaseTargetType,
  ConflictFlag,
  MediaRef,
  ModerationActionName,
  ReportReason,
} from '@kombin/contract';
import { apiRequest } from '../api/client.ts';
import { LIST_PAGE_LIMIT, type Page } from '../wear/api.ts';

export const MODERATION_KEYS = {
  root: ['moderation'] as const,
  cases: ['moderation', 'cases'] as const,
  case: (id: string) => ['moderation', 'case', id] as const,
  suspended: ['moderation', 'suspended'] as const,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

function asTarget(value: unknown): CaseTargetType | null {
  return value === 'SHARE' || value === 'USER' ? value : null;
}

function asConflict(value: unknown): ConflictFlag {
  return value === 'ABOUT_SELF' || value === 'OWN_REPORT' ? value : 'NONE';
}

function asMedia(value: unknown): MediaRef | null {
  if (!isRecord(value) || typeof value.mediaId !== 'string' || !Array.isArray(value.sizes)) {
    return null;
  }
  const sizes = value.sizes.filter(
    (size): size is 'small' | 'large' => size === 'small' || size === 'large',
  );
  if (sizes.length === 0) return null;
  const side = (raw: unknown) => (typeof raw === 'number' && raw > 0 ? Math.floor(raw) : null);
  return { mediaId: value.mediaId, width: side(value.width), height: side(value.height), sizes };
}

// ---------- Ortak alanlar ----------

export interface CaseCore {
  readonly id: string;
  readonly targetType: CaseTargetType;
  readonly targetUsername: string;
  readonly firstReportAt: string;
  readonly deadlineAt: string;
  readonly reportCount: number;
  readonly autoHidden: boolean;
  readonly contentDeleted: boolean;
  readonly conflictFlag: ConflictFlag;
}

function asCore(row: Record<string, unknown>): CaseCore | null {
  const targetType = asTarget(row.targetType);
  if (typeof row.id !== 'string' || !targetType) return null;
  return {
    id: row.id,
    targetType,
    targetUsername: str(row.targetUsername),
    firstReportAt: str(row.firstReportAt),
    deadlineAt: str(row.deadlineAt),
    reportCount: count(row.reportCount),
    autoHidden: row.autoHidden === true,
    contentDeleted: row.contentDeleted === true,
    conflictFlag: asConflict(row.conflictFlag),
  };
}

// ---------- 16.1 ----------

export interface CaseSummary extends CaseCore {
  readonly reasons: readonly { reason: ReportReason | (string & {}); count: number }[];
}

export async function fetchCases(
  cursor: string | null,
  signal?: AbortSignal,
): Promise<Page<CaseSummary>> {
  const params = [`limit=${LIST_PAGE_LIMIT}`];
  if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
  const data = await apiRequest<unknown>(`/moderation/cases?${params.join('&')}`, { signal });
  if (!isRecord(data) || !Array.isArray(data.items)) throw new Error('Beklenmeyen yanıt.');
  const items: CaseSummary[] = [];
  for (const row of data.items) {
    const core = isRecord(row) ? asCore(row) : null;
    if (!core || !isRecord(row)) continue;
    const reasons = Array.isArray(row.reasons)
      ? row.reasons
          .filter(isRecord)
          .map((entry) => ({ reason: str(entry.reason), count: count(entry.count) }))
          .filter((entry) => entry.reason !== '')
      : [];
    items.push({ ...core, reasons });
  }
  return { items, nextCursor: typeof data.nextCursor === 'string' ? data.nextCursor : null };
}

// ---------- 16.2 ----------

export interface CaseShare {
  readonly id: string;
  readonly caption: string;
  readonly createdAt: string;
  readonly photo: MediaRef | null;
  readonly items: readonly { copy: MediaRef; category: string; position: number }[];
}

export interface CaseReport {
  readonly reason: string;
  readonly description: string;
  readonly createdAt: string;
  readonly friendRequests30d: number | null;
}

export interface CaseDetail extends CaseCore {
  readonly share: CaseShare | null;
  readonly user: { username: string; displayName: string; shares: readonly CaseShare[] } | null;
  readonly reports: readonly CaseReport[];
  readonly availableActions: readonly ModerationActionName[];
  /**
   * Hedef hesap moderatör mü (16.2, rev. 1.12.3; zorunlu alan). Askıya alma onayında "Moderatörlük
   * yetkisi de kalkar." cümlesi için; alan yoksa / bozuksa `false` (cümle yazılmaz).
   */
  readonly targetIsModerator: boolean;
}

function asShare(value: unknown): CaseShare | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null;
  const items = Array.isArray(value.items)
    ? value.items
        .filter(isRecord)
        .map((item) => ({
          copy: asMedia(item.copy),
          category: str(item.category),
          position: count(item.position),
        }))
        .filter((item): item is CaseShare['items'][number] => item.copy !== null)
        .sort((a, b) => a.position - b.position)
    : [];
  return {
    id: value.id,
    caption: str(value.caption),
    createdAt: str(value.createdAt),
    photo: asMedia(value.photo),
    items,
  };
}

const ACTIONS: readonly ModerationActionName[] = ['DISMISS', 'REMOVE_SHARE', 'SUSPEND'];

/** Her başarılı çağrı sunucuda bir görüntüleme kaydı yazar (`VIEW_CASE`); kendiliğinden yinelenmez. */
export async function fetchCase(id: string, signal?: AbortSignal): Promise<CaseDetail> {
  const data = await apiRequest<unknown>(`/moderation/cases/${encodeURIComponent(id)}`, {
    signal,
  });
  const row = isRecord(data) && isRecord(data.case) ? data.case : null;
  const core = row ? asCore(row) : null;
  if (!row || !core) throw new Error('Beklenmeyen yanıt.');
  const user = isRecord(row.user)
    ? {
        username: str(row.user.username),
        displayName: str(row.user.displayName),
        shares: Array.isArray(row.user.shares)
          ? row.user.shares.map(asShare).filter((share): share is CaseShare => share !== null)
          : [],
      }
    : null;
  const reports = Array.isArray(row.reports)
    ? row.reports.filter(isRecord).map((report) => ({
        reason: str(report.reason),
        description: str(report.description),
        createdAt: str(report.createdAt),
        friendRequests30d:
          typeof report.friendRequests30d === 'number' ? count(report.friendRequests30d) : null,
      }))
    : [];
  const listed = Array.isArray(row.availableActions) ? row.availableActions : [];
  return {
    ...core,
    share: asShare(row.share),
    user,
    reports,
    // Sabit sıra (maket KARAR): Reddet, Kaldır, Askıya al. Bilinmeyen eylem çizilmez.
    availableActions: ACTIONS.filter((action) => listed.includes(action)),
    targetIsModerator: row.targetIsModerator === true,
  };
}

// ---------- 16.3-16.5 ----------

const ACTION_PATHS: Record<ModerationActionName, string> = {
  DISMISS: 'dismiss',
  REMOVE_SHARE: 'remove-share',
  SUSPEND: 'suspend',
};

export async function runCaseAction(id: string, action: ModerationActionName): Promise<void> {
  await apiRequest<unknown>(`/moderation/cases/${encodeURIComponent(id)}/${ACTION_PATHS[action]}`, {
    method: 'POST',
  });
}

// ---------- 16.6 / 16.7 ----------

export interface SuspendedUser {
  /** Satır anahtarı: askıdaki kişinin kimliği. */
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly suspendedAt: string;
  readonly suspendedByUsername: string | null;
  /** rev. 1.12.10: askıyı açan moderatör hesabını sildi (ad `null` gelir). */
  readonly suspendedByDeleted: boolean;
  readonly canUnsuspend: boolean;
}

export async function fetchSuspended(
  cursor: string | null,
  signal?: AbortSignal,
): Promise<Page<SuspendedUser>> {
  const params = [`limit=${LIST_PAGE_LIMIT}`];
  if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
  const data = await apiRequest<unknown>(`/moderation/suspended-users?${params.join('&')}`, {
    signal,
  });
  if (!isRecord(data) || !Array.isArray(data.items)) throw new Error('Beklenmeyen yanıt.');
  const items: SuspendedUser[] = [];
  for (const row of data.items) {
    if (!isRecord(row) || typeof row.userId !== 'string') continue;
    items.push({
      id: row.userId,
      username: str(row.username),
      displayName: str(row.displayName),
      suspendedAt: str(row.suspendedAt),
      suspendedByUsername:
        typeof row.suspendedByUsername === 'string' && row.suspendedByUsername !== ''
          ? row.suspendedByUsername
          : null,
      // Alan yoksa / bozuksa `false` (eski sunucu: "bilinmiyor" gösterilir).
      suspendedByDeleted: row.suspendedByDeleted === true,
      // Alan yoksa / bozuksa düğme gösterilmez (yetkisiz eylem çizilmez).
      canUnsuspend: row.canUnsuspend === true,
    });
  }
  return { items, nextCursor: typeof data.nextCursor === 'string' ? data.nextCursor : null };
}

/** `204`. */
export async function unsuspendUser(userId: string): Promise<void> {
  await apiRequest<void>(`/moderation/suspended-users/${encodeURIComponent(userId)}/unsuspend`, {
    method: 'POST',
  });
}
