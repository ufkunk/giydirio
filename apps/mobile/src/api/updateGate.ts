// İstemci sürüm kontrolü (mimari 8.7, sözleşme 1.3). İki kaynak "Güncelle" ekranını (S-02) açar:
// `GET /meta` `minAppVersion` > uygulama sürümü, veya herhangi bir isteğin `426
// APP_UPDATE_REQUIRED` alması. Karar uygulama çalıştığı sürece kalıcıdır (sunucu yetkilidir).
import { useSyncExternalStore } from 'react';
import { APP_VERSION_PATTERN, requiresAppUpdate } from '@kombin/contract';
import { APP_VERSION } from '../config.ts';

export interface UpdateGateState {
  readonly required: boolean;
  /** Bilinen en düşük sürüm (`meta`'dan); `426` tek başına bunu söylemez. */
  readonly minAppVersion: string | null;
}

let state: UpdateGateState = { required: false, minAppVersion: null };
const listeners = new Set<() => void>();

function setState(next: UpdateGateState): void {
  if (next.required === state.required && next.minAppVersion === state.minAppVersion) return;
  state = next;
  for (const listener of listeners) listener();
}

export function getUpdateGate(): UpdateGateState {
  return state;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useUpdateGate(): UpdateGateState {
  return useSyncExternalStore(subscribe, getUpdateGate, getUpdateGate);
}

/** Bir istek `426` aldı. */
export function markUpdateRequired(): void {
  setState({ required: true, minAppVersion: state.minAppVersion });
}

/** `GET /meta` yanıtındaki `minAppVersion` ile karşılaştırır. */
export function applyMinAppVersion(minAppVersion: string, appVersion: string = APP_VERSION): void {
  if (!APP_VERSION_PATTERN.test(minAppVersion)) return;
  const required = state.required || requiresAppUpdate(appVersion, minAppVersion);
  setState({ required, minAppVersion });
}

/** Yalnız testler için. */
export function resetUpdateGateForTests(): void {
  state = { required: false, minAppVersion: null };
  listeners.clear();
}
