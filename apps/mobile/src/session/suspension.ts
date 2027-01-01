// Askıdaki hesap (S-06; sözleşme 1.4, 5.4). Doğru şifreyle girişte `403 ACCOUNT_SUSPENDED` gelir,
// jeton verilmez. Bu durum YALNIZ BELLEKTE tutulur: oturum yoktur, uygulama kapanınca biter (kişi
// yeniden girişte yine S-06'yı görür). Destek adresi `details.supportEmail`'den gelir.
// "Çıkış" bu durumu ve hesap akışının bilgilerini temizler, H-01'e dönülür.
import { useSyncExternalStore } from 'react';

export interface Suspension {
  /** `details.supportEmail`; yoksa `meta.supportEmail` ile doldurulur, o da yoksa boş. */
  readonly supportEmail: string;
  /**
   * Girişte yazılan e-posta / kullanıcı adı: Y-08 oturumsuz silme formunda dolu gelir (g6-ayarlar-8
   * "yalnız bellekten, saklanmaz"). Şifre burada tutulmaz.
   */
  readonly identifier?: string;
}

let current: Suspension | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function getSuspension(): Suspension | null {
  return current;
}

export function setSuspension(next: Suspension | null): void {
  current = next;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSuspension(): Suspension | null {
  return useSyncExternalStore(subscribe, getSuspension, getSuspension);
}

/** Yalnız testler için. */
export function resetSuspensionForTests(): void {
  current = null;
  listeners.clear();
}
