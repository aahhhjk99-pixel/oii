export type ThemeMode = 'light' | 'dark';
const KEY = 'nawras-theme';
const THEME_COLOR: Record<ThemeMode, string> = { light: '#39204f', dark: '#16121b' };

export function getTheme(): ThemeMode {
  try { return localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
}

export function applyTheme(mode: ThemeMode) {
  const root = document.documentElement;
  if (mode === 'dark') root.dataset.theme = 'dark';
  else delete root.dataset.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[mode]);
}

let switchTimer: number | undefined;

/** Applies the theme with a smooth colour transition (unless the user prefers reduced motion). */
export function setTheme(mode: ThemeMode) {
  try { localStorage.setItem(KEY, mode); } catch { /* storage unavailable */ }
  const root = document.documentElement;
  if ((root.dataset.theme === 'dark') === (mode === 'dark')) { applyTheme(mode); return; }
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (!reduced) {
    root.classList.add('theme-switching');
    window.clearTimeout(switchTimer);
    switchTimer = window.setTimeout(() => root.classList.remove('theme-switching'), 520);
  }
  applyTheme(mode);
}
