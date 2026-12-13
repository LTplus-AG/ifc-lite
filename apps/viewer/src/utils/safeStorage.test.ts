/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { safeStorageGet, safeStorageGetJson, safeStorageRemove, safeStorageSet } from './safeStorage.js';

function stubStorage(t: TestContext, name: 'localStorage' | 'sessionStorage', descriptor: PropertyDescriptor): void {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, ...descriptor });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  });
}

function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
}

// W1-16c: unavailable preference storage must leave the viewer usable.
test('falls back when browser storage is missing', (t) => {
  stubStorage(t, 'localStorage', { value: undefined });
  assert.equal(safeStorageGet('theme'), null);
  assert.equal(safeStorageSet('theme', 'dark'), false);
  assert.doesNotThrow(() => safeStorageRemove('theme'));
});

test('handles a SecurityError from the storage getter', (t) => {
  stubStorage(t, 'localStorage', {
    get() { throw new DOMException('Storage access denied', 'SecurityError'); },
  });
  assert.equal(safeStorageGet('theme'), null);
  assert.equal(safeStorageSet('theme', 'dark'), false);
  assert.doesNotThrow(() => safeStorageRemove('theme'));
});

test('reports quota exhaustion and retains the previous value', (t) => {
  stubStorage(t, 'localStorage', {
    value: {
      getItem: () => 'light',
      setItem() { throw new DOMException('Quota exhausted', 'QuotaExceededError'); },
    },
  });
  assert.equal(safeStorageSet('theme', 'dark'), false);
  assert.equal(safeStorageGet('theme'), 'light');
});

test('keeps session writes separate and removes persisted local values', (t) => {
  stubStorage(t, 'localStorage', { value: memoryStorage() });
  stubStorage(t, 'sessionStorage', { value: memoryStorage() });
  assert.equal(safeStorageSet('theme', 'light'), true);
  assert.equal(safeStorageSet('theme', 'dark', 'sessionStorage'), true);
  assert.equal(safeStorageGet('theme'), 'light');
  safeStorageRemove('theme');
  assert.equal(safeStorageGet('theme'), null);
  assert.equal(safeStorageGet('theme', 'sessionStorage'), 'dark');
});

test('returns parsed JSON and falls back for corrupt records', (t) => {
  stubStorage(t, 'localStorage', { value: memoryStorage() });
  assert.equal(safeStorageGetJson('recent'), null);
  safeStorageSet('recent', '["search"]');
  assert.deepEqual(safeStorageGetJson('recent'), ['search']);
  safeStorageSet('recent', '{"unfinished":');
  assert.equal(safeStorageGetJson('recent'), null);
});
