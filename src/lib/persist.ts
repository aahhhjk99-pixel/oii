import { useCallback, useEffect, useRef, useState } from 'react';

/** Small per-browser memory (localStorage) so filters and the last page survive closing the browser. */
const PREFIX = 'nawras:keep:';

function scoped(userId?: string | null): string {
  return `${PREFIX}${userId || 'anon'}:`;
}

export function readKept(key: string, userId?: string | null): string | null {
  try { return localStorage.getItem(scoped(userId) + key); } catch { return null; }
}

export function writeKept(key: string, value: string | null, userId?: string | null): void {
  try {
    if (value === null || value === '') localStorage.removeItem(scoped(userId) + key);
    else localStorage.setItem(scoped(userId) + key, value);
  } catch { /* storage blocked or full */ }
}

export function useKeptState<T extends string>(key: string, initial: T, userId?: string | null): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => (readKept(key, userId) as T | null) || initial);
  useEffect(() => { writeKept(key, value === initial ? null : value, userId); }, [key, value, initial, userId]);
  return [value, setValue];
}

/** Restores the last visited page once per cold start when the app opens on the home page. */
export function useLastPageRestore(currentPath: string, restore: (path: string) => void, ready: boolean): void {
  const done = useRef(false);
  const latest = useRef(currentPath);
  latest.current = currentPath;
  useEffect(() => {
    if (!ready || done.current) return;
    done.current = true;
    if (latest.current !== '/') return;
    const saved = readKept('lastPath');
    if (saved && saved !== '/' && saved.startsWith('/') && !saved.startsWith('//') && !saved.startsWith('/login') && !saved.startsWith('/bootstrap')) {
      restore(saved);
    }
  }, [ready, restore]);
  useEffect(() => {
    if (!done.current || !ready) return;
    writeKept('lastPath', currentPath);
  }, [currentPath, ready]);
}

/** Keeps a callback stable for effects that depend on it. */
export function useStableCallback<T extends (...args: never[]) => unknown>(fn: T): T {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback(((...args: never[]) => ref.current(...args)) as T, []);
}
