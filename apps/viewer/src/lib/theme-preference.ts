/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer's one theme setting, in the shape `@ifc-lite/brand` defines for
 * every IFClite surface: a preference of `system`, `light` or `dark`, stored
 * under `ifclite-theme`, resolved to a light or dark theme that the document
 * root carries twice, as the `dark` class (Tailwind's `dark:` variant and the
 * viewer's own `.dark` rules) and as `data-theme` (the brand tokens).
 *
 * `data-theme` always names the RESOLVED theme, even for `system`, where the
 * brand README removes the attribute: the viewer also needs the `dark` class,
 * and pinning both to one resolved value keeps the tokens and the class from
 * disagreeing for a frame when the system theme changes.
 *
 * The inline script in `index.html` repeats `readThemePreference` and
 * `resolveTheme` before first paint; keep the two in step.
 */

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'ifclite-theme';
/** The viewer's key before the shared brand key (values light, dark, colorful). */
const LEGACY_THEME_STORAGE_KEY = 'ifc-lite-theme';

export const THEME_PREFERENCES: readonly ThemePreference[] = ['system', 'light', 'dark'];

function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

/** The legacy value's meaning in the new setting: the retired colorful theme
 *  was built on the light one, so it lands on light. */
function fromLegacy(value: string | null): ThemePreference | null {
  if (value === 'light' || value === 'colorful') return 'light';
  if (value === 'dark') return 'dark';
  return null;
}

/**
 * The stored preference, migrating the legacy key once: a legacy value is
 * written under the new key, and the legacy key is removed whatever it held,
 * so the next read sees one setting. If storage cannot be read, follow the
 * system. If migration cannot write, keep using the legacy preference.
 */
export function readThemePreference(storage?: Storage): ThemePreference {
  let preference: ThemePreference = 'system';
  try {
    storage ??= globalThis.localStorage;
    if (!storage) return preference;

    const saved = storage.getItem(THEME_STORAGE_KEY);
    if (isThemePreference(saved)) {
      preference = saved;
    } else {
      const migrated = fromLegacy(storage.getItem(LEGACY_THEME_STORAGE_KEY));
      if (migrated) {
        preference = migrated;
        storage.setItem(THEME_STORAGE_KEY, migrated);
      }
    }
    storage.removeItem(LEGACY_THEME_STORAGE_KEY);
  } catch (error) {
    console.warn('[theme] could not access stored theme preferences', error);
  }
  return preference;
}

export function persistThemePreference(preference: ThemePreference, storage?: Storage): void {
  try {
    (storage ?? globalThis.localStorage)?.setItem(THEME_STORAGE_KEY, preference);
  } catch (error) {
    console.warn('[theme] could not persist the theme', error);
  }
}

const DARK_QUERY = '(prefers-color-scheme: dark)';

export function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches;
}

export function resolveTheme(preference: ThemePreference, prefersDark: boolean = systemPrefersDark()): ResolvedTheme {
  if (preference === 'system') return prefersDark ? 'dark' : 'light';
  return preference;
}

/** Reports the current system theme and subsequent changes; returns the unsubscribe. */
export function subscribeSystemTheme(onChange: (prefersDark: boolean) => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(DARK_QUERY);
  const listener = (event: MediaQueryListEvent) => onChange(event.matches);
  query.addEventListener('change', listener);
  onChange(query.matches);
  return () => query.removeEventListener('change', listener);
}

/** The brand paper of each theme (`--ifl-paper`), for the browser chrome. */
const PAPER: Record<ResolvedTheme, string> = { light: '#fcfcfa', dark: '#0e0e0c' };

/** Put a resolved theme on a document root (the main window or a pop-out panel
 *  window), and the matching paper on that document's `theme-color`. */
export function applyThemeToRoot(root: HTMLElement, theme: ResolvedTheme): void {
  root.classList.toggle('dark', theme === 'dark');
  root.dataset.theme = theme;
  root.ownerDocument?.querySelector?.('meta[name="theme-color"]')?.setAttribute('content', PAPER[theme]);
}
