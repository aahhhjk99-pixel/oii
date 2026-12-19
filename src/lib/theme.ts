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

export function setTheme(mode: ThemeMode) {
  try { localStorage.setItem(KEY, mode); } catch { /* storage unavailable */ }
  applyTheme(mode);
}
