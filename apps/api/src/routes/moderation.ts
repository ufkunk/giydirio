// K8 uçları: 15.1 şikayet, 16.1-16.7 moderasyon. Rol denetimi bölüm 16'nın her ucunda ilk iştir
// (`USER` → `403`, yol parametresi biçiminden de önce); kayıt görünürlüğü visibility.ts'tedir.
import {
  moderationPageQuerySchema,
  reportRequestSchema,
  type ModerationCasesResponse,
  type ReportResponse,
  type SuspendedUsersResponse,
} from '@kombin/contract';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.ts';
import { assertNoBody, parseOrThrow } from '../errors.ts';
import { encodeTimeCursor } from '../lib/cursor.ts';
import {
  assertModerator,
  DELETED_ACTOR_USERNAME,
  dismissCase,
  listCases,
  listSuspended,
  openCase,
  removeCaseShare,
  suspendCaseTarget,
  unsuspendUser,
} from '../moderation/cases.ts';
import { createReport } from '../moderation/reports.ts';
import { pathId, sessionOf, timeCursorOf } from './social.ts';

const CURSOR = { cases: 'm1', suspended: 'u1' } as const;

export async function moderationRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  // ---------- 15.1 Şikayet ----------
  app.post('/reports', { config: { auth: 'session' } }, async (request, reply) => {
    const { userId } = sessionOf(request);
    const body = parseOrThrow(reportRequestSchema, request.body);
    const result: ReportResponse = await createReport(ctx, userId, body);
    return reply.code(201).send(result);
  });

  // ---------- 16.1 Bekleyen kayıtlar ----------
  app.get('/moderation/cases', { config: { auth: 'session' } }, async (request) => {
    const { userId, role } = sessionOf(request);
    assertModerator(role);
    const query = parseOrThrow(moderationPageQuerySchema, request.query);
    const cursor = timeCursorOf(CURSOR.cases, query.cursor);
    const page = await listCases(ctx.prisma, userId, role, query.limit, cursor);
    return {
      items: page.items,
      nextCursor:
        page.hasMore && page.last
          ? encodeTimeCursor(CURSOR.cases, page.last.at, page.last.id)
          : null,
    } satisfies ModerationCasesResponse;
  });

  // ---------- 16.2 Kaydı aç ----------
  app.get('/moderation/cases/:caseId', { config: { auth: 'session' } }, async (request) => {
    const { userId, role } = sessionOf(request);
    assertModerator(role);
    return openCase(ctx, userId, role, pathId(request, 'caseId'));
  });

  // ---------- 16.3-16.5 Eylemler ----------
  const actions = {
    dismiss: dismissCase,
    'remove-share': removeCaseShare,
    suspend: suspendCaseTarget,
  } as const;
  for (const [path, handler] of Object.entries(actions)) {
    app.post(
      `/moderation/cases/:caseId/${path}`,
      { config: { auth: 'session' } },
      async (request) => {
        const { userId, role } = sessionOf(request);
        assertModerator(role);
        assertNoBody(request.body); // "Gövde yok" (1.5)
        return handler(ctx, userId, role, pathId(request, 'caseId'));
      },
    );
  }

  // ---------- 16.6 Askıdaki hesaplar ----------
  app.get('/moderation/suspended-users', { config: { auth: 'session' } }, async (request) => {
    const { role } = sessionOf(request);
    assertModerator(role);
    const query = parseOrThrow(moderationPageQuerySchema, request.query);
    const cursor = timeCursorOf(CURSOR.suspended, query.cursor);
    const rows = await listSuspended(ctx.prisma, query.limit, cursor);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        userId: row.id,
        username: row.username,
        displayName: row.display_name,
        suspendedAt: row.suspended_at.toISOString(),
        suspendedByUsername:
          row.suspended_by_username === DELETED_ACTOR_USERNAME ? null : row.suspended_by_username,
        suspendedByDeleted: row.suspended_by_username === DELETED_ACTOR_USERNAME,
        canUnsuspend: !row.suspended_was_moderator || role === 'OWNER',
      })),
      nextCursor:
        rows.length > query.limit && last
          ? encodeTimeCursor(CURSOR.suspended, last.suspended_at, last.id)
          : null,
    } satisfies SuspendedUsersResponse;
  });

  // ---------- 16.7 Askıyı kaldır ----------
  app.post(
    '/moderation/suspended-users/:userId/unsuspend',
    { config: { auth: 'session' } },
    async (request, reply) => {
      const { userId, role } = sessionOf(request);
      assertModerator(role);
      assertNoBody(request.body);
      await unsuspendUser(ctx, userId, role, pathId(request, 'userId'));
      return reply.code(204).send();
    },
  );
}
