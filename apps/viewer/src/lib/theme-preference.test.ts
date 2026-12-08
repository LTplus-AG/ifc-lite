/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The pre-paint script in `index.html` and `readThemePreference` /
 * `resolveTheme` must agree: the script themes the first paint, the store the
 * rest of the session, and a disagreement flashes or flips the theme. The
 * script is executed (not read as text) against the same storage and system
 * theme as the module, for every legacy and current stored value.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { readThemePreference, resolveTheme, THEME_STORAGE_KEY } from './theme-preference';

const INDEX_HTML = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
/** The first inline script: the pre-paint theme script. */
const PRE_PAINT = /<script>([\s\S]*?)<\/script>/.exec(INDEX_HTML)?.[1] ?? '';

function memoryStorage(entries: Record<string, string>): Storage {
  const map = new Map(Object.entries(entries));
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => { map.delete(k); },
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
  };
}

function snapshot(storage: Storage): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < storage.length; i++) { const k = storage.key(i)!; out[k] = storage.getItem(k)!; }
  return out;
}

/** Runs the inline script; returns the theme it put on the root and the storage it left. */
function runPrePaint(storage: Storage, prefersDark: boolean) {
  const classes = new Set<string>();
  const attrs: Record<string, string> = {};
  const meta: Record<string, string> = {};
  const documentElement = {
    classList: { toggle: (c: string, on: boolean) => { if (on) classes.add(c); else classes.delete(c); } },
    setAttribute: (k: string, v: string) => { attrs[k] = v; },
  };
  runInNewContext(PRE_PAINT, {
    localStorage: storage,
    console,
    window: { matchMedia: () => ({ matches: prefersDark }) },
    document: { documentElement, querySelector: () => ({ setAttribute: (k: string, v: string) => { meta[k] = v; } }) },
  });
  return { theme: attrs['data-theme'], dark: classes.has('dark'), storage: snapshot(storage), themeColor: meta.content };
}

const CASES: Array<[string, Record<string, string>]> = [
  ['nothing stored', {}],
  ['legacy light', { 'ifc-lite-theme': 'light' }],
  ['legacy dark', { 'ifc-lite-theme': 'dark' }],
  ['legacy colorful', { 'ifc-lite-theme': 'colorful' }],
  ['legacy bogus', { 'ifc-lite-theme': 'neon' }],
  ['new system', { [THEME_STORAGE_KEY]: 'system' }],
  ['new light', { [THEME_STORAGE_KEY]: 'light' }],
  ['new dark', { [THEME_STORAGE_KEY]: 'dark' }],
  ['new bogus', { [THEME_STORAGE_KEY]: 'sepia' }],
  ['new set, legacy left behind', { [THEME_STORAGE_KEY]: 'dark', 'ifc-lite-theme': 'light' }],
];

describe('index.html pre-paint theme script matches lib/theme-preference', () => {
  it('found the script', () => assert.match(PRE_PAINT, /ifclite-theme/));
  for (const prefersDark of [false, true]) {
    for (const [name, entries] of CASES) {
      it(`${name}, system ${prefersDark ? 'dark' : 'light'}`, () => {
        const script = runPrePaint(memoryStorage(entries), prefersDark);
        const storage = memoryStorage(entries);
        const expected = resolveTheme(readThemePreference(storage), prefersDark);
        assert.equal(script.theme, expected, 'data-theme');
        assert.equal(script.dark, expected === 'dark', 'dark class');
        assert.equal(script.themeColor, expected === 'dark' ? '#0e0e0c' : '#fcfcfa', 'theme-color');
        assert.deepEqual(script.storage, snapshot(storage), 'both leave the same storage');
        assert.equal('ifc-lite-theme' in script.storage, false, 'the legacy key is gone after the first read');
      });
    }
  }
});

it('keeps the legacy preference when the replacement write is blocked (#12040)', () => {
  const storage = memoryStorage({ 'ifc-lite-theme': 'dark' });
  storage.setItem = () => { throw new Error('storage is read-only'); };

  assert.equal(readThemePreference(storage), 'dark');
  const script = runPrePaint(storage, false);
  assert.equal(script.theme, 'dark');
  assert.deepEqual(script.storage, { 'ifc-lite-theme': 'dark' });
});
