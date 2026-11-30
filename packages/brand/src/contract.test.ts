/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The frozen token contract. Consumers write `var(--ifl-…)` against these
 * names and rely on these values, so renaming, deleting or re-valuing one is a
 * breaking change that must show up as an edit to this file, not slip through
 * a regenerate. Values that may be tuned for contrast (ink-2, ink-3, lines,
 * red-ink, control) are pinned by name here and by ratio in contrast.test.ts.
 */

import { describe, expect, it } from 'vitest';
import committed from '../tokens.json' with { type: 'json' };
import type { TokensJson } from './render.js';

const json: TokensJson = committed;

const COLOR_NAMES = [
  'paper', 'paper-2', 'card',
  'ink', 'ink-2', 'ink-3',
  'line', 'line-strong', 'control',
  'red', 'red-ink',
  'focus',
];
const OVERLAY_NAMES = ['scrim'];
const STATIC_NAMES = [
  'focus-width',
  'sans', 'mono', 'wide',
  'text-xs', 'text-sm', 'text-md', 'text-lg', 'text-xl', 'text-2xl',
  'tracking',
  'space-1', 'space-2', 'space-3', 'space-4', 'space-5', 'space-6', 'space-7', 'space-8',
  'radius',
];

describe('token names', () => {
  it.each(['light', 'dark'] as const)('the %s theme has exactly the contracted colours and overlays', (theme) => {
    expect(Object.keys(json.color[theme])).toEqual(COLOR_NAMES);
    expect(Object.keys(json.overlay[theme])).toEqual(OVERLAY_NAMES);
  });

  it('the static tokens are exactly the contracted set', () => {
    expect(Object.keys(json.static)).toEqual(STATIC_NAMES);
  });

  it('the prefix and theme storage contract are fixed', () => {
    expect(json.prefix).toBe('--ifl-');
    expect(json.themeStorageKey).toBe('ifclite-theme');
    expect(json.themeValues).toEqual(['system', 'light', 'dark']);
  });
});

describe('pinned values', () => {
  it.each([
    ['light', { paper: '#fcfcfa', 'paper-2': '#f2f1ec', card: '#f8f7f2', ink: '#111110', red: '#e30613' }],
    ['dark', { paper: '#0e0e0c', 'paper-2': '#171714', card: '#141310', ink: '#ededea', red: '#ff2d1a' }],
  ] as const)('%s surfaces, ink and red', (theme, pinned) => {
    for (const [name, value] of Object.entries(pinned)) expect(json.color[theme][name as keyof typeof pinned], name).toBe(value);
  });

  it.each(['light', 'dark'] as const)('%s focus equals ink and control equals line-strong', (theme) => {
    expect(json.color[theme].focus).toBe(json.color[theme].ink);
    expect(json.color[theme].control).toBe(json.color[theme]['line-strong']);
  });

  it('geometry and type statics', () => {
    expect(json.static['focus-width']).toBe('2px');
    expect(json.static.wide).toBe('"wght" 800, "wdth" 118');
    expect(json.static.radius).toBe('0');
  });
});
