/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { presentationLayersByProduct } from './presentation-layer-selection.js';
import { resolvePresentationLayers } from './presentation-layers.js';
import { generatedLayerModel } from '../test/fixtures/presentation-layer-model.js';

const wall = (i: number) => 10000 + 4 * i;
const layer = (id: number, targets: number[]) =>
  `#${id}=IFCPRESENTATIONLAYERASSIGNMENT('Layer ${id}',$,(${targets.map(t => `#${t}`).join(',')}),'L${id}');`;

async function model(count: number, declarations: string[]) {
  const rows: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = wall(i);
    rows.push(`#${id}=IFCWALL('${i.toString(36).padStart(22, '0')}',$,'Wall ${i}',$,$,$,#${id + 1},$,$);`,
      `#${id + 1}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 2}));`,
      `#${id + 2}=IFCSHAPEREPRESENTATION($,'Body','Point',(#${id + 3}));`,
      `#${id + 3}=IFCCARTESIANPOINT((${i}.,0.,0.));`);
  }
  const end = 'ENDSEC;\nEND-ISO-10303-21;';
  const text = generatedLayerModel(0, false).replace(end, [...rows, ...declarations, end].join('\n'));
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
}

test('#15259 sparse and dense layer results follow declarations across duplicate and reversed hits', async () => {
  const shape = wall(0) + 2, point = shape + 1;
  for (const extra of [0, 16]) {
    const store = await model(2, [layer(800, [point]), layer(20, [shape]), layer(300, [shape, point, point]),
      ...Array.from({ length: extra }, (_, i) => layer(400 + i, [99999]))]);
    const lookup = presentationLayersByProduct(store);
    const selected = lookup.get(wall(0));
    const expected = resolvePresentationLayers(store).filter(row => row.productIds.includes(wall(0)));
    assert.equal(expected.length, 3);
    assert.deepEqual(selected, expected);
    assert.equal(lookup.get(wall(0)), selected);
    assert.equal(lookup.get(wall(1)), undefined);
    assert.equal(lookup.get(shape), undefined);
  }
});

test('#15259 a sparse assignment edit moves the layer without changing earlier answers', async () => {
  const store = await model(2, [layer(77, [wall(0) + 2])]);
  const view = new MutablePropertyView(null, 'legacy');
  const before = presentationLayersByProduct(store, view).get(wall(0));
  const targets: number[] = [];
  targets[3] = wall(1) + 2;
  view.setPositionalAttribute(77, 2, targets);
  const after = presentationLayersByProduct(store, view);
  assert.equal(after.get(wall(0)), undefined);
  assert.deepEqual(after.get(wall(1))?.map(row => [row.expressId, row.productIds]), [[77, [wall(1)]]]);
  assert.deepEqual(before?.map(row => [row.expressId, row.productIds]), [[77, [wall(0)]]]);
});

// Both layer ids and zero-based positions fit in [0, n]. The shape graph
// starts at 10000. Count only synchronous selection work after parsing.
function measure<T>(n: number, run: () => T) {
  const has = Set.prototype.has;
  let probes = 0;
  try {
    Set.prototype.has = function (value: unknown) {
      if (typeof value === 'number' && value >= 0 && value <= n) probes++;
      return has.call(this, value);
    };
    const result = run();
    return { result, probes };
  } finally {
    Set.prototype.has = has;
  }
}

test('#15259 selecting each wall once avoids a full layer scan per wall', async () => {
  const n = 256;
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  const store = await model(n, ids.map((id, i) => layer(id, [wall(i) + 2])));
  const lookup = presentationLayersByProduct(store);
  const control = measure(n, () => ids.map(id => {
    const hits = new Set([id]);
    return ids.filter(candidate => hits.has(candidate));
  }));
  assert.equal(control.probes, n * n);
  const actual = measure(n, () => ids.map((_, i) => lookup.get(wall(i))?.map(row => row.expressId)));
  assert.deepEqual(actual.result, control.result);
  assert.ok(actual.probes <= 8 * n, `used ${actual.probes} membership probes for ${n} selections`);
});
