// K8 sözleşme şemaları (15.1 şikayet, 16.x moderasyon, 4.3 panel durumu): neden-tür uyumu, ayrık
// birleşim ve yanıtların `strict` olması (moderatöre dönen yanıtta şikayet edenin kimliği olamaz).
import { describe, expect, it } from 'vitest';
import {
  moderationCaseDetailResponseSchema,
  opsStatusQuerySchema,
  opsStatusResponseSchema,
  reportRequestSchema,
  REPORT_REASONS,
  SHARE_REPORT_REASONS,
  USER_REPORT_REASONS,
} from '../src/index.ts';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

const UUID = '3b2f6c1e-8a51-4c6f-9d0e-2a7b5f4c1d90';
const TS = '2026-12-09T08:15:30.123Z';

describe('15.1 şikayet isteği', () => {
  it('paylaşım ve kullanıcı nedenleri ayrı; birleşim şemadaki enum', () => {
    for (const reason of SHARE_REPORT_REASONS) {
      expect(ok(reportRequestSchema, { targetType: 'SHARE', shareId: UUID, reason })).toBe(true);
    }
    for (const reason of USER_REPORT_REASONS) {
      expect(ok(reportRequestSchema, { targetType: 'USER', userId: UUID, reason })).toBe(true);
    }
    expect(new Set([...SHARE_REPORT_REASONS, ...USER_REPORT_REASONS])).toEqual(
      new Set(REPORT_REASONS),
    );
    expect(
      ok(reportRequestSchema, { targetType: 'SHARE', shareId: UUID, reason: 'INAPPROPRIATE_NAME' }),
    ).toBe(false);
    expect(
      ok(reportRequestSchema, { targetType: 'USER', userId: UUID, reason: 'NUDITY_SEXUAL' }),
    ).toBe(false);
  });

  it('yanlış hedef alanı, fazla alan, 500 üstü açıklama reddedilir; açıklama isteğe bağlı', () => {
    expect(ok(reportRequestSchema, { targetType: 'SHARE', userId: UUID, reason: 'SPAM' })).toBe(
      false,
    );
    expect(
      ok(reportRequestSchema, { targetType: 'SHARE', shareId: UUID, reason: 'SPAM', extra: 1 }),
    ).toBe(false);
    expect(
      ok(reportRequestSchema, {
        targetType: 'USER',
        userId: UUID,
        reason: 'OTHER',
        description: 'a'.repeat(501),
      }),
    ).toBe(false);
    expect(
      ok(reportRequestSchema, {
        targetType: 'USER',
        userId: UUID,
        reason: 'OTHER',
        description: 'Satır 1\nSatır 2',
      }),
    ).toBe(true);
  });
});

describe('16.2 kayıt detayı', () => {
  const detail = {
    case: {
      id: UUID,
      targetType: 'SHARE',
      targetUsername: 'ali_k',
      firstReportAt: TS,
      deadlineAt: TS,
      reportCount: 1,
      autoHidden: false,
      contentDeleted: false,
      conflictFlag: 'NONE',
      targetIsModerator: false,
      share: null,
      user: null,
      reports: [{ reason: 'SPAM', description: '', createdAt: TS, friendRequests30d: null }],
      availableActions: ['DISMISS'],
    },
  };
  it('geçerli detay; rapor satırına şikayet eden eklenirse reddedilir', () => {
    expect(ok(moderationCaseDetailResponseSchema, detail)).toBe(true);
    const leaked = structuredClone(detail);
    (leaked.case.reports[0] as Record<string, unknown>).reporterId = UUID;
    expect(ok(moderationCaseDetailResponseSchema, leaked)).toBe(false);
  });
  it('targetIsModerator zorunlu boolean (rev. 1.12.3)', () => {
    const moderatorTarget = structuredClone(detail);
    moderatorTarget.case.targetIsModerator = true;
    expect(ok(moderationCaseDetailResponseSchema, moderatorTarget)).toBe(true);
    const missing = structuredClone(detail) as { case: Record<string, unknown> };
    delete missing.case.targetIsModerator;
    expect(ok(moderationCaseDetailResponseSchema, missing)).toBe(false);
    const wrongType = structuredClone(detail) as { case: Record<string, unknown> };
    wrongType.case.targetIsModerator = 'MODERATOR';
    expect(ok(moderationCaseDetailResponseSchema, wrongType)).toBe(false);
  });
});

describe('4.3 panel durumu', () => {
  it('sinceEventId UUID; ilk ölçümden önce disk ve büyüme null olabilir', () => {
    expect(ok(opsStatusQuerySchema, {})).toBe(true);
    expect(ok(opsStatusQuerySchema, { sinceEventId: 'x' })).toBe(false);
    const body = {
      generatedAt: TS,
      disk: { usedPercent: null },
      mediaQuota: { usedBytes: 0, limitBytes: 1, usedPercent: 0, shareBytes: 0 },
      growth: { mediaBytesPerDay30d: null },
      email: { day: '2026-12-09', sent: 0, limit: 300, usedPercent: 0, registrationSent: 0 },
      registrationStrictMode: false,
      events: [],
      rateLimitedToday: {},
      uploadFailedToday: { system: 0, sweep: 0, crash: 0, crashUser: 0 },
      cleanupToday: {
        done: 0,
        failed: {
          device: 0,
          rejected: 0,
          quota: 0,
          timeout: 0,
          crash: 0,
          crashUser: 0,
          system: 0,
          sweep: 0,
        },
      },
    };
    expect(ok(opsStatusResponseSchema, body)).toBe(true);
    expect(ok(opsStatusResponseSchema, { ...body, email: { ...body.email, to: 'a@b.c' } })).toBe(
      false,
    );
  });
});
