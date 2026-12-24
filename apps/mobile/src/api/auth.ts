// Oturum uçları. Giriş/kayıt ekranları M2'dedir; iskelette yalnız çıkış (5.5) vardır, çünkü
// "Güncelle" ekranındaki "Çıkış yap" eski sürümde de çalışmalıdır (sözleşme 1.3 muaf uç).
import type { QueryClient } from '@tanstack/react-query';
import { getSessionToken } from '../session/session.ts';
import { signOutLocally } from '../session/userData.ts';
import { apiRequest } from './client.ts';

export const LOGOUT_TIMEOUT_MS = 5_000;

/**
 * 5.5 `POST /auth/logout` + yerel temizlik. Çıkış ağdan bağımsızdır (akis.md Y-07): istek jetonla
 * hemen başlatılır (başlıklar eşzamanlı kurulur), yerel temizlik onu BEKLEMEDEN yapılır. İstek
 * başarısız olursa sunucudaki oturum süresi dolunca kapanır. Dönen söz yalnız yerel temizliği
 * bekler; `serverLogout` testler içindir.
 */
export async function signOut(queryClient: QueryClient): Promise<{ serverLogout: Promise<void> }> {
  const serverLogout =
    getSessionToken() !== null
      ? apiRequest<void>('/auth/logout', {
          method: 'POST',
          timeoutMs: LOGOUT_TIMEOUT_MS,
          keepOnSignOut: true,
        }).catch(() => undefined)
      : Promise.resolve();
  await signOutLocally(queryClient);
  return { serverLogout };
}
