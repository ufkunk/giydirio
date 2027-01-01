// A30 madde 2: süresi geçmiş kod e-postası gönderilmez (sözleşme 19.2 "Süresi geçmiş kod").
// Veritabanısız: kod üretimi ve kota ayırma sahte Prisma ile, iş kaydı gerçek `emailJobs` ile.
import type { Job } from 'pg-boss';
import { describe, expect, it } from 'vitest';
import { CODE_TTL_SECONDS, requestCode, type CodePurpose } from '../src/auth/codes.ts';
import type { PrismaClient, Tx } from '../src/db.ts';
import { EmailSendError, type OutgoingEmail } from '../src/email/sender.ts';
import { emailJobs } from '../src/jobs/email.ts';
import type { EmailCodeJob } from '../src/jobs/enqueue.ts';
import { JOBS } from '../src/jobs/queues.ts';
import { RateLimiter } from '../src/rate-limit/limiter.ts';
import { MemoryRateLimitStore } from '../src/rate-limit/store.ts';
import { FakeClock, TEST_CONFIG } from './helpers.ts';

const TO = 'ayse@ornek.test';

/** Kodu gerçek `requestCode` üretir; satıra yazılan tarihler de döner. */
async function issue(clock: FakeClock, purpose: CodePurpose) {
  const inserted: unknown[] = [];
  const tx = {
    $queryRaw: async () => [],
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join('').includes('INSERT INTO verification_codes')) inserted.push(...values);
      return 1;
    },
  };
  const outcome = await requestCode(
    tx as unknown as Tx,
    {
      config: TEST_CONFIG,
      limiter: new RateLimiter(new MemoryRateLimitStore(), TEST_CONFIG.ipHmacKey, clock),
    },
    {
      purpose,
      email: TO,
      ip: '203.0.113.7',
      now: clock.now(),
      eligibleUserId: '00000000-0000-4000-8000-000000000001',
    },
  );
  const data: EmailCodeJob = { to: TO, ...outcome.issued!, purpose, registration: false };
  const dates = inserted.filter((v): v is Date => v instanceof Date).map((d) => d.toISOString());
  return { data, dates };
}

function worker(clock: FakeClock) {
  const sent: OutgoingEmail[] = [];
  const logged: object[] = [];
  const log = (obj: object) => void logged.push(obj);
  const state = { quotaWrites: 0, failNext: false };
  const prisma = {
    $executeRaw: async () => {
      state.quotaWrites++;
      return 1;
    },
  };
  const definition = emailJobs({
    prisma: prisma as unknown as PrismaClient,
    clock,
    log: { info: log, warn: log, error: log },
    sender: {
      name: 'test',
      send: async (mail) => {
        if (state.failNext) {
          state.failNext = false;
          throw new EmailSendError('transient', 503);
        }
        sent.push(mail);
      },
    },
    config: { emailDailyLimit: 10, emailDayTz: 'UTC', supportEmail: 'destek@x.test' },
  }).find((d) => d.name === JOBS.emailCode)!;
  return {
    sent,
    logged,
    state,
    run: (data: object) => definition.handler({ data } as Job<object>),
  };
}

describe.each(['EMAIL_VERIFY', 'PASSWORD_RESET'] as const)('süresi geçmiş kod: %s', (purpose) => {
  const ttlMs = CODE_TTL_SECONDS[purpose] * 1000;

  it('iş verisindeki bitiş anı satırın expires_at değeridir', async () => {
    const clock = new FakeClock();
    const { data, dates } = await issue(clock, purpose);
    expect(data.codeExpiresAt).toBe(new Date(clock.now().getTime() + ttlMs).toISOString());
    expect(dates).toContain(data.codeExpiresAt);
  });

  it('bitişten 1 ms önce gider; bitiş anında gitmez, iş hatasız biter, kota harcanmaz', async () => {
    const clock = new FakeClock();
    const { data } = await issue(clock, purpose);
    const w = worker(clock);
    clock.advance(ttlMs - 1);
    await w.run(data);
    expect(w.sent).toHaveLength(1);
    expect(w.state.quotaWrites).toBeGreaterThan(0);

    w.state.quotaWrites = 0;
    clock.advance(1);
    await expect(w.run(data)).resolves.toBeUndefined();
    expect(w.sent).toHaveLength(1);
    expect(w.state.quotaWrites).toBe(0);
    // Yalnız tür ve neden: adres ve kod yok.
    expect(w.logged).toEqual([{ job: JOBS.emailCode, purpose, reason: 'code_expired' }]);
  });

  it('yeniden deneme süreyi baştan başlatmaz', async () => {
    const clock = new FakeClock();
    const { data } = await issue(clock, purpose);
    const w = worker(clock);
    clock.advance(ttlMs - 30_000);
    w.state.failNext = true;
    await expect(w.run(data)).rejects.toBeInstanceOf(EmailSendError);
    clock.advance(60_000);
    await expect(w.run(data)).resolves.toBeUndefined();
    expect(w.sent).toEqual([]);
  });
});

it('bitiş anı olmayan iş (eski sürümden kalan) gönderilmez', async () => {
  const w = worker(new FakeClock());
  await w.run({ to: TO, code: '111222', purpose: 'EMAIL_VERIFY', registration: true });
  expect(w.sent).toEqual([]);
  expect(JSON.stringify(w.logged)).not.toMatch(/ayse|111222/);
});
