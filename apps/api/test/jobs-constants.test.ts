import { describe, expect, it } from 'vitest';
import {
  ATTEMPT_DEADLINE_SEC,
  JOB_EXPIRE_SEC,
  STATEMENT_TIMEOUT_SEC,
  SWEEP_ATTEMPT_AGE_SEC,
  WORKER_PG_SESSION_OPTIONS,
  WORKER_SHUTDOWN_GRACE_MS,
  pgSessionOptions,
} from '../src/jobs/constants.ts';
import { JOBS } from '../src/jobs/queues.ts';
import { RULES, RULE_NAME_PATTERN, windowBounds } from '../src/rate-limit/rules.ts';

describe('worker zaman sabitleri (sözleşme 19.2 K-8)', () => {
  it('değişmez koşullar', () => {
    expect(ATTEMPT_DEADLINE_SEC + STATEMENT_TIMEOUT_SEC).toBeLessThan(SWEEP_ATTEMPT_AGE_SEC);
    expect(STATEMENT_TIMEOUT_SEC).toBeLessThan(JOB_EXPIRE_SEC);
    expect(SWEEP_ATTEMPT_AGE_SEC).toBe(360);
    expect(WORKER_SHUTDOWN_GRACE_MS).toBe(75_000);
  });

  it('worker bağlantı ayarları', () => {
    expect(WORKER_PG_SESSION_OPTIONS).toBe(
      '-c statement_timeout=60000 -c lock_timeout=30000 -c idle_in_transaction_session_timeout=60000',
    );
  });

  it('Y1n K-3: her rol oturum saat dilimi UTC ile açılır; worker ayrıca zaman aşımlarıyla', () => {
    expect(pgSessionOptions('api')).toBe('-c TimeZone=UTC');
    expect(pgSessionOptions('cli')).toBe('-c TimeZone=UTC');
    expect(pgSessionOptions('worker')).toBe(`-c TimeZone=UTC ${WORKER_PG_SESSION_OPTIONS}`);
  });

  it('iş adları sözleşme 19.2 ile aynı', () => {
    expect(Object.values(JOBS).sort()).toEqual(
      [
        'cleanup.daily',
        'cleanup.hourly',
        'email.account',
        'email.alert',
        'email.code',
        'item.cutout',
        'item.process',
        'media.purge',
        'media.reconcile',
        'moderation.alerts',
        'ops.measure',
        'share.process',
      ].sort(),
    );
  });
});

describe('hız sınırı kuralları (1.9, şema 3.2)', () => {
  it('kural adları şema biçimine uyar ve `rate_limited:` önekiyle 48 karaktere sığar', () => {
    for (const rule of Object.values(RULES)) {
      expect(rule.name).toMatch(RULE_NAME_PATTERN);
      expect(`rate_limited:${rule.name}`.length).toBeLessThanOrEqual(48);
    }
    expect(RULES.unauthIpMin).toMatchObject({ name: 'unauth_ip_min', limit: 60, window: 'minute' });
    expect(RULES.clientErrorsIpHour).toMatchObject({
      name: 'client_errors_ip_hour',
      limit: 20,
      window: 'hour',
    });
  });

  it('pencereler UTC dakika/saat/gün başından başlar', () => {
    const now = new Date('2026-12-14T23:59:59.999Z');
    expect(windowBounds('minute', now)).toEqual({
      start: new Date('2026-12-14T23:59:00.000Z'),
      end: new Date('2026-12-15T00:00:00.000Z'),
    });
    expect(windowBounds('hour', now).start).toEqual(new Date('2026-12-14T23:00:00.000Z'));
    expect(windowBounds('day', now)).toEqual({
      start: new Date('2026-12-14T00:00:00.000Z'),
      end: new Date('2026-12-15T00:00:00.000Z'),
    });
  });
});
