// E-posta işleri (sözleşme 19.2; mimari 4.5): `email.code` (öncelik 1), `email.account` (2),
// `email.alert` (3). Gönderimden önce günlük kotadan yer ayrılır; yer yoksa iş gönderilmeden biter.
// İş verisi (adres, kod) loglanmaz. Kod ve bilgi kuyruklarında işler en çok 1 saat tutulur (A-7).
import type { Job } from 'pg-boss';
import type { Config } from '../config.ts';
import type { PrismaClient } from '../db.ts';
import { markDailyLimitReached, reserveEmail, type EmailPriorityClass } from '../email/quota.ts';
import { EmailSendError, type EmailSender, type OutgoingEmail } from '../email/sender.ts';
import {
  accountNoticeEmail,
  codeEmail,
  loginFailuresAlertEmail,
  moderationAlertEmail,
  opsAlertEmail,
} from '../email/templates.ts';
import type { Clock } from '../lib/clock.ts';
import type { EmailAccountJob, EmailAlertJob, EmailCodeJob } from './enqueue.ts';
import { JOBS } from './queues.ts';
import type { JobDefinition, JobLogger } from './registry.ts';

/**
 * Kişisel veri taşıyan kuyruklar: iş bittikten (veya başarısız olduktan) sonra en çok 1 saat, sırada
 * beklerken de en çok 1 saat tutulur (A-7). Süreler 50 dk'dır: pg-boss silmeyi bakım turunda yapar,
 * üstüne en çok ~6 dk eklenir (`BOSS_MAINTENANCE_SEC`). Worker kapalıyken silme yapılmaz.
 */
export const PERSONAL_EMAIL_QUEUE = {
  retentionSeconds: 3000,
  deleteAfterSeconds: 3000,
  expireInSeconds: 60,
  retryLimit: 3,
  retryDelay: 60,
} as const;

/** Uyarılar adres taşımaz; yine de kısa tutulur. */
export const ALERT_EMAIL_QUEUE = {
  retentionSeconds: 6 * 3600,
  deleteAfterSeconds: 24 * 3600,
  expireInSeconds: 60,
  retryLimit: 3,
  retryDelay: 120,
} as const;

export const EMAIL_QUEUE_OPTIONS = {
  [JOBS.emailCode]: PERSONAL_EMAIL_QUEUE,
  [JOBS.emailAccount]: PERSONAL_EMAIL_QUEUE,
  [JOBS.emailAlert]: ALERT_EMAIL_QUEUE,
} as const;

export interface EmailJobDeps {
  prisma: PrismaClient;
  clock: Clock;
  log: JobLogger;
  sender: EmailSender;
  config: Pick<Config, 'emailDailyLimit' | 'emailDayTz' | 'supportEmail'>;
}

export type EmailOutcome = 'sent' | 'quota' | 'skipped' | 'rejected' | 'expired';

async function deliver(
  deps: EmailJobDeps,
  job: string,
  kind: { priority: EmailPriorityClass; registration: boolean },
  mail: OutgoingEmail,
): Promise<EmailOutcome> {
  const now = deps.clock.now();
  if (!(await reserveEmail(deps.prisma, deps.config, now, kind))) {
    deps.log.warn({ job }, 'E-posta kotası dolu; gönderilmedi');
    return 'quota';
  }
  try {
    await deps.sender.send(mail);
    return 'sent';
  } catch (err) {
    if (err instanceof EmailSendError && err.kind === 'daily_limit') {
      await markDailyLimitReached(deps.prisma, deps.config, deps.clock.now());
      deps.log.warn({ job, status: err.status }, 'Sağlayıcı günlük sınırı doldu');
      return 'quota';
    }
    if (err instanceof EmailSendError && err.kind === 'rejected') {
      deps.log.error({ job, status: err.status }, 'E-posta sağlayıcı tarafından reddedildi');
      return 'rejected';
    }
    // Geçici hata: iş yeniden denenir (ayrılan kota yeri harcanmış sayılır; üst sınır güvenli tarafta).
    throw err;
  }
}

/**
 * Süresi geçmiş kod gönderilmez (A30; ör. worker uzun süre kapalı kaldıysa): kota ayrılmaz, iş hatasız
 * biter. Bitiş anı iş verisindedir ve yeniden denemede değişmez. Okunamayan tarih geçmiş sayılır.
 */
export async function handleEmailCode(
  deps: EmailJobDeps,
  data: EmailCodeJob,
): Promise<EmailOutcome> {
  if (!(Date.parse(data.codeExpiresAt) > deps.clock.now().getTime())) {
    deps.log.warn(
      { job: JOBS.emailCode, purpose: data.purpose, reason: 'code_expired' },
      'Kodun süresi geçmiş; e-posta gönderilmedi',
    );
    return 'expired';
  }
  return deliver(
    deps,
    JOBS.emailCode,
    { priority: 'code', registration: data.registration },
    codeEmail(data),
  );
}

export async function handleEmailAccount(
  deps: EmailJobDeps,
  data: EmailAccountJob,
): Promise<EmailOutcome> {
  return deliver(
    deps,
    JOBS.emailAccount,
    { priority: 'account', registration: data.registration },
    accountNoticeEmail(data.to, data.kind, deps.config.supportEmail ?? ''),
  );
}

export async function handleEmailAlert(
  deps: EmailJobDeps,
  data: EmailAlertJob,
): Promise<EmailOutcome> {
  // Adres ve yetki gönderim anında okunur; hesap silindiyse veya askıdaysa gönderilmez.
  const user = await deps.prisma.user.findUnique({
    where: { id: data.userId },
    select: { email: true, suspendedAt: true, role: true },
  });
  if (!user || user.suspendedAt !== null) return 'skipped';
  if (data.kind === 'MODERATION_CASES') {
    // Rolü bu arada kaldırılan kişiye moderasyon uyarısı gitmez.
    if (user.role === 'USER') return 'skipped';
    return deliver(
      deps,
      JOBS.emailAlert,
      { priority: 'alert', registration: false },
      moderationAlertEmail(user.email, data.openCases, data.nearDeadline),
    );
  }
  if (data.kind === 'OPS_ALERT') {
    // İşletim uyarısı yalnız sahibe gider (19.2 `ops.measure`); iş kuyruktayken sahiplik devredildiyse
    // (`set-owner`) eski sahibe gönderilmez (K8 küçük 3).
    if (user.role !== 'OWNER') return 'skipped';
    return deliver(
      deps,
      JOBS.emailAlert,
      { priority: data.urgent ? 'code' : 'alert', registration: false },
      opsAlertEmail(user.email, data.alertKey, data.value),
    );
  }
  return deliver(
    deps,
    JOBS.emailAlert,
    { priority: 'alert', registration: false },
    loginFailuresAlertEmail(user.email),
  );
}

export function emailJobs(deps: EmailJobDeps): JobDefinition[] {
  const def = <T extends object>(
    name: keyof typeof EMAIL_QUEUE_OPTIONS,
    handler: (data: T) => Promise<EmailOutcome>,
  ): JobDefinition<T> => ({
    name,
    queue: { ...EMAIL_QUEUE_OPTIONS[name] },
    localConcurrency: 2,
    handler: async (job: Job<T>) => {
      await handler(job.data);
    },
  });
  return [
    def<EmailCodeJob>(JOBS.emailCode, (d) => handleEmailCode(deps, d)),
    def<EmailAccountJob>(JOBS.emailAccount, (d) => handleEmailAccount(deps, d)),
    def<EmailAlertJob>(JOBS.emailAlert, (d) => handleEmailAlert(deps, d)),
  ] as JobDefinition[];
}
