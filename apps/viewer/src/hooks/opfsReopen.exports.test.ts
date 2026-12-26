/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: a file opened a second time keeps its ordinary shapes in the browser's stored copy. Every
 * export must write what it writes on the first opening, or refuse; it must never write a file that
 * silently lacks shapes. Tools that need only boxes or volumes must find those too.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act, createElement } from 'react';
import type { DiffEntry } from '@ifc-lite/diff';
import type { MeshData } from '@ifc-lite/geometry';
import { initSync } from '@ifc-lite/wasm';
import { ComparePanel } from '../components/viewer/ComparePanel.js';
import type { CompareRef } from '../lib/compare/buildFingerprints.js';
import { describeChange } from '../lib/compare/describeChange.js';
import { buildCompareReport, reportToCsv } from '../lib/compare/exportReport.js';
import { exportModelIfcx } from '../lib/export/model-ifcx-export.js';
import { produceNativeGlb } from '../lib/export/native-glb.js';
import { readViewPdfSource } from '../lib/export/view-pdf/view-pdf-export-source.js';
import { buildCesiumModelForView } from '../lib/geo/cesium-model-glb.js';
import { buildKmzForResolvedGeoref } from '../lib/geo/kmz-export.js';
import { emptyPlacementState, importPlacements } from '../lib/model-placement/state.js';
import { buildPlacedSpatialIndex } from '../lib/model-placement/spatial-index.js';
import { readModelBounds } from '../sdk/adapters/model-bounds.js';
import { useViewerStore } from '../store/index.js';
import type { CompareResult } from '../store/slices/compareSlice.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { cleanup, render } from '../test/render.js';
import { addStoredModel, disk, firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '../test/reopened-model-fixture.js';
import { instancedModelRangeOf, withInstancedMeshes, withReleasedExportGeometry } from '../utils/instancedExport.js';
import { gatherProvedVolumes } from './useZoneApportionment.js';

before(() => {
  initSync({ module: readFileSync(new URL('../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url)) }); // assembles the GLB
  installBrowser();
});
after(restoreBrowser);
beforeEach(() => { discardInstancedShards(); useViewerStore.setState({ mutationViews: new Map(), modelPlacement: emptyPlacementState() }); });
afterEach(() => { cleanup(); useViewerStore.setState({ compareResult: null, compareSelectedKey: null }); });

const state = () => useViewerStore.getState();
const model = () => { const found = state().models.get(MODEL); assert.ok(found?.ifcDataStore && found.geometryResult); return { ...found, ifcDataStore: found.ifcDataStore, geometryResult: found.geometryResult }; };

/** One mesh as its element, its colour and where its corners are. */
const shapeOf = ({ expressId, color, positions, origin }: MeshData) =>
  JSON.stringify([expressId, color.map((c) => Math.round(c * 100)), Array.from(positions, (p, i) => Math.round((p + (origin?.[i % 3] ?? 0)) * 1000))]);

/** The same of every shape in a GLB file. */
function glbShapes(glb: Uint8Array): string[] {
  const view = new DataView(glb.buffer, glb.byteOffset), jsonLength = view.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
  const floats = (index: number) => {
    const { bufferView, byteOffset = 0, count, componentType } = gltf.accessors[index], { byteOffset: start = 0, byteStride = 12 } = gltf.bufferViews[bufferView];
    assert.equal(componentType, 5126);
    return Array.from({ length: count * 3 }, (_, i) => view.getFloat32(28 + jsonLength + start + byteOffset + Math.floor(i / 3) * byteStride + (i % 3) * 4, true));
  };
  type Node = { mesh?: number; children?: number[]; translation?: number[]; extras?: { expressId?: number } };
  const walk = ({ mesh, children = [], translation = [0, 0, 0], extras }: Node, at: number[]): string[] => {
    const origin = at.map((v, i) => v + translation[i]) as [number, number, number];
    return [...(mesh === undefined ? [] : gltf.meshes[mesh].primitives.map((p: { attributes: { POSITION: number }; material: number }) => shapeOf({
      expressId: extras?.expressId ?? -1, color: gltf.materials[p.material].pbrMetallicRoughness.baseColorFactor, positions: new Float32Array(floats(p.attributes.POSITION)), origin } as MeshData))),
    ...children.flatMap((child) => walk(gltf.nodes[child], origin))];
  };
  return gltf.scenes[0].nodes.flatMap((node: number) => walk(gltf.nodes[node], [0, 0, 0])).sort();
}

/** Every exporter, reduced to what its file holds. */
const EXPORTS: Record<string, () => Promise<unknown>> = {
  async shapes() { // KMZ's input, and the shared step of all the others
    const { meshes, totalTriangles } = await withReleasedExportGeometry((context) =>
      withInstancedMeshes(model().geometryResult, instancedModelRangeOf(MODEL, state().models), context), [MODEL]);
    return { totalTriangles, meshes: meshes.map((mesh) => [mesh.expressId, mesh.indices.length / 3, Math.round((mesh.positions[0] + (mesh.origin?.[0] ?? 0)) * 10)]).sort() };
  },
  async ifcx() {
    const { geometryResult, ifcDataStore: dataStore, idOffset, maxExpressId } = model();
    const { content } = await exportModelIfcx({ modelId: MODEL, geometryResult, idOffset, maxExpressId, models: state().models, dataStore, options: { includeGeometry: true, includeProperties: false, onlyTreeEntities: false } });
    const { data } = JSON.parse(content) as { data: { path: string; attributes?: Record<string, unknown> }[] };
    return data.filter(({ attributes }) => attributes?.['usd::usdgeom::mesh']).map(({ path, attributes }) => [path, attributes?.['usd::usdgeom::mesh'], attributes?.['bsi::ifc::presentation::diffuseColor'], attributes?.['bsi::ifc::presentation::opacity']]);
  },
  async glb() {
    const { blob } = await produceNativeGlb(MODEL, model(), { visibleOnly: true, includeMetadata: true, lit: true, colorSource: 'shading' });
    return glbShapes(new Uint8Array(await blob.arrayBuffer()));
  },
  async kmz() {
    let written: unknown;
    const { geometryResult, idOffset, maxExpressId } = model();
    await buildKmzForResolvedGeoref({ geometryResult, instancedModelRange: { modelId: MODEL, idOffset, maxExpressId }, name: MODEL, lengthUnitScale: 1, coordinateInfo: geometryResult.coordinateInfo,
      conversion: { id: 1, sourceCRS: 0, targetCRS: 0, eastings: 500_000, northings: 5_500_000, orthogonalHeight: 0 }, crs: { id: 2, name: 'EPSG:32632' } }, () => ({
      async init() {}, dispose() {}, exportKmzFromMeshes(meshes) { written = meshes.map(shapeOf).sort(); return new Uint8Array(1); } }));
    return written;
  },
  async worldView() {
    const { parts } = await buildCesiumModelForView({ geometryResult: model().geometryResult, geometryContentVersion: 0, hiddenIds: null, isolatedIds: null,
      visibilityVersion: 0, ghostExceptIds: null, selectedIds: null, ghostVersion: 0 });
    return parts.map(({ glb }) => glb.byteLength);
  },
  viewPdf: () => withReleasedExportGeometry((context) => {
    const source = readViewPdfSource(state(), context);
    assert.ok(source);
    return source.view.meshes.map((mesh) => mesh.expressId).sort();
  }),
};
const outputs = async () => Object.fromEntries(await Promise.all(Object.entries(EXPORTS).map(async ([name, run]) => [name, await run()])));

it('#14770 every export writes the same shapes when the file is opened again', async () => {
  await firstOpening();
  const first = await outputs();
  assert.equal((first.shapes as { totalTriangles: number }).totalTriangles, 72, 'three ordinary boxes and three instanced ones');
  assert.deepEqual(['ifcx', 'glb', 'kmz', 'viewPdf'].map((name) => (first[name] as unknown[]).length), [6, 6, 6, 6], 'also the two colours of wall 5, which IFCX merged into one shape (#14901)');
  for (const drawFirst of [true, false]) {
    await reopen({ drawFirst });
    assert.deepEqual(await outputs(), first);
    assert.equal(model().geometryResult.meshes.length, 0, 'an export does not keep the shapes in memory');
  }
});

/** What can be asked for while the model is drawn but still empty: an export of all that is visible. */
const startInGap = () => {
  const { models } = state();
  assert.ok(models.get(MODEL) && !models.get(MODEL)?.geometryResult && !models.get(MODEL)?.ifcDataStore, 'on screen, and nothing read yet');
  return Promise.allSettled([EXPORTS.shapes(), EXPORTS.viewPdf()]);
};

it('#14752 an export asked for between the drawn scene and its data has every shape, and so has one at the first moment of the data', async () => {
  await firstOpening();
  const first = await outputs();
  let early: ReturnType<typeof startInGap> | undefined, atOnce: ReturnType<typeof outputs> | undefined;
  await reopen({ inGap() {
    early = startInGap();
    const stop = useViewerStore.subscribe(({ models }) => { if (models.get(MODEL)?.geometryResult) { stop(); atOnce = outputs(); } });
  } });
  assert.deepEqual(await early, [first.shapes, first.viewPdf].map((value) => ({ status: 'fulfilled', value })));
  assert.deepEqual(await atOnce, first);
});

it('#14752 an export asked for in between refuses when the copy cannot be read, and when the scene is taken away again', async () => {
  await firstOpening();
  let early: ReturnType<typeof startInGap> | undefined;
  await reopen({ inGap() { disk.files.set('cpu.bin', new ArrayBuffer(64)); early = startInGap(); } });
  for (const result of await early ?? []) assert.match(String(result.status === 'rejected' && result.reason), /“house” could not be read/);

  await firstOpening();
  await assert.rejects(reopen({ inGap() { disk.files.set('meta.bin', new ArrayBuffer(64)); early = startInGap(); } }), /the stored copy was used/);
  for (const result of await early ?? []) assert.match(String(result.status === 'rejected' && result.reason), /The model changed while the result was being prepared/);
});

it('#14770 an export refuses when the stored copy cannot be read, instead of writing the shapes it has', async () => {
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();
  for (const [name, run] of Object.entries(EXPORTS)) await assert.rejects(run(), /“house” could not be read/, name);
});

it('#14770 an export refuses when an instanced shape is gone', async () => {
  await firstOpening();
  const scene = await reopen();
  scene.removeInstancedTemplatesForModel(0);
  for (const [name, run] of Object.entries(EXPORTS)) await assert.rejects(run(), /“house” could not be read/, name);
});

it('#14770 a caller that did not read the stored copy gets an error, never the partial list', async () => {
  await firstOpening();
  await reopen();
  assert.throws(() => withInstancedMeshes(model().geometryResult, instancedModelRangeOf(MODEL, state().models)), /“house” could not be read/);
});

it('#14770 boxes, volumes and the spatial index are the same when the file is opened again', async () => {
  const read = async () => {
    await buildPlacedSpatialIndex(state(), MODEL);
    const index = model().ifcDataStore.spatialIndex;
    assert.ok(index);
    return {
      boxes: [1, 2, 3, 4, 5].map((expressId) => readModelBounds(useViewerStore, { modelId: MODEL, expressId })),
      index: [...index.queryAABB({ min: [-99, -99, -99], max: [99, 99, 99] })].sort(),
      volumes: [...gatherProvedVolumes().byGlobalId].sort(),
    };
  };
  await firstOpening();
  const first = await read();
  assert.ok(first.boxes[0] && first.boxes[1], 'the ordinary walls have boxes');
  assert.deepEqual(first.volumes, [[1, 0.5], [2, 1], [5, 2.5]], 'and volumes');
  await reopen();
  assert.deepEqual(await read(), first);
});

it('#14770 a comparison reports how far an element moved, not a new shape, when the file is opened again', async () => {
  const side = (id: number) => ({ ref: { modelId: MODEL, localId: id, globalId: id }, key: `wall ${id}`, ifcType: 'IfcWall' });
  // Wall 2 is wall 1's box, half a metre along.
  const entry = { key: 'wall 1', state: 'modified', changeKinds: ['geometry'], base: side(1), head: side(2) } as DiffEntry<CompareRef>;
  const result = { baseModelId: MODEL, headModelId: MODEL, baseName: 'A', headName: 'B', scope: 'both', geometryUnavailable: false, excludedHiddenIds: new Set(),
    diff: { scope: 'both', excludedTypes: [], entries: [entry], byKey: new Map(), counts: { added: 0, modified: 1, deleted: 0, unchanged: 0 } } } as unknown as CompareResult;
  const read = () => {
    const [{ change, movedDistance }] = buildCompareReport(result, state().models).rows;
    return { change, movedDistance, panel: describeChange(entry, state().models)?.geometry };
  };
  await firstOpening();
  const first = read();
  assert.deepEqual([first.change, first.movedDistance], ['Moved', 0.5]);
  await reopen();
  assert.deepEqual(read(), first);
});

// #14846: until #14787 the boxes of a turned model's stored shapes are withheld. That is no evidence of another shape.
const turn = (angle: number) => useViewerStore.setState({ modelPlacement: importPlacements(emptyPlacementState(),
  new Map([[MODEL, { translation: [0, 0, 0], rotation: { angle, pivot: [0, 0, 0] }, locked: false }]])) });

const drawn = (id: number) => ({ ref: { modelId: MODEL, localId: id, globalId: id, meshed: true }, key: 'wall', ifcType: 'IfcWall' });
// Wall 2 is wall 1's box, half a metre along.
const moved = { key: 'wall', state: 'modified', changeKinds: ['geometry'], base: drawn(1), head: drawn(2) } as DiffEntry<CompareRef>;
const comparison = { baseModelId: MODEL, headModelId: MODEL, baseName: 'A', headName: 'B', scope: 'both', geometryUnavailable: false, excludedHiddenIds: new Set(),
  diff: { scope: 'both', excludedTypes: [], entries: [moved], byKey: new Map([['wall', moved]]), counts: { added: 0, modified: 1, deleted: 0, unchanged: 0 } } } as unknown as CompareResult;

it('#14846 the report does not say that an element was reshaped because its box is withheld', async () => {
  await firstOpening();
  await reopen();
  const read = () => { const [{ change, movedDistance }] = buildCompareReport(comparison, state().models).rows; return [change, movedDistance]; };
  assert.deepEqual(read(), ['Moved', 0.5]);
  turn(Math.PI / 2);
  assert.equal(read()[0], 'Geometry changed');
  assert.doesNotMatch(reportToCsv(buildCompareReport(comparison, state().models)), /Reshaped|Moved,|0\.0000/, 'the CSV gives no distance');
  assert.equal(describeChange(moved, state().models)?.geometry?.reshaped, false);
  turn(0);
  assert.deepEqual(read(), ['Moved', 0.5], 'heading 0 brings the distance back');
});

it('#14846 the details of a selected change follow a turn of the model while they are open', async () => {
  await firstOpening();
  await reopen();
  addStoredModel('annex', []); // the panel shows a comparison only beside a second model
  useViewerStore.setState({ compareBaseModelId: MODEL, compareHeadModelId: MODEL, compareResult: comparison, compareSelectedKey: 'wall' });
  const panel = render(createElement(ComparePanel));
  const text = () => panel.textContent ?? '';
  assert.match(text(), /0\.5/, 'in place, it shows how far the element moved');
  act(() => turn(Math.PI / 2));
  assert.match(text(), /cannot be compared/);
  assert.doesNotMatch(text(), /Reshaped/i);
  act(() => turn(0));
  assert.match(text(), /0\.5/);
  assert.doesNotMatch(text(), /cannot be compared/);
});
