/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12215: the from-bytes GLB assembler hands wasm LOCAL ids. It runs only for a
 * model at `idOffset` 0 (`glb-export-source.ts`), so in a federation that is the
 * first model, and the other model's renderer ids in the hidden/isolated sets
 * must not reach wasm as if they were this model's locals.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { GeometryProcessor, type GeometryResult, type MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { withReleasedExportGeometry } from '@/utils/instancedExport';
import { buildKmzForResolvedGeoref } from '../geo/kmz-export.js';
import { withIfcxModelGeometry } from './model-ifcx-export.js';
import { produceNativeGlb } from './native-glb.js';

afterEach(() => { mock.restoreAll(); });
beforeEach(() => { useViewerStore.getState().resetViewerState(); });

function geometry(ids: number[]): GeometryResult {
  const meshes = ids.map((expressId): MeshData => ({ expressId, positions: new Float32Array(9), normals: new Float32Array(9),
    indices: Uint32Array.of(0, 1, 2), color: [1, 1, 1, 1] }));
  return { meshes, totalTriangles: meshes.length, totalVertices: meshes.length * 3, coordinateInfo: {} as GeometryResult['coordinateInfo'] };
}

it("#12215 from-bytes GLB in a federation passes only the exported model's local ids", async () => {
  const a = { ...fixtureModel('a', { idOffset: 0 }), maxExpressId: 3,
    sourceFile: new File(['unused by the mock'], 'a.ifc'), geometryResult: geometry([1, 2, 3]) };
  const b = { ...fixtureModel('b', { idOffset: 1000 }), maxExpressId: 3 };
  useViewerStore.setState({
    ...fixtureModels(a, b),
    // 1..3 are model a's; 1001..1003 are model b's locals 1..3.
    hiddenEntities: new Set([2, 1002]),
    classFilter: { ids: new Set([1, 3, 1001]), label: 'IfcWall' },
  });
  mock.method(GeometryProcessor.prototype, 'init', async () => undefined);
  if (typeof GeometryProcessor.prototype.ensureExtras === 'function') {
    mock.method(GeometryProcessor.prototype, 'ensureExtras', async () => undefined);
  }
  mock.method(GeometryProcessor.prototype, 'dispose', () => undefined);
  let hidden: number[] | undefined;
  let isolated: number[] | undefined;
  mock.method(GeometryProcessor.prototype, 'exportGlb', (_bytes: Uint8Array, _meta: boolean, h: Uint32Array, i: Uint32Array | undefined) => {
    hidden = [...h].sort((x, y) => x - y);
    isolated = i && [...i].sort((x, y) => x - y);
    return Uint8Array.of(1);
  });

  const out = await produceNativeGlb('a', a, { visibleOnly: true, includeMetadata: false, lit: true, colorSource: 'rendering' });

  assert.equal(out.fromSourceBytes, true, 'the from-bytes path must have run');
  assert.deepEqual(hidden, [2], "b's 1002 is not a local id of a");
  assert.deepEqual(isolated, [1, 3], "b's 1001 is not a local id of a");
});

/** #14812: an export that waited while its model was replaced under the same id writes nothing. */
function opened(name: string, loadedAt: number, parsed = true) {
  return { ...fixtureModel('a', { idOffset: 0 }), ...(parsed ? {} : { ifcDataStore: null }), name, loadedAt, maxExpressId: 1, sourceFile: new File([name], name), geometryResult: geometry([1]) };
}
type Opened = ReturnType<typeof opened>;

const written: string[] = [];
const glb = (colorSource: 'rendering' | 'shading') => (model: Opened) =>
  produceNativeGlb('a', model, { visibleOnly: false, includeMetadata: false, lit: true, colorSource });
const EXPORTS: Record<string, (model: Opened) => Promise<unknown>> = {
  'a GLB from the source file': glb('rendering'),
  'a GLB from the shown shapes': glb('shading'),
  'an IFCX': (model) => withIfcxModelGeometry({ modelId: 'a', geometryResult: model.geometryResult, idOffset: 0, maxExpressId: 1, models: useViewerStore.getState().models },
    () => { written.push(model.name); }),
  'a KMZ': (model) => buildKmzForResolvedGeoref({ geometryResult: model.geometryResult, instancedModelRange: { modelId: 'a', idOffset: 0, maxExpressId: 1 }, name: 'a', lengthUnitScale: 1,
    coordinateInfo: undefined, conversion: { id: 1, sourceCRS: 0, targetCRS: 0, eastings: 500_000, northings: 5_500_000, orthogonalHeight: 0 }, crs: { id: 2, name: 'EPSG:32632' } },
  () => ({ async init() {}, dispose() {}, exportKmzFromMeshes() { written.push(model.name); return Uint8Array.of(1); } })),
};

for (const [what, run] of Object.entries(EXPORTS)) {
  it(`#14812 ${what} refuses when its model was replaced while it waited, and is written when it was not`, async () => {
    for (const method of ['init', 'ensureExtras'] as const) mock.method(GeometryProcessor.prototype, method, async () => undefined);
    mock.method(GeometryProcessor.prototype, 'dispose', () => undefined);
    mock.method(GeometryProcessor.prototype, 'exportGlb', (bytes: Uint8Array) => { written.push(new TextDecoder().decode(bytes)); return Uint8Array.of(1); });
    mock.method(GeometryProcessor.prototype, 'exportGlbFromMeshes', () => { written.push('old.ifc'); return Uint8Array.of(1); });
    const replacements: [string, boolean, (old: Opened) => Opened][] = [
      ['collapsed only', true, (old) => ({ ...old, collapsed: true })],
      ['another file', true, () => opened('new.ifc', 2)],
      // Lined up with the other models: the same file and date, loaded again.
      ['loaded again', true, (old) => ({ ...opened('old.ifc', 1), sourceFile: old.sourceFile })],
      ['loaded again before it was parsed', false, (old) => ({ ...opened('old.ifc', 1, false), sourceFile: old.sourceFile })],
    ];
    for (const [how, parsed, replace] of replacements) {
      const replaced = how !== 'collapsed only';
      written.length = 0;
      const old = opened('old.ifc', 1, parsed);
      useViewerStore.setState(fixtureModels(old));
      let finish!: () => void;
      const first = withReleasedExportGeometry(() => new Promise<void>((resolve) => { finish = resolve; }));
      while (!finish) await new Promise((resolve) => { setImmediate(resolve); });
      const waiting = run(old).then(() => 'written', (error: Error) => error.message);
      useViewerStore.setState(({ models }) => ({ models: new Map(models).set('a', replace(old)) }));
      finish();
      await first;
      if (replaced) assert.match(await waiting, /The model changed while the result was being prepared/, how);
      else assert.equal(await waiting, 'written');
      assert.deepEqual(written, replaced ? [] : ['old.ifc'], how);
    }
  });
}
