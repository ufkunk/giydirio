// İşletim uyarısının yazımı (sözleşme 19.2, mimari 3.5, şema 3.9); `ops.measure` ve
// `media.reconcile` ortak kullanır. Uyarı yalnız ilk geçişte bir olay üretir (`ops_alert_events`);
// yeniden kurulana kadar aynı uyarı yinelenmez (`ops_alert_states`). Uyarıda kişisel veri, dosya adı
// veya anahtar yoktur: yalnız uyarı adı ve sayı.
import type { PrismaClient } from '../db.ts';
import type { JobQueue } from '../jobs/enqueue.ts';
import { JOBS } from '../jobs/queues.ts';

export interface AlertReading {
  /** `ops_alert_states.alert_key` (en çok 32 karakter); metni `OPS_ALERT_TEXTS`'te. */
  key: string;
  value: number;
  trips: boolean;
  /** Etkin uyarı yeniden kurulur (sonraki geçiş yeni olay üretir). */
  rearms: boolean;
  /** Sahibe e-posta kotada öncelik 1 (19.2 `email.code` sınıfı). */
  urgent: boolean;
}

/** Uyarı e-postasının alıcısı; sahip yoksa veya askıdaysa `null` (olay yine yazılır). */
export async function findAlertOwner(prisma: PrismaClient): Promise<string | null> {
  const [owner] = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM users WHERE role = 'OWNER' AND suspended_at IS NULL`;
  return owner?.id ?? null;
}

/**
 * Bir okumayı işler; yeni olay oluştuysa olay kimliğini döner. Sahip varsa e-posta işi aynı
 * transaction'da eklenir (K-5): ekleme hata verirse olay ve durum da geri alınır, uyarı işin sonraki
 * çalışmasında yeniden denenir.
 */
export async function recordAlert(
  deps: { prisma: PrismaClient; jobs: Pick<JobQueue, 'enqueueInTx'> },
  reading: AlertReading,
  now: Date,
  ownerId: string | null,
): Promise<string | null> {
  const { key, value } = reading;
  // Ölçüm sütunu decimal(6,2): sayı aralığın dışına taşmasın.
  const stored = Math.min(value, 9999.99);
  return deps.prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO ops_alert_states (alert_key, is_active, updated_at)
      VALUES (${key}, false, ${now}) ON CONFLICT (alert_key) DO NOTHING`;
    const [state] = await tx.$queryRaw<{ is_active: boolean }[]>`
      SELECT is_active FROM ops_alert_states WHERE alert_key = ${key} FOR UPDATE`;
    const active = state?.is_active === true;
    let eventId: string | null = null;
    let nextActive = active;
    if (!active && reading.trips) {
      nextActive = true;
      const [event] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO ops_alert_events (alert_key, value, created_at, owner_email_sent_at)
        VALUES (${key}, ${stored}, ${now}, ${ownerId ? now : null}::timestamptz)
        RETURNING id`;
      eventId = event!.id;
      if (ownerId) {
        await deps.jobs.enqueueInTx(tx, JOBS.emailAlert, {
          userId: ownerId,
          kind: 'OPS_ALERT',
          alertKey: key,
          value,
          urgent: reading.urgent,
        });
      }
    } else if (active && reading.rearms) {
      nextActive = false;
    }
    await tx.$executeRaw`
      UPDATE ops_alert_states
         SET is_active = ${nextActive}, last_value = ${stored}, updated_at = ${now},
             last_triggered_at = CASE WHEN ${eventId !== null} THEN ${now}::timestamptz
                                      ELSE last_triggered_at END
       WHERE alert_key = ${key}`;
    return eventId;
  });
}
