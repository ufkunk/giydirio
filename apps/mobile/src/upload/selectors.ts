// Kuyruk verisinden ekran özetleri (G-04 satırları, yükleme şeridi) ve günlük sınırın açılış saati.
import type { QueueData, QueueEntry } from './types.ts';

export interface QueueSummary {
  readonly running: QueueEntry[];
  readonly queued: QueueEntry[];
  readonly duplicates: QueueEntry[];
  readonly failed: QueueEntry[];
  /** Sunucuya ulaşacak satırlar var mı (şerit "yükleniyor")? */
  readonly active: boolean;
  readonly total: number;
  readonly uploaded: number;
}

export function summarize(data: QueueData): QueueSummary {
  const running = data.entries.filter(
    (entry) => entry.state === 'uploading' || entry.state === 'waiting',
  );
  const queued = data.entries.filter((entry) => entry.state === 'queued');
  const duplicates = data.entries.filter((entry) => entry.state === 'duplicate');
  const failed = data.entries.filter((entry) => entry.state === 'failed');
  return {
    running,
    queued,
    duplicates,
    failed,
    active: running.length + queued.length > 0,
    total: data.progress.total,
    uploaded: Math.min(data.progress.uploaded, data.progress.total),
  };
}

export type StripState =
  | { readonly kind: 'hidden' }
  | { readonly kind: 'running'; readonly uploaded: number; readonly total: number }
  | { readonly kind: 'duplicates'; readonly count: number }
  | {
      readonly kind: 'done';
      readonly uploaded: number;
      readonly total: number;
      readonly failed: number;
    };

/** Yükleme şeridi (README 6.5, g3-gardirop-7/8; requirements "Yükleme şeridi"). */
export function stripState(data: QueueData): StripState {
  const summary = summarize(data);
  if (summary.duplicates.length > 0) {
    return { kind: 'duplicates', count: summary.duplicates.length };
  }
  if (summary.active) return { kind: 'running', uploaded: summary.uploaded, total: summary.total };
  if (summary.failed.length > 0 && data.unseenFailures) {
    return {
      kind: 'done',
      uploaded: summary.uploaded,
      total: summary.total,
      failed: summary.failed.length,
    };
  }
  return { kind: 'hidden' };
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * "Tekrar deneme yarın saat 03:00 olunca açılır." Saat telefonun yerel saatidir; açılış yerel
 * saatle bugün içindeyse "yarın" yazılmaz (requirements KOMBIN-GARDIROP-01 rev. 16.5).
 */
export function reopenText(reopenAt: number, now: number): string {
  const at = new Date(reopenAt);
  const today = new Date(now);
  const sameDay =
    at.getFullYear() === today.getFullYear() &&
    at.getMonth() === today.getMonth() &&
    at.getDate() === today.getDate();
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  return sameDay
    ? `Tekrar deneme saat ${time} olunca açılır.`
    : `Tekrar deneme yarın saat ${time} olunca açılır.`;
}
