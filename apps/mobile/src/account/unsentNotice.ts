// H-01 silinme uyarısının hesabı (KOMBIN-HESAP-02 "Giriş ekranında silinme uyarısı", karar 76
// ve 77; h1-uyari, S-304). Oturum kendiliğinden düştüyse (`readSessionEnd` → `expired`) ve telefonda
// gönderilmemiş fotoğraf veya paylaşım bekliyorsa ne kadar süre kaldığını söyler.
// - Yalnız tür ve gün sayısı döner: kişi, adet ve fotoğraf ekrana taşınmaz.
// - Sunucunun kabul ettiği satır sayılmaz. Tek istisna `recheck`: son bilinen hâli "başarısız"dır.
// - Okunamayan kuyruk (bellekte satırı olsa da) uyarıya girmez; okunan öteki kuyruk etkilenmez.
// - Hesap silme isteği kuyrukları durdurduysa (sonucu bekleniyor) uyarı görünmez.
// - Ağ isteği yapılmaz.
import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { getSessionState, subscribeSession } from '../session/session.ts';
import {
  UNSENT_MAX_AGE_MS,
  mustWipe,
  readSessionEnd,
  runSessionTask,
  type SessionEnd,
} from '../session/sessionEnd.ts';
import { shareQueue } from '../share/queue.ts';
import { uploadQueue } from '../upload/queue.ts';
import { isDeletionPausingQueues, subscribeDeletionPause } from './deletion.ts';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Ekran açık kalırken süre bu aralıkla yeniden hesaplanır. */
export const UNSENT_REFRESH_MS = 60_000;

/** Maketteki hâller: (a) `photos`, (b) `photosLastDay`, (c) `share`, (d) `both`. */
export type UnsentNotice =
  | { readonly kind: 'photos' | 'both'; readonly days: number }
  | { readonly kind: 'photosLastDay' | 'share' };

/** Tam güne aşağı yuvarlanır; ilk 1 saat 7 gün yazar. `0`: son 24 saat. */
export function daysLeft(expiredAt: number, now: number): number {
  const elapsed = now - expiredAt;
  const left = elapsed < HOUR_MS ? UNSENT_MAX_AGE_MS : UNSENT_MAX_AGE_MS - elapsed;
  return Math.floor(left / DAY_MS);
}

export function noticeFor(
  end: SessionEnd | null,
  pending: { photos: boolean; shares: boolean },
  now: number,
): UnsentNotice | null {
  // Süresi dolan (ya da saati geri alınan) kuyruk sonraki denetimde silinecek.
  if (end?.kind !== 'expired' || mustWipe(end, now)) return null;
  if (!pending.photos) return pending.shares ? { kind: 'share' } : null;
  const days = daysLeft(end.at, now);
  // Paylaşım penceresi oturum düşmeden önce açıldığı için son güne kalmaz; saat oynarsa "0 gün"
  // yazmasın.
  if (days < 1) return { kind: 'photosLastDay' };
  return { kind: pending.shares ? 'both' : 'photos', days };
}

function readPending(): { photos: boolean; shares: boolean } {
  if (getSessionState().status === 'signedIn' || isDeletionPausingQueues()) {
    return { photos: false, shares: false };
  }
  return {
    photos:
      uploadQueue.isLoaded() &&
      uploadQueue
        .getSnapshot()
        .entries.some((entry) => entry.state !== 'sent' && uploadQueue.hasLocalFile(entry)),
    shares:
      shareQueue.isLoaded() &&
      shareQueue
        .getSnapshot()
        .jobs.some(
          (job) =>
            job.state !== 'closed' &&
            (job.state !== 'processing' || job.recheck === true) &&
            shareQueue.windowOpen(job) &&
            shareQueue.hasLocalFile(job),
        ),
  };
}

function isSame(a: UnsentNotice | null, b: UnsentNotice | null): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && ('days' in a ? a.days : 0) === ('days' in b ? b.days : 0);
}

/**
 * Giriş ekranındaki uyarı; açılışta, öne gelince, ekrana dönünce, kuyruk ya da oturum değişince ve
 * dakikada bir yenilenir. `useFocusEffect` kullanılmaz: oturumsuz açılışta kök yerleşim (tabs) →
 * (hesap) yönlendirirken giriş ekranı `focus` olayını kaçırıyor, etki hiç çalışmıyordu.
 */
export function useUnsentNotice(): UnsentNotice | null {
  const [notice, setNotice] = useState<UnsentNotice | null>(null);
  const focused = useIsFocused();
  useEffect(() => {
    let run = 0;
    const show = (next: UnsentNotice | null) =>
      setNotice((previous) => (isSame(previous, next) ? previous : next));
    const refresh = () => {
      run += 1;
      const current = run;
      const { photos, shares } = readPending();
      if (!photos && !shares) {
        show(null);
        return;
      }
      // Oturum sırasında okunur: süren düşme kaydı ya da silme önce biter.
      void runSessionTask(readSessionEnd).then((end) => {
        if (current === run) show(noticeFor(end.value, readPending(), Date.now()));
      });
    };
    const stops = [
      uploadQueue.subscribe(refresh),
      shareQueue.subscribe(refresh),
      subscribeSession(refresh),
      subscribeDeletionPause(refresh),
    ];
    const appState = AppState.addEventListener('change', (status) => {
      if (status === 'active') refresh();
    });
    const timer = setInterval(refresh, UNSENT_REFRESH_MS);
    refresh();
    return () => {
      run += 1;
      for (const stop of stops) stop();
      appState.remove();
      clearInterval(timer);
    };
  }, [focused]);
  return notice;
}
