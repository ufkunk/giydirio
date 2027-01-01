// Y-07 Çıkış onayı (g6-ayarlar-7; akis.md Y-07, 6/17; KOMBIN-HESAP-02; sözleşme 5.5 rev. 1.6.6).
// Y-01, S-02 ve S-05'teki "Çıkış yap" aynı pencereyi açar (kök yerleşimde tek kopya). S-06'daki
// "Çıkış" onay sormaz (accountActions.leaveSuspended).
// - Kuyruk boş: birincil "Çıkış yap", tehlikesiz.
// - Bekleyen yükleme/paylaşım: sayılarıyla uyarı cümlesi; tehlikeli biçim (uyarı simgesi + kırmızı).
//   Okunamayan kuyruk için adetsiz cümle; çıkış yine engellenmez.
// - Bağlantı yok: bilgi satırı; çıkış engellenmez (yerel temizlik her durumda, istek düşse de).
// - Çıkılıyor: düğmede gösterge; "Vazgeç", pencere dışı ve geri tuşu yok sayılır.
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { signOut } from '../api/auth.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { useIsOnline } from '../network/online.ts';
import { SETTINGS_TEXTS as T } from '../settings/texts.ts';
import { usePendingWork } from './pendingWork.ts';

let open = false;
const listeners = new Set<() => void>();

function setOpen(next: boolean): void {
  if (open === next) return;
  open = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const getOpen = () => open;

/** Y-07 penceresini açar (oturum varken). */
export function requestSignOut(): void {
  setOpen(true);
}

/** Yalnız testler için. */
export function resetSignOutDialogForTests(): void {
  setOpen(false);
}

export function SignOutDialogHost() {
  const visible = useSyncExternalStore(subscribe, getOpen, getOpen);
  const client = useQueryClient();
  const online = useIsOnline();
  const pending = usePendingWork();
  const [busy, setBusy] = useState(false);

  const warning = T.pendingWarning(pending.uploads, pending.shares);

  // Oturum başka yoldan düşerse (401) host kalkar; açık kalmış istek sonraki oturuma taşınmasın.
  useEffect(() => () => setOpen(false), []);

  const cancel = useCallback(() => {
    if (!busy) setOpen(false);
  }, [busy]);

  const confirm = useCallback(() => {
    if (busy) return;
    setBusy(true);
    void signOut(client).finally(() => {
      setBusy(false);
      setOpen(false);
    });
  }, [busy, client]);

  if (!visible) return null;
  return (
    <ConfirmDialog
      visible
      testID="sign-out-dialog"
      title={T.signOutTitle}
      body={warning ?? T.signOutBody}
      danger={warning !== null}
      confirmLabel={T.signOut}
      cancelLabel={T.cancel}
      busy={busy}
      busyLabel={T.signOutBusy}
      onConfirm={confirm}
      onCancel={cancel}
      notice={
        online ? null : (
          <MessageBox
            kind="info"
            icon="baglantiyok"
            text={T.signOutOffline}
            testID="sign-out-offline"
          />
        )
      }
    />
  );
}
