/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  TYPE_VISIBILITY_STORAGE_KEYS,
  TYPE_VISIBILITY_SEMANTIC_DEFAULTS,
  TYPE_VIEW_MODE_STORAGE_KEY,
  TYPE_VIEW_MODE_DEFAULT,
  getPersistedTypeVisibility,
  getPersistedTypeViewMode,
} from './typeVisibilityPersistence.js';

type StorageStub = {
  getItem: (key: string) => string | null;
};

function withBrowserStorage<T>(storage: StorageStub, fn: () => T): T {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {},
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: storage,
  });
  try {
    return fn();
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete (globalThis as { window?: unknown }).window;
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
}

describe('typeVisibilityPersistence', () => {
  it('returns semantic defaults and default view mode when window is undefined (SSR)', () => {
    assert.deepEqual(getPersistedTypeVisibility(), TYPE_VISIBILITY_SEMANTIC_DEFAULTS);
    assert.equal(getPersistedTypeViewMode(), TYPE_VIEW_MODE_DEFAULT);
  });

  it('reads explicit boolean overrides per storage key and ignores invalid values', () => {
    const entries = new Map<string, string>([
      [TYPE_VISIBILITY_STORAGE_KEYS.spaces, 'true'],
      [TYPE_VISIBILITY_STORAGE_KEYS.spatialZones, 'true'],
      [TYPE_VISIBILITY_STORAGE_KEYS.openings, 'true'],
      [TYPE_VISIBILITY_STORAGE_KEYS.virtualElements, 'true'],
      [TYPE_VISIBILITY_STORAGE_KEYS.site, 'false'],
      [TYPE_VISIBILITY_STORAGE_KEYS.ifcAnnotations, 'false'],
      [TYPE_VISIBILITY_STORAGE_KEYS.ifcGrid, 'true'],
      [TYPE_VISIBILITY_STORAGE_KEYS.structuralGlyphs, 'not-a-bool'],
    ]);

    const result = withBrowserStorage(
      { getItem: (key) => entries.get(key) ?? null },
      () => getPersistedTypeVisibility(),
    );

    assert.deepEqual(result, {
      spaces: true,
      spatialZones: true,
      openings: true,
      virtualElements: true,
      site: false,
      ifcAnnotations: false,
      ifcGrid: true,
      structuralGlyphs: TYPE_VISIBILITY_SEMANTIC_DEFAULTS.structuralGlyphs,
    });
  });

  it('migrates legacy ifcAnnotations=false to ifcGrid when ifcGrid key is unset (#862)', () => {
    const legacyOnly = new Map<string, string>([
      [TYPE_VISIBILITY_STORAGE_KEYS.ifcAnnotations, 'false'],
    ]);
    const migrated = withBrowserStorage(
      { getItem: (key) => legacyOnly.get(key) ?? null },
      () => getPersistedTypeVisibility(),
    );
    assert.equal(migrated.ifcAnnotations, false);
    assert.equal(migrated.ifcGrid, false);

    const explicitGrid = new Map<string, string>([
      [TYPE_VISIBILITY_STORAGE_KEYS.ifcAnnotations, 'false'],
      [TYPE_VISIBILITY_STORAGE_KEYS.ifcGrid, 'true'],
    ]);
    const overridden = withBrowserStorage(
      { getItem: (key) => explicitGrid.get(key) ?? null },
      () => getPersistedTypeVisibility(),
    );
    assert.equal(overridden.ifcAnnotations, false);
    assert.equal(overridden.ifcGrid, true);
  });

  it('falls back to defaults without throwing when localStorage throws', () => {
    const throwingStorage: StorageStub = {
      getItem: () => {
        throw new Error('storage blocked');
      },
    };
    withBrowserStorage(throwingStorage, () => {
      assert.deepEqual(getPersistedTypeVisibility(), TYPE_VISIBILITY_SEMANTIC_DEFAULTS);
      assert.equal(getPersistedTypeViewMode(), TYPE_VIEW_MODE_DEFAULT);
    });
  });

  it('reads persisted TypeViewMode as types only when stored value is "types"', () => {
    const check = (stored: string | null) =>
      withBrowserStorage(
        { getItem: (key) => (key === TYPE_VIEW_MODE_STORAGE_KEY ? stored : null) },
        () => getPersistedTypeViewMode(),
      );

    assert.equal(check('types'), 'types');
    assert.equal(check('model'), 'model');
    assert.equal(check(null), 'model');
    assert.equal(check('unexpected'), 'model');
  });
});
