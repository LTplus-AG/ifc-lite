/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SECTION_CAP_DEFAULTS, SECTION_PLANE_DEFAULTS } from '../constants.js';
import {
  clearPersistedSectionCapPreferences,
  loadCapStyle,
  loadShowCap,
  loadShowOutlines,
  saveCapStyle,
  saveShowCap,
  saveShowOutlines,
} from './sectionCapPersistence.js';

let origWindow: PropertyDescriptor | undefined;
let patchedWindow = false;

function installFakeStorage(seed: Record<string, string> = {}): Map<string, string> {
  if (!patchedWindow) {
    origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    patchedWindow = true;
  }
  const store = new Map<string, string>(Object.entries(seed));
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)); },
        removeItem: (k: string) => { store.delete(k); },
      },
    },
  });
  return store;
}

function withMutedWarn(fn: () => void): void {
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    fn();
  } finally {
    console.warn = origWarn;
  }
}

afterEach(() => {
  if (patchedWindow) {
    if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    patchedWindow = false;
  }
});

describe('sectionCapPersistence', () => {
  it('returns defaults without window or on invalid JSON, and clamps/validates stored cap styles', () => {
    const noWindowStyle = loadCapStyle();
    assert.equal(noWindowStyle.pattern, SECTION_CAP_DEFAULTS.PATTERN);
    assert.equal(noWindowStyle.spacingPx, SECTION_CAP_DEFAULTS.SPACING_PX);

    installFakeStorage({ 'ifc-lite:section-cap-style': '{not-json' });
    withMutedWarn(() => {
      const broken = loadCapStyle();
      assert.equal(broken.pattern, SECTION_CAP_DEFAULTS.PATTERN);
      assert.equal(broken.widthPx, SECTION_CAP_DEFAULTS.WIDTH_PX);
    });

    installFakeStorage({
      'ifc-lite:section-cap-style': JSON.stringify({
        fillColor: [1, 2],
        strokeColor: [0.1, 0.2, 0.3, 1],
        pattern: 'bogus',
        fillMode: 'element',
        spacingPx: 0.5,
        angleRad: 1.25,
        widthPx: 0.25,
        secondaryAngleRad: -0.5,
      }),
    });
    const clamped = loadCapStyle();
    assert.deepEqual(clamped.fillColor, SECTION_CAP_DEFAULTS.FILL_COLOR);
    assert.deepEqual(clamped.strokeColor, [0.1, 0.2, 0.3, 1]);
    assert.equal(clamped.pattern, SECTION_CAP_DEFAULTS.PATTERN);
    assert.equal(clamped.fillMode, 'element');
    assert.equal(clamped.spacingPx, 2);
    assert.equal(clamped.widthPx, 1);
    assert.equal(clamped.angleRad, 1.25);
    assert.equal(clamped.secondaryAngleRad, -0.5);
  });

  it('round-trips saveCapStyle through loadCapStyle', () => {
    installFakeStorage();
    const custom = {
      fillColor: [0.2, 0.4, 0.6, 0.8] as [number, number, number, number],
      strokeColor: [0.9, 0.1, 0.1, 1.0] as [number, number, number, number],
      pattern: 'brick' as const,
      fillMode: 'element' as const,
      spacingPx: 14,
      angleRad: 0.5,
      widthPx: 2.5,
      secondaryAngleRad: -0.5,
    };
    saveCapStyle(custom);
    assert.deepEqual(loadCapStyle(), custom);
  });

  it('persists boolean flags and clears all keys on clearPersistedSectionCapPreferences', () => {
    const store = installFakeStorage({
      'ifc-lite:section-cap-show': 'not-a-bool',
      'ifc-lite:section-outlines-show': 'false',
    });
    assert.equal(loadShowCap(), SECTION_PLANE_DEFAULTS.SHOW_CAP);
    assert.equal(loadShowOutlines(), false);

    saveShowCap(false);
    saveShowOutlines(true);
    saveCapStyle({ ...loadCapStyle(), spacingPx: 12 });
    assert.equal(loadShowCap(), false);
    assert.equal(loadShowOutlines(), true);
    assert.equal(store.size, 3);

    clearPersistedSectionCapPreferences();
    assert.equal(store.size, 0);
    assert.equal(loadShowCap(), SECTION_PLANE_DEFAULTS.SHOW_CAP);
    assert.equal(loadShowOutlines(), SECTION_PLANE_DEFAULTS.SHOW_OUTLINES);
  });
});
