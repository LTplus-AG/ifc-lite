/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A stored blank author names nobody, so the default author applies on start. */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStore } from 'zustand/vanilla';
import { createBcfSlice } from './bcfSlice.js';

for (const [stored, expected] of [['   ', 'user@example.com'], ['\t\n', 'user@example.com'], ['alice@example.com', 'alice@example.com']]) {
  test(`stored author ${JSON.stringify(stored)} starts as ${expected}`, () => {
    localStorage.setItem('bcf-author', stored);
    try {
      assert.equal(createStore(createBcfSlice).getState().bcfAuthor, expected);
    } finally {
      localStorage.removeItem('bcf-author');
    }
  });
}
