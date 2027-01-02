/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { AppearanceBatchCohorts } from './appearance-batch-cohorts.js';
import type { AppearanceBucket } from './scene-appearance-buckets.js';

function mesh(expressId: number, modelIndex = 0): MeshData {
  return {
    expressId, modelIndex, color: [1, 0, 0, 1],
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  };
}

function bucket(meshData: MeshData[]): AppearanceBucket {
  return { key: 'red', meshData, batchedMesh: null, vertexBytes: 0 };
}

it('bounds source reads for two interleaved multipart owners in opposite orders (#15259)', () => {
  const count = 128;
  const left = Array.from({ length: count }, () => mesh(7));
  const right = Array.from({ length: count }, () => mesh(17, 1));
  const batch = bucket(left.flatMap((part, i) => [part, right[count - 1 - i]]));
  let reads = 0;
  function counted(parts: MeshData[]) {
    const list = parts.slice();
    parts.forEach((part, i) => Object.defineProperty(list, i, {
      get() {
        reads++;
        return part;
      },
    }));
    assert.equal(list.indexOf(parts[count - 1]), count - 1);
    return list;
  }
  const sources = new Map([[7, counted(left)], [17, counted(right)]]);
  assert.equal(reads, 2 * count);
  reads = 0;
  const cohorts = new AppearanceBatchCohorts(id => sources.get(id));
  cohorts.register(batch);
  const group = cohorts.group(left[0], 0);
  assert.ok(group);
  for (const parts of [left, right]) {
    parts.forEach((part, i) => assert.equal(cohorts.group(part, i), group));
  }
  assert.ok(reads <= 4 * count, `expected at most two passes per owner, got ${reads} reads`);
  const before = reads;
  cohorts.register(batch);
  assert.equal(reads, before);
});

it('uses the first source slot for duplicates and leaves unselected slots alone (#15259)', () => {
  const [a, b, c, d] = [mesh(7), mesh(7), mesh(7), mesh(7)];
  const source = [a, b, a, c, d];
  const cohorts = new AppearanceBatchCohorts(() => source);
  cohorts.register(bucket([d, c, a, a]));
  const group = cohorts.group(d, 4);
  assert.ok(group);
  assert.equal(cohorts.group(c, 3), group);
  assert.equal(cohorts.group(a, 0), group);
  assert.equal(cohorts.group(b, 1), undefined);
  assert.equal(cohorts.group(a, 2), undefined);
  assert.equal(cohorts.group(mesh(7, 1), 0), undefined);
  cohorts.register(bucket([b]));
  assert.ok(cohorts.group(b, 1));
  assert.notEqual(cohorts.group(b, 1), group);
});

it('rejects missing or copied references before publishing slots and allows retry (#15259)', () => {
  const a = mesh(7), b = mesh(7), copy = { ...b };
  const source = [a, b];
  const cohorts = new AppearanceBatchCohorts(id => id === 7 ? source : undefined);
  const missing = /Appearance batch lost its source part identity/;
  assert.throws(() => cohorts.register(bucket([mesh(8)])), missing);
  const batch = bucket([a, b, copy]);
  assert.throws(() => cohorts.register(batch), missing);
  assert.equal(cohorts.group(a, 0), undefined);
  assert.equal(cohorts.group(b, 1), undefined);
  source.unshift(copy);
  cohorts.register(batch);
  const group = cohorts.group(copy, 0);
  assert.ok(group);
  assert.equal(cohorts.group(a, 1), group);
  assert.equal(cohorts.group(b, 2), group);
});

it('recomputes positions after an owner is forgotten and its source is reordered (#15259)', () => {
  const a = mesh(7), b = mesh(7), c = mesh(7);
  const source = [a, b, c];
  const cohorts = new AppearanceBatchCohorts(() => source);
  const batch = bucket([a, b]);
  cohorts.register(batch);
  assert.ok(cohorts.group(a, 0));
  cohorts.forget(7);
  source.reverse();
  cohorts.register(batch);
  assert.equal(cohorts.group(c, 0), undefined);
  assert.ok(cohorts.group(a, 2));
  assert.equal(cohorts.group(a, 2), cohorts.group(b, 1));
});
