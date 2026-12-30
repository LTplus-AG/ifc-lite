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

test('the same place is downloaded once, however often the globe is rebuilt', async () => {
  let downloads = 0;
  const load = (longitude: number) => loadOpenBuildings(Cesium, { latitude: 10, longitude }, new AbortController().signal, async () => {
    downloads++;
    return new File([(await encodeContextSnapshotGlb(inFile)).slice()], 'context.glb');
  });
  assert.ok(await load(20) instanceof Cesium.Primitive);
  await load(20);
  assert.equal(downloads, 1, 'the same buildings were downloaded again');
  await load(21);
  assert.equal(downloads, 2);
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

test('OpenBuildingsSession clears an earlier incomplete warning when a new location loads buildings', async () => {
  const primitives: unknown[] = [], credits: unknown[] = [];
  const viewer = {
    scene: { primitives: { add: (p: unknown) => { primitives.push(p); return p; }, remove: (p: unknown) => primitives.splice(primitives.indexOf(p), 1) }, requestRender() {} },
    creditDisplay: { addStaticCredit: (c: unknown) => credits.push(c), removeStaticCredit: (c: unknown) => credits.splice(credits.indexOf(c), 1) },
  } as unknown as InstanceType<typeof Cesium.Viewer>;
  const lifetime = new CesiumViewerLifetime(viewer);
  const tilesetRef: { current: { shadows?: unknown } | null } = { current: null };
  let incomplete = false, loaded = 0;
  const fake = { destroy() {} } as unknown as Cesium.Primitive;
  const session = new OpenBuildingsSession(Cesium, lifetime, tilesetRef, () => { loaded++; }, () => { incomplete = true; }, () => { incomplete = false; },
    async (_C, place) => (place.latitude > 47 ? fake : null));
  const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); };
  session.update({ latitude: 46, longitude: 8 });
  await until(() => incomplete);
  assert.equal(incomplete, true, 'empty site raises warning');
  session.update({ latitude: 47.37, longitude: 8.54 });
  await until(() => loaded === 1);
  assert.deepEqual([incomplete, loaded, primitives.length, credits.length], [false, 1, 1, 1], 'recovered site clears warning and attaches buildings');
  session.update(null);
  assert.deepEqual([primitives.length, credits.length, tilesetRef.current], [0, 0, null]);
  lifetime.retire();
});
