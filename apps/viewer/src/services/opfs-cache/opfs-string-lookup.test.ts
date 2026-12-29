/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StringTable } from '@ifc-lite/data';
import { createLazyUtf8StringTable } from './opfs-meta-helpers.js';

function snapshot(values: string[]) {
  const encoder = new TextEncoder();
  const offsets = new Uint32Array(values.length + 1);
  for (let i = 0; i < values.length; i++) {
    offsets[i + 1] = offsets[i] + encoder.encode(values[i]).byteLength;
  }
  let reads = 0;
  const observed = new Proxy(offsets, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, target);
    },
  });
  const table = createLazyUtf8StringTable(observed, encoder.encode(values.join('')));
  return { table, offsetReads: () => reads };
}

test('#15259 early OPFS reverse lookups leave the untouched UTF-8 suffix lazy', () => {
  const values = [
    '', 'Pset_WallCommon', 'IsExternal', 'Pset_WallCommon', 'Geschoss_Ü',
    ...Array.from({ length: 1020 }, (_, i) => '建物' + i),
  ];
  const { table, offsetReads } = snapshot(values);
  assert.equal(table.indexOf('Pset_WallCommon'), 1);
  assert.equal(table.has('Geschoss_Ü'), true);
  assert.equal(table.intern('IsExternal'), 2);
  assert.equal(table.indexOf('Pset_WallCommon'), 1);
  assert.equal(table.count, values.length);
  const earlyReads = offsetReads();

  // A miss must finish the scan before appending. Every decoded entry reads
  // two offsets, except the canonical empty string at slot zero.
  assert.equal(table.intern('new'), values.length);
  assert.equal(table.indexOf('new'), values.length);
  assert.equal(table.has('absent'), false);
  assert.deepEqual(table.getAll(), [...values, 'new']);
  assert.equal(offsetReads(), 2048);
  assert.equal(earlyReads, 8);
});

test('#15259 OPFS lookup preserves first indices across random reads, misses and appends', () => {
  const values = ['', 'Wall', '\uFEFFWall', 'Wall', '建物', '', 'wall'];
  const { table } = snapshot(values);
  const eager = StringTable.fromArray(values);
  assert.equal(table.get(3), eager.get(3));
  assert.equal(table.intern(null), eager.intern(null));
  assert.equal(table.intern(undefined), eager.intern(undefined));
  for (const name of ['', 'Wall', '建物', '\uFEFFWall', 'wall', 'Wall', 'Door', 'Door', 'Window']) {
    assert.equal(table.indexOf(name), eager.indexOf(name));
    assert.equal(table.has(name), eager.has(name));
    assert.equal(table.intern(name), eager.intern(name));
    assert.equal(table.count, eager.count);
  }
  assert.deepEqual(table.getAll(), eager.getAll());
});

test('#15259 an OPFS snapshot with zero strings starts its append indices at zero', () => {
  const { table } = snapshot([]);
  assert.equal(table.has(''), false);
  assert.equal(table.indexOf('missing'), -1);
  assert.equal(table.intern('first'), 0);
  assert.equal(table.intern('first'), 0);
  assert.equal(table.intern(''), 1);
  assert.deepEqual(table.getAll(), ['first', '']);
});
