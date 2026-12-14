/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SupportedLocale } from '@ifc-lite/ids';
import { registerEnglish, registerLocale, setLocale } from '../i18n/registry.js';
import { registerIdsLocaleSync } from './ids-locale-sync.js';

const unsubscribes: Array<() => void> = [];
let originalWindowDescriptor: PropertyDescriptor | undefined;
let windowPatched = false;

function stubWindowSearch(search: string): void {
  if (!windowPatched) {
    originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
    windowPatched = true;
  }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: { location: { search } },
  });
}

function createFakeStore() {
  const calls: SupportedLocale[] = [];
  const store = {
    getState: () => ({
      setIdsLocale: (locale: SupportedLocale) => {
        calls.push(locale);
      },
    }),
  } as unknown as Parameters<typeof registerIdsLocaleSync>[0];
  return { store, calls };
}

afterEach(() => {
  while (unsubscribes.length > 0) {
    const unsubscribe = unsubscribes.pop();
    unsubscribe?.();
  }
  setLocale('en');
  if (windowPatched) {
    if (originalWindowDescriptor) Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    else delete (globalThis as { window?: unknown }).window;
    windowPatched = false;
    originalWindowDescriptor = undefined;
  }
});

describe('registerIdsLocaleSync', () => {
  it('syncs the currently active registry locale immediately on registration', () => {
    registerLocale('de', {});
    setLocale('de');

    const { store, calls } = createFakeStore();
    unsubscribes.push(registerIdsLocaleSync(store));

    assert.deepEqual(calls, ['de']);
  });

  it('maps supported base and regional BCP-47 tags to SupportedLocale', () => {
    const { store, calls } = createFakeStore();
    unsubscribes.push(registerIdsLocaleSync(store));

    const cases: Array<[string, SupportedLocale]> = [
      ['de', 'de'],
      ['fr', 'fr'],
      ['it', 'it'],
      ['ru', 'ru'],
      ['de-CH', 'de'],
      ['FR-ca', 'fr'],
      ['it-CH', 'it'],
      ['RU-ru', 'ru'],
    ];

    for (const [locale, expected] of cases) {
      registerLocale(locale, {});
      setLocale(locale);
      assert.equal(calls.at(-1), expected);
    }

    assert.deepEqual(calls, ['en', 'de', 'fr', 'it', 'ru', 'de', 'fr', 'it', 'ru']);
  });

  it('falls back unsupported locales to en', () => {
    const { store, calls } = createFakeStore();
    unsubscribes.push(registerIdsLocaleSync(store));

    registerLocale('es', {});
    setLocale('es');
    registerLocale('ja-JP', {});
    setLocale('ja-JP');

    assert.deepEqual(calls, ['en', 'en', 'en']);
  });

  it('ignores registry notifications that do not change the active locale', () => {
    registerLocale('de', {});
    setLocale('de');

    const { store, calls } = createFakeStore();
    unsubscribes.push(registerIdsLocaleSync(store));
    assert.deepEqual(calls, ['de']);

    registerEnglish({});
    registerLocale('de', {});

    assert.deepEqual(calls, ['de']);
  });

  it('stops syncing after the returned unsubscribe callback is called', () => {
    const { store, calls } = createFakeStore();
    const unsubscribe = registerIdsLocaleSync(store);
    assert.deepEqual(calls, ['en']);

    unsubscribe();
    registerLocale('fr', {});
    setLocale('fr');

    assert.deepEqual(calls, ['en']);
  });

  it('ignores ?lang= URL query parameters and follows only the i18n registry (#9061)', () => {
    stubWindowSearch('?lang=de');
    const { store, calls } = createFakeStore();
    unsubscribes.push(registerIdsLocaleSync(store));

    assert.deepEqual(calls, ['en']);

    stubWindowSearch('?lang=ru');
    registerLocale('fr', {});
    setLocale('fr');

    assert.deepEqual(calls, ['en', 'fr']);
  });
});
