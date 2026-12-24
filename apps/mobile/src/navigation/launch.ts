// Açılışın (S-01) bitip bitmediği. Kök yerleşim açılış perdesini ilk denemeler bitince bir kez
// kaldırır; sekmelerdeki tek seferlik pencereler (S-07) bundan önce açılmaz (Kugisaki M2b K-1).
import { useSyncExternalStore } from 'react';

let done = false;
const listeners = new Set<() => void>();

export function markLaunchDone(): void {
  if (done) return;
  done = true;
  for (const listener of listeners) listener();
}

function getLaunchDone(): boolean {
  return done;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLaunchDone(): boolean {
  return useSyncExternalStore(subscribe, getLaunchDone, getLaunchDone);
}

/** Yalnız testler için. */
export function resetLaunchForTests(): void {
  done = false;
}
