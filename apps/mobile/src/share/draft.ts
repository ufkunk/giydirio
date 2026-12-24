// P-11'e götürülen "Bunu giydim" kaydı (yalnız bellekte; rotaya kimlik yazılmaz, P-11 yalnız
// 12.1 `201`'den hemen sonra açılır, karar 28). Uygulama yeniden açılınca taslak yoktur.
import type { WearLog } from '@kombin/contract';

let draft: WearLog | null = null;

export function setShareDraft(wearLog: WearLog): void {
  draft = wearLog;
}

export function getShareDraft(): WearLog | null {
  return draft;
}

export function clearShareDraft(): void {
  draft = null;
}
