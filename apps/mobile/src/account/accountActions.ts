// Hesap eylemleri: S-02 Güncelle, S-05 Yasal kabul ve S-06 Askı ekranlarındaki "Çıkış yap" ve
// "Hesabımı sil" (akis.md G2, G6 Y-07 / Y-08).
//
// - "Çıkış yap" (oturum varken): Y-07 onay penceresi (SignOutDialog.tsx; kök yerleşimde tek kopya).
// - "Çıkış" (S-06, oturum yok): onaysız; askı durumu ve hesap akışının bilgileri temizlenir, H-01.
//   Telefonda başka hesabın gönderilmemiş kuyruğu bekliyor olabilir, ona dokunulmaz.
// - "Hesabımı sil": Y-08 formu tam ekran pencerede (AccountDeletionHost.tsx). Oturum varsa 6.7
//   (sürüm denetiminden muaf, yasal kabul bekleyen hesapta da çalışır), yoksa 5.8 (askıdaki hesap,
//   oturumsuz S-02). M2b'deki geçici W-04 (uygulama içi tarayıcı) yolu M6a'da kalktı; W-04 web
//   sayfası uygulaması olmayanlar için durur (mağaza "hesap silme bağlantısı").
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { signOut } from '../api/auth.ts';
import { getSessionToken } from '../session/session.ts';
import { setSuspension } from '../session/suspension.ts';
import { leaveWithoutSession } from '../session/userData.ts';
import { openAccountDeletion } from './deletion.ts';
import { requestSignOut } from './SignOutDialog.tsx';

export interface AccountActions {
  /** Oturum varken: Y-07 onay penceresi. */
  confirmSignOut: () => void;
  /** S-06: onaysız yerel temizlik + askı durumunun kalkması. */
  leaveSuspended: () => void;
  /** Y-08 hesap silme formu. */
  deleteAccount: () => void;
}

export function useAccountActions(): AccountActions {
  const client = useQueryClient();

  const leaveSuspended = useCallback(() => {
    const leaving = getSessionToken() === null ? leaveWithoutSession() : signOut(client);
    void leaving.finally(() => setSuspension(null));
  }, [client]);

  return { confirmSignOut: requestSignOut, leaveSuspended, deleteAccount: openAccountDeletion };
}
