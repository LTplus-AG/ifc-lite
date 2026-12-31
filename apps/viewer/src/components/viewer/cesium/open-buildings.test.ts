/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Cesium from 'cesium';
import proj4 from 'proj4';
import { egm96Undulation } from '@ifc-lite/geo';
import { encodeContextSnapshotGlb, type ContextSnapshot } from '@ifc-lite/site-context';
import { loadOpenBuildings, mergeBuildings, siteToGlobe, utmAt } from './open-buildings';
import { OpenBuildingsSession } from './open-buildings-session';
import { CesiumViewerLifetime } from './cesium-viewer-lifetime';

test('every place has its UTM zone', () => {
  assert.deepEqual([utmAt(8.54, 47.37), utmAt(-74, 40.7), utmAt(36.8, -1.29), utmAt(180, 0)].map(({ crs }) => crs),
    ['EPSG:32632', 'EPSG:32618', 'EPSG:32737', 'EPSG:32660']);
});

test('buildings stand on the globe where the map has them, to a few centimetres', () => {
  for (const [lon, lat] of [[8.54, 47.37], [-74.01, 40.71], [36.82, -1.29]]) {
    const { definition } = utmAt(lon, lat);
    const [east, north] = proj4('EPSG:4326', definition, [lon, lat]);
    const matrix = Cesium.Matrix4.fromArray(siteToGlobe([east, north], definition));
    for (const [x, y, height] of [[0, 0, 0], [500, 0, 30], [0, -500, 30], [350, 350, 400]]) {
      const [placeLon, placeLat] = proj4(definition, 'EPSG:4326', [east + x, north + y]);
      const wanted = Cesium.Cartesian3.fromDegrees(placeLon, placeLat, height + egm96Undulation(placeLat, placeLon));
      const got = Cesium.Matrix4.multiplyByPoint(matrix, new Cesium.Cartesian3(x, y, height), new Cesium.Cartesian3());
      const off = Cesium.Cartesian3.distance(got, wanted);
      assert.ok(off < 0.06, `${off.toFixed(3)} m off at ${x}, ${y} in ${lat}, ${lon}`);
    }
  }
});

const mesh = (at: number) => ({ positions: [at, 0, 0, at + 1, 0, 0, at, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2] });
const snapshot = { frame: { origin: [100, 200, 0] }, layers: [{ features: [
  { origin: [110, 220, 400], mesh: mesh(0) }, { origin: [90, 180, 410], mesh: null }, { origin: [90, 180, 410], mesh: mesh(5) },
] }] } as unknown as ContextSnapshot;

test('all buildings become one mesh around the site, each at its own place', () => {
  const { positions, normals, indices } = mergeBuildings(snapshot);
  assert.deepEqual([...indices], [0, 1, 2, 3, 4, 5]);
  assert.deepEqual([...positions.slice(0, 3), ...positions.slice(9, 12)], [10, 20, 400, -5, -20, 410]);
  assert.equal(normals.length, 18);
});

const inFile: ContextSnapshot = {
  frame: { crs: 'EPSG:32634', verticalCrs: null, origin: [390000, 1105000, 0], unit: 'metre', axes: 'east-north-up' },
  requiredCapabilities: [],
  sources: [{
    id: 's', providerId: 'test', datasetId: 'one', release: '1',
    frame: { crs: 'EPSG:32634', verticalCrs: null, horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
    operation: { kind: 'identity', description: 'none', accuracyMetres: null },
    rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' }, provenance: {},
  }],
  layers: [{
    kind: 'buildings', complete: true, issues: [], attribution: [],
    coverage: { status: 'complete', requestedExtent: [390000, 1105000, 390100, 1105100], receivedExtent: [390000, 1105000, 390100, 1105100], reasons: [] },
    features: [{ id: 'b', sourceId: 's', sourceObjectId: 'b', ifcType: 'IfcBuilding', name: 'b', origin: [390010, 1105010, 5], attributes: {}, provenance: {},
      mesh: { positions: new Float32Array(mesh(0).positions), normals: new Float32Array(mesh(0).normals), indices: new Uint32Array([0, 1, 2]), parts: [{ name: 'roof', firstIndex: 0, indexCount: 3 }] } }],
  }],
};

test('the same place is downloaded once when complete, and incomplete snapshots are not cached', async () => {
  let downloads = 0;
  let complete = true;
  const load = (longitude: number) => loadOpenBuildings(Cesium, { latitude: 10, longitude }, new AbortController().signal, async () => {
    downloads++;
    const fileSnapshot: ContextSnapshot = { ...inFile, layers: inFile.layers.map((layer) => ({ ...layer, complete })) };
    return new File([(await encodeContextSnapshotGlb(fileSnapshot)).slice()], 'context.glb');
  });
  const first = await load(20);
  assert.ok(first?.primitive instanceof Cesium.Primitive);
  assert.equal(first?.complete, true);
  await load(20);
  assert.equal(downloads, 1, 'the same complete buildings were downloaded again');
  complete = false;
  const partial = await load(21);
  assert.ok(partial?.primitive instanceof Cesium.Primitive);
  assert.equal(partial?.complete, false);
  await load(21);
  assert.equal(downloads, 3, 'an incomplete snapshot must not be cached');
});

test('the request does not carry the exact position', async () => {
  const bounds: number[][] = [];
  const stop = new Error('seen');
  for (const longitude of [8.54001, 8.54009]) {
    await assert.rejects(loadOpenBuildings(Cesium, { latitude: 47.37001, longitude }, new AbortController().signal, async (request) => {
      if ('bounds' in request) bounds.push([...request.bounds]);
      throw stop;
    }), stop);
  }
  assert.equal(bounds.length, 2);
  assert.deepEqual(bounds[0], bounds[1], 'two places in one cell must ask for the same box');
});

test('OpenBuildingsSession retries same-origin failures and preserves warnings on partial snapshots', async () => {
  const primitives: unknown[] = [], credits: unknown[] = [];
  const viewer = {
    scene: { primitives: { add: (p: unknown) => { primitives.push(p); return p; }, remove: (p: unknown) => primitives.splice(primitives.indexOf(p), 1) }, requestRender() {} },
    creditDisplay: { addStaticCredit: (c: unknown) => credits.push(c), removeStaticCredit: (c: unknown) => credits.splice(credits.indexOf(c), 1) },
  } as unknown as InstanceType<typeof Cesium.Viewer>;
  const lifetime = new CesiumViewerLifetime(viewer);
  const tilesetRef: { current: { shadows?: unknown } | null } = { current: null };
  let incomplete = false, loaded = 0, calls = 0;
  const partialPrimitive = { id: 'partial', destroy() {} } as unknown as Cesium.Primitive;
  const completePrimitive = { id: 'complete', destroy() {} } as unknown as Cesium.Primitive;
  const outcomes: Array<() => Promise<{ primitive: Cesium.Primitive; complete: boolean } | null>> = [
    async () => null,
    async () => { throw new Error('offline'); },
    async () => ({ primitive: partialPrimitive, complete: false }),
    async () => ({ primitive: completePrimitive, complete: true }),
  ];
  const session = new OpenBuildingsSession(Cesium, lifetime, tilesetRef, () => { loaded++; }, () => { incomplete = true; }, () => { incomplete = false; },
    async () => outcomes[calls++]());
  const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); };
  const warn = console.warn;
  console.warn = () => {};
  try {
    // 1. Null result sets warning and keeps cached origin so same-origin updates do not re-download.
    session.update({ latitude: 46, longitude: 8 });
    await until(() => incomplete && calls === 1);
    assert.equal(incomplete, true, 'empty site raises warning');
    session.update({ latitude: 46, longitude: 8 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls, 1, 'empty site must keep cached origin without retrying');
    // 2. Rejected load clears cached origin so same-origin retry runs.
    incomplete = false;
    session.update({ latitude: 46.5, longitude: 8.5 });
    await until(() => incomplete && calls === 2);
    assert.equal(incomplete, true, 'failed load raises warning');
    // 3. Same-origin retry runs and partial snapshot attaches buildings while preserving the warning.
    incomplete = false;
    session.update({ latitude: 46.5, longitude: 8.5 });
    await until(() => loaded === 1);
    assert.deepEqual([incomplete, loaded, calls, credits.length], [true, 1, 3, 1], 'partial site attaches buildings while keeping warning');
    assert.deepEqual(primitives, [partialPrimitive]);
    assert.equal(tilesetRef.current, partialPrimitive);
    // 4. Complete load at a new location replaces the partial primitive and clears warning.
    session.update({ latitude: 47.37, longitude: 8.54 });
    await until(() => loaded === 2);
    assert.deepEqual([incomplete, loaded, calls, credits.length], [false, 2, 4, 1], 'complete site clears warning and attaches buildings');
    assert.deepEqual(primitives, [completePrimitive]);
    assert.equal(tilesetRef.current, completePrimitive);
  } finally { console.warn = warn; }
  session.update(null);
  assert.deepEqual([primitives.length, credits.length, tilesetRef.current], [0, 0, null]);
  lifetime.retire();
});
