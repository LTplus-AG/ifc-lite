/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The height-grid step shared by the Berlin and Helsinki elevation sources, through the real
 * WASM mesher: positions stay in the source's coordinates, cells without a height leave a
 * hole, and the decoder handle is freed on every path.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeContextSnapshotGlb, HELSINKI_CONTEXT_CATALOG, type CityModelSource, type ContextSnapshot } from '@ifc-lite/site-context';
import { IfcAPI, initSync } from '@ifc-lite/wasm';
import { decodeNativeHeightGrid, decodeNativeTerrain, type NativeGrid } from './nativeTerrainContextDecode';

const wasmPath = fileURLToPath(new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
const skip = existsSync(wasmPath) ? false : 'Run pnpm build to supply the real WASM engine.';
if (!skip) initSync({ module: readFileSync(wasmPath) });

const [dataset] = HELSINKI_CONTEXT_CATALOG.datasets;
const source: CityModelSource = {
  id: 'helsinki:elevation-model', name: 'Test elevation', format: 'HeightGrid',
  providerId: dataset.providerId, datasetId: dataset.datasetId, rights: dataset.rights, attribution: dataset.attribution,
  originalFrame: dataset.frame, outputFrame: { crs: dataset.frame.crs, verticalCrs: dataset.frame.verticalCrs },
};

const EAST = 25_499_164.5;
const NORTH = 6_670_229.5;
const extent: [number, number, number, number] = [EAST, NORTH - 2, EAST + 2, NORTH];
type Coverage = ContextSnapshot['layers'][number]['coverage'];
const complete = (): Coverage => ({ status: 'complete', requestedExtent: extent, receivedExtent: extent, reasons: [] });
const partial = (reason: string): Coverage => ({ status: 'partial', requestedExtent: extent, receivedExtent: null, reasons: [reason] });

/** Three by three samples 1 m apart, rows from north to south, heights 10 to 18; `missing` samples have none. */
function grid(...missing: number[]): NativeGrid {
  return {
    width: 3, height: 3, origin: [EAST, NORTH], spacing: [1, -1],
    elevations: Float32Array.from({ length: 9 }, (_, i) => missing.includes(i) ? -32_767 : 10 + i),
    nodata: Uint8Array.from({ length: 9 }, (_, i) => Number(missing.includes(i))),
  };
}

const countFrees = (t: TestContext) => t.mock.method(IfcAPI.prototype, 'free').mock;

/** Every vertex the triangles use, as `east,north,height`. */
function usedPoints(snapshot: ContextSnapshot): Set<string> {
  const points = new Set<string>();
  for (const { mesh, origin } of snapshot.layers[0].features) {
    for (const index of mesh?.indices ?? []) {
      points.add([0, 1, 2].map(axis => (origin[axis] + (mesh?.positions[index * 3 + axis] ?? NaN)).toFixed(2)).join(','));
    }
  }
  return points;
}
const pointAt = (i: number) => [EAST + i % 3, NORTH - Math.floor(i / 3), 10 + i].map(value => value.toFixed(2)).join(',');
const triangles = (snapshot: ContextSnapshot) =>
  snapshot.layers[0].features.reduce((sum, feature) => sum + (feature.mesh?.indices.length ?? 0) / 3, 0);

test('a full grid becomes ground at the source coordinates, with north-to-south rows kept in place', { skip }, async t => {
  const freed = countFrees(t);
  const snapshot = await decodeNativeTerrain(grid(), source, complete());

  assert.deepEqual([snapshot.frame.crs, snapshot.frame.verticalCrs], ['EPSG:3879', 'EPSG:3900']);
  assert.deepEqual(snapshot.layers.map(layer => layer.kind), ['terrain']);
  assert.equal(triangles(snapshot), 8);
  assert.deepEqual([...usedPoints(snapshot)].sort(), Array.from({ length: 9 }, (_, i) => pointAt(i)).sort());
  assert.equal(snapshot.layers[0].complete, true);
  assert.deepEqual(snapshot.layers[0].coverage, complete());
  assert.deepEqual(snapshot.layers[0].issues, []);
  assert.equal(freed.callCount(), 1);
  assert.ok((await encodeContextSnapshotGlb(snapshot)).byteLength > 0);
});

test('a sample without a height leaves a hole, and the ground is reported as partial', { skip }, async t => {
  const freed = countFrees(t);
  const snapshot = await decodeNativeTerrain(grid(0), source, partial('The source has a gap.'));

  // The corner sample touches one cell; the triangle that uses it is left out.
  assert.equal(triangles(snapshot), 7);
  const used = usedPoints(snapshot);
  assert.ok(![...used].some(point => point.startsWith(`${EAST.toFixed(2)},${NORTH.toFixed(2)},`)), 'nothing is drawn at the missing sample');
  assert.deepEqual([...used].sort(), Array.from({ length: 8 }, (_, i) => pointAt(i + 1)).sort());
  const [layer] = snapshot.layers;
  assert.equal(layer.complete, false);
  assert.equal(layer.coverage.status, 'partial');
  assert.ok(layer.issues.some(issue => issue.code === 'native-terrain-gap' && issue.message === 'The source has a gap.'));
  assert.equal(freed.callCount(), 1);
  assert.ok((await encodeContextSnapshotGlb(snapshot)).byteLength > 0);
});

test('a height that is not a number is a missing sample even when the mask says it is present', { skip }, async () => {
  const input = grid();
  input.elevations[0] = Number.NaN;
  const snapshot = await decodeNativeTerrain(input, source, partial('The source has a gap.'));
  assert.equal(triangles(snapshot), 7);
});

test('a grid with no drawable triangle fails with the source reason, or a general one', { skip }, async t => {
  const freed = countFrees(t);
  // Every cell touches at least two missing samples, so no triangle has three heights.
  const holes = [1, 3, 5, 7];
  await assert.rejects(decodeNativeTerrain(grid(...holes), source, partial('The service returned water only.')), { message: 'The service returned water only.' });
  await assert.rejects(decodeNativeTerrain(grid(...holes), source, { ...complete(), status: 'partial' }), /no drawable ground/);
  assert.equal(freed.callCount(), 2);
});

test('the decoder handle is freed when the mesher refuses the bytes', { skip }, async t => {
  const freed = countFrees(t);
  await assert.rejects(decodeNativeHeightGrid(new TextEncoder().encode('{}'), source, complete()));
  assert.equal(freed.callCount(), 1);
});

test('a grid outside the sample budget, or with arrays of the wrong length, is refused before decoding', async t => {
  const freed = countFrees(t);
  const refused = { name: 'RangeError', message: 'Native terrain exceeds the height-grid budget' };
  const input = grid();
  for (const bad of [
    { ...input, width: 1 },
    { ...input, width: 513, height: 512 },
    { ...input, elevations: input.elevations.slice(1) },
    { ...input, nodata: input.nodata.slice(1) },
  ]) await assert.rejects(decodeNativeTerrain(bad, source, complete()), refused);
  assert.equal(freed.callCount(), 0);
});
