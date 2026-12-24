// M-02 Engelle onayı (g6-ayarlar-4; akis.md M-02, 17 "Ad eki"; KOMBIN-MODERASYON-02; sözleşme 15.2).
// P-04 ⋯ (başkasının paylaşımı), P-22 ⋯ ve M-01 sonuç ekranındaki "Bu kişiyi de engelle" aynı
// pencereyi açar (kök yerleşimde tek kopya, `SignOutDialogHost` deseni).
// - Başlık "{ad} engellensin mi?" (ad eksiz); arkadaş değilse "Arkadaşlığınız kalkar," yazılmaz;
//   alt satır "Engeli Ayarlar > Engellediklerim'den kaldırabilirsin."; tehlikeli: uyarı + kırmızı.
// - Başarı (201 / 200): önbellek düzeltilir (cache.afterBlock), açık P-22 / P-02 / M-01 kapanır
//   (events), kök yerleşimde kısa bildirim "{ad} engellendi.".
// - Bağlantı yok: pencere açık kalır, "Bağlantı yok." + "Tekrar dene". `404` (hesap yok, doğrulanmamış,
//   silinmiş): "Bu hesap artık görüntülenemiyor.", "Engelle" pasif; profil yeniden okunur.
//   `429`: API metni, "Engelle" `Retry-After` dolana kadar pasif (kilit kullanıcıya bağlı, pencere
//   kapanınca sıfırlanmaz). `422 CANNOT_TARGET_SELF`: kesin sonuç. Diğerleri: API metni.
import type { UserSummary } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useSegments } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, NetworkError } from '../api/errors.ts';
import { useMe } from '../api/me.ts';
import { isAbort, messageFor } from '../auth/submitErrors.ts';
import { useRemainingSeconds } from '../auth/useRemaining.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Toast } from '../components/Toast.tsx';
import { SHARE_KEYS } from '../share/api.ts';
import { SOCIAL_KEYS } from '../social/api.ts';
import { useTheme } from '../theme/theme.ts';
import { sizes, typography } from '../theme/tokens.ts';
import { blockUser } from './api.ts';
import { afterBlock } from './cache.ts';
import { noteUserBlocked } from './events.ts';
import { useBlockLock } from './reportLock.ts';
import { BLOCK_TEXTS as T } from './texts.ts';

export interface BlockRequest {
  readonly user: UserSummary;
  /** Bakan kişiyle arkadaş mı (metindeki "Arkadaşlığınız kalkar," parçası). */
  readonly friend: boolean;
}

interface State {
  readonly request: BlockRequest | null;
  readonly toast: string | null;
}

let state: State = { request: null, toast: null };
const listeners = new Set<() => void>();

function setState(next: Partial<State>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = () => state;
const hideToast = () => setState({ toast: null });

/** M-02 penceresini açar. Pencere açıkken yeni istek yok sayılır. */
export function requestBlock(request: BlockRequest): void {
  if (state.request) return;
  setState({ request });
}

/** Yalnız testler için. */
export function resetBlockDialogForTests(): void {
  setState({ request: null, toast: null });
}

type Problem =
  | { readonly kind: 'offline' }
  | { readonly kind: 'notFound' }
  | { readonly kind: 'final'; readonly text: string }
  | { readonly kind: 'api'; readonly text: string };

export function BlockDialogHost() {
  const { request, toast } = useSyncExternalStore(subscribe, snapshot, snapshot);
  const client = useQueryClient();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const segments = useSegments();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const running = useRef(false);
  const me = useMe(true);
  // 429 kilidi kullanıcıya bağlı; pencere kapanıp yeniden açılsa da sürer (Kugisaki M6b K-5).
  const { lock, set: setLock } = useBlockLock(me.data?.id ?? null);
  const lockSeconds = useRemainingSeconds(lock?.until ?? null);
  const locked = lockSeconds > 0 && lock !== null;

  // Oturum düşerse (401, çıkış) host kalkar; açık kalmış pencere sonraki oturuma taşınmasın.
  useEffect(() => () => setState({ request: null, toast: null }), []);

  const close = useCallback(() => {
    if (running.current) return;
    setProblem(null);
    setState({ request: null });
  }, []);

  const confirm = useCallback(async () => {
    const current = state.request;
    if (!current || running.current) return;
    running.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await blockUser(current.user.id);
      const shareIds = afterBlock(client, current.user);
      running.current = false;
      setBusy(false);
      setState({ request: null, toast: T.done(current.user.displayName) });
      noteUserBlocked(current.user.id, shareIds);
      return;
    } catch (error) {
      if (isAbort(error)) {
        // Oturum kapandı: pencere kapanır, hata gösterilmez.
        running.current = false;
        setBusy(false);
        setState({ request: null });
        return;
      }
      if (error instanceof ApiError && error.status === 404) {
        setProblem({ kind: 'notFound' });
        void client.invalidateQueries({ queryKey: SOCIAL_KEYS.user(current.user.id) });
        // Hesap görünmez oldu: akıştaki kartları da yeniden okunur (Kugisaki M6b K-8).
        void client.invalidateQueries({ queryKey: SHARE_KEYS.feed });
      } else if (error instanceof ApiError && error.code === 'CANNOT_TARGET_SELF') {
        setProblem({ kind: 'final', text: messageFor(error) });
      } else if (error instanceof ApiError && error.status === 429 && setLock(error)) {
        // Kilit metni aşağıda kilitten gösterilir.
      } else if (error instanceof ApiError) {
        setProblem({ kind: 'api', text: error.status >= 500 ? T.error : messageFor(error) });
      } else if (error instanceof NetworkError) {
        setProblem({ kind: 'offline' });
      } else {
        setProblem({ kind: 'api', text: T.error });
      }
    }
    running.current = false;
    setBusy(false);
  }, [client, setLock]);

  const inTabs = segments[0] === '(tabs)';
  const toastOffset = insets.bottom + (inTabs ? sizes.tabBar : 0);

  return (
    <>
      {request ? (
        <ConfirmDialog
          visible
          testID="block-dialog"
          title={T.title(request.user.displayName)}
          body={request.friend ? T.bodyFriend : T.bodyNotFriend}
          notice={<Text style={[styles.hint, { color: colors.textMuted }]}>{T.hint}</Text>}
          danger
          confirmLabel={T.confirm}
          cancelLabel={T.cancel}
          busy={busy}
          onConfirm={() => void confirm()}
          onCancel={close}
          error={
            problem !== null
              ? problem.kind === 'offline'
                ? T.offline
                : problem.kind === 'notFound'
                  ? T.notFound
                  : problem.text
              : locked
                ? messageFor(lock.error)
                : null
          }
          errorKind={problem?.kind === 'offline' ? 'offline' : 'final'}
          retryLabel={T.retry}
          confirmDisabled={problem?.kind === 'notFound' || problem?.kind === 'final' || locked}
        />
      ) : null}
      <Toast message={toast} onHide={hideToast} bottomOffset={toastOffset} testID="block-toast" />
    </>
  );
}

const styles = StyleSheet.create({
  hint: { ...typography.small },
});
