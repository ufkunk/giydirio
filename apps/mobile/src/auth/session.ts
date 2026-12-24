// Başarılı giriş (5.4) veya doğrulama (5.2) sonrası: önce oturum açılır (önbellek sahibi
// karşılaştırması userData.ts'te, ana sekmeler açılmadan önce; akis.md bölüm 2), SONRA bellekteki
// hesap akışı (şifre dahil) ve bekleyen doğrulama silinir. Sıra M2a K4 içindir: oturum açılamazsa
// (beklenmeyen hata) bekleyen doğrulama ve bellek yerinde kalır, kişi ekranda kalır. Güvenli depoya
// yazım hatası oturumu düşürmez (session.storeSessionToken).
import type { QueryClient } from '@tanstack/react-query';
import type { Me } from '@kombin/contract';
import { completeSignIn } from '../session/userData.ts';
import { clearAuthMemory, setLandingTab } from './authMemory.ts';
import { clearPendingVerification } from './pendingVerification.ts';

export async function finishSignIn(
  queryClient: QueryClient,
  session: { token: string; me: Me },
  landingTab: string | null = null,
): Promise<void> {
  setLandingTab(landingTab);
  await completeSignIn(queryClient, session);
  clearAuthMemory();
  // Sekmeler oturum açıldıktan sonra çizilir; açılacak sekme bellek temizliğinden sonra da kalır.
  setLandingTab(landingTab);
  await clearPendingVerification();
}
