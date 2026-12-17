import { useSyncExternalStore } from 'react';

/** Small external store so any component (even outside React context trees) can check the current account's permissions. */
let snapshot: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

export function setPermissionSnapshot(keys: Iterable<string>) {
  snapshot = new Set(keys);
  for (const listener of listeners) listener();
}

export function can(permission: string) {
  return snapshot.has(permission);
}

export function useCan(permission: string) {
  useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => snapshot,
    () => snapshot,
  );
  return snapshot.has(permission);
}
