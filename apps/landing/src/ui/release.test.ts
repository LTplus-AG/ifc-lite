/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Release } from './release.ts';

const page = (script: string): string => `<script type="module" src="${script}"></script><article data-stop="0">`;

/** A tab: its storage outlives reloads, its script is the one of the page last loaded. */
function tab(first: string) {
  const kept = new Map<string, string>();
  const state = { script: first, server: page(first), reloads: 0 };
  const open = (storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) }) =>
    new Release({ script: state.script, fetchPage: async () => state.server, reload: () => { state.reloads += 1; }, storage: () => storage });
  return { state, open };
}

test('reloads once, not twice, when the reload brings the same page again', () => {
  const { state, open } = tab('/assets/index-old.js');
  assert.equal(open().renew(), true);
  assert.equal(open().renew(), false);
  assert.equal(state.reloads, 1);
});

test('never goes back and forth between two releases', () => {
  const { state, open } = tab('/assets/index-old.js');
  for (const script of ['old', 'new', 'old', 'new', 'old']) {
    state.script = `/assets/index-${script}.js`;
    open().renew();
  }
  assert.equal(state.reloads, 2);
});

test('does not reload where the tab cannot remember it', () => {
  const { state, open } = tab('/assets/index-old.js');
  const blocked = { getItem: () => null, setItem: () => { throw new Error('blocked'); } };
  assert.equal(open(blocked).renew(), false);
  assert.equal(state.reloads, 0);
});

test('tells a new release from the same one, a foreign page and no answer', async () => {
  const { state, open } = tab('/assets/index-old.js');
  assert.equal(await open().replaced(), false);
  state.server = page('/assets/index-new.js');
  assert.equal(await open().replaced(), true);
  state.server = '<title>Sign in to the network</title>';
  assert.equal(await open().replaced(), false);
  const offline = new Release({ script: '/a.js', fetchPage: () => Promise.reject(new Error('offline')), reload() {}, storage: () => ({ getItem: () => null, setItem() {} }) });
  assert.equal(await offline.replaced(), false);
});
