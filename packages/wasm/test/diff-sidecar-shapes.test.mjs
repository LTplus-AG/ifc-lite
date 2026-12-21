/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { engine, init } from './diff-host-helpers.mjs';

// #14048: the JSON-text creator used to diverge from the value creator on
// malformed shapes. Each case must succeed or fail in both ABIs alike.
const pair = { relation: 'identity', base: ['a'], head: ['b'], reason: 'r' };
const first = { base: '', here: '', reason: 'first' };
const cases = [
  ['identity empty keys vs number', false, init([first, { ...first, base: 123 }])],
  ['identity empty keys vs null', false, init([first, { ...first, here: null }])],
  ['identity empty keys vs missing', false, init([first, { base: '', reason: 'missing' }])],
  ['identity empty keys vs list', false, init([first, { ...first, base: [''] }])],
  ...[null, false, 0, ''].map(shares => [`falsy shares ${JSON.stringify(shares)}`, true, init([{ ...pair, shares }])]),
  ['truthy shares on identity', true, init([{ ...pair, shares: [1] }])],
  ['deleted string', true, { ...init([pair]), deleted: 'zxz' }],
  ['deleted string overlap', true, { ...init([pair]), deleted: 'a' }],
  ['deleted null', true, { ...init([pair]), deleted: null }],
  ...[{}, 42, true].map(deleted => [`deleted ${JSON.stringify(deleted)}`, true, { ...init([pair]), deleted }]),
  ['lineage string keys', true, init([{ relation: 'split', base: 'w', head: 'p\u{10000}', reason: 'r' }])],
  ['lineage lone surrogate keys', true, init([{ relation: 'split', base: ['w'], head: 'a\ud800b', reason: 'r' }])],
  ['lineage null vs empty base', true, init([{ ...pair, base: [] }, { ...pair, base: null }])],
];

test('text and value sidecar creation agree on malformed shapes (#14048)', async context => {
  const wasm = await engine(context); if (!wasm) return;
  for (const [name, lineage, value] of cases) {
    let live;
    try { live = { ok: wasm.diffCreateSidecarValue(value, lineage) }; } catch (error) { live = { error }; }
    let text;
    try { text = { ok: JSON.parse(wasm.diffCreateSidecar(JSON.stringify(value), lineage)) }; } catch (error) { text = { error }; }
    assert.equal('ok' in text, 'ok' in live, `${name}: text ${text.error ?? 'ok'} / value ${live.error ?? 'ok'}`);
    if ('ok' in live) assert.deepEqual(text.ok, JSON.parse(JSON.stringify(live.ok)), name);
  }
});
