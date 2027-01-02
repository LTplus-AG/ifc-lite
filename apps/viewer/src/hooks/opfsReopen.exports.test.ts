/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: a file opened a second time keeps its ordinary shapes in the browser's stored copy. Every
 * export must write what it writes on the first opening, or refuse; it must never write a file that
 * silently lacks shapes. Tools that need only boxes or volumes must find those too. #14787: the same
 * once the model was turned, moved to a shared frame or aligned.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act, createElement } from 'react';
import type { DiffEntry } from '@ifc-lite/diff';
import type { MeshData } from '@ifc-lite/geometry';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { initSync } from '@ifc-lite/wasm';
import { ComparePanel } from '../components/viewer/ComparePanel.js';
import { subscribeModelRotationSync } from '../components/viewer/useModelRotationSync.js';
import type { CompareRef } from '../lib/compare/buildFingerprints.js';
import { describeChange } from '../lib/compare/describeChange.js';
import { buildCompareReport, reportToCsv } from '../lib/compare/exportReport.js';
import { exportModelIfcx } from '../lib/export/model-ifcx-export.js';
import { produceNativeGlb } from '../lib/export/native-glb.js';
import { readViewPdfSource } from '../lib/export/view-pdf/view-pdf-export-source.js';
import { buildCesiumModelForView, cesiumModelGLBKey, cesiumPlacementKey, type CesiumModelGLBInput } from '../lib/geo/cesium-model-glb.js';
import { spatialReferenceFromIfc } from '../lib/geo/ifc-spatial-reference.js';
import { buildKmzForResolvedGeoref } from '../lib/geo/kmz-export.js';
import { modelRotationBaker } from '../lib/model-placement/rotation-bake.js';
import { emptyPlacementState } from '../lib/model-placement/state.js';
import { buildPlacedSpatialIndex } from '../lib/model-placement/spatial-index.js';
import { readModelBounds } from '../sdk/adapters/model-bounds.js';
import * as cpu from '../services/opfs-cache/opfs-cpu-geometry.js';
import { checksumPayload, packFramedSection, PayloadPacker, unpackFramedSection } from '../services/opfs-cache/opfs-format.js';
import { getOpfsAnalysisBacking } from '../services/opfs-cache/opfs-analysis-backing.js';
import { useViewerStore } from '../store/index.js';
import type { CompareResult } from '../store/slices/compareSlice.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { cleanup, render } from '../test/render.js';
import { addStoredModel, disk, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser, tryReopen, wall } from '../test/reopened-model-fixture.js';
import { bringIntoMemory, moveToSharedFrame, rebuildScene } from '../test/reopened-model-control.js';
import { fixtureModel } from '../test/store-fixture.js';
import { instancedModelRangeOf, withInstancedMeshes, withReleasedExportGeometry } from '../utils/instancedExport.js';
import { realignFederationModels, type RealignableModel } from './ingest/federationRealign.js';
import { gatherProvedVolumes } from './useZoneApportionment.js';

before(() => {
  initSync({ module: readFileSync(new URL('../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url)) }); // assembles the GLB
  installBrowser();
});
after(restoreBrowser);
const fresh = () => { discardInstancedShards(); modelRotationBaker.clear(); useViewerStore.setState({ mutationViews: new Map(), modelPlacement: emptyPlacementState() }); };
beforeEach(fresh);
afterEach(() => { cleanup(); useViewerStore.setState({ compareResult: null, compareSelectedKey: null }); });

const state = () => useViewerStore.getState();
const model = () => { const found = state().models.get(MODEL); assert.ok(found?.ifcDataStore && found.geometryResult); return { ...found, ifcDataStore: found.ifcDataStore, geometryResult: found.geometryResult }; };

/** One mesh as its element, its colour and where its corners are. */
const shapeOf = ({ expressId, color, positions, origin }: MeshData) =>
  JSON.stringify([expressId, color.map((c) => Math.round(c * 100)), Array.from(positions, (p, i) => Math.round((p + (origin?.[i % 3] ?? 0)) * 1000))]);

/** The contents of a GLB file, and a reader for its corners. */
function openGlb(glb: Uint8Array) {
  const view = new DataView(glb.buffer, glb.byteOffset), jsonLength = view.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
  const floats = (index: number) => {
    const { bufferView, byteOffset = 0, count, componentType } = gltf.accessors[index], { byteOffset: start = 0, byteStride = 12 } = gltf.bufferViews[bufferView];
    assert.equal(componentType, 5126);
    return Array.from({ length: count * 3 }, (_, i) => view.getFloat32(28 + jsonLength + start + byteOffset + Math.floor(i / 3) * byteStride + (i % 3) * 4, true));
  };
  return { gltf, floats };
}
/** Every shape in a GLB file, as {@link shapeOf} gives it. */
function glbShapes(glb: Uint8Array): string[] {
  const { gltf, floats } = openGlb(glb);
  type Node = { mesh?: number; children?: number[]; translation?: number[]; extras?: { expressId?: number } };
  const walk = ({ mesh, children = [], translation = [0, 0, 0], extras }: Node, at: number[]): string[] => {
    const origin = at.map((v, i) => v + translation[i]) as [number, number, number];
    return [...(mesh === undefined ? [] : gltf.meshes[mesh].primitives.map((p: { attributes: { POSITION: number }; material: number }) => shapeOf({
      expressId: extras?.expressId ?? -1, color: gltf.materials[p.material].pbrMetallicRoughness.baseColorFactor, positions: new Float32Array(floats(p.attributes.POSITION)), origin } as MeshData))),
    ...children.flatMap((child) => walk(gltf.nodes[child], origin))];
  };
  return gltf.scenes[0].nodes.flatMap((node: number) => walk(gltf.nodes[node], [0, 0, 0])).sort();
}

const worldViewInput = (): CesiumModelGLBInput => ({ geometryResult: model().geometryResult, geometryContentVersion: state().geometryContentVersion,
  placementKey: cesiumPlacementKey(state().modelPlacement), hiddenIds: null, isolatedIds: null, visibilityVersion: 0, ghostExceptIds: null, selectedIds: null, ghostVersion: 0 });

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
    const { parts } = await buildCesiumModelForView(worldViewInput());
    return parts.map(({ glb }) => {
      const { gltf, floats } = openGlb(glb), corners = floats(gltf.meshes[0].primitives[0].attributes.POSITION).map((v) => Math.round(v * 1000) || 0);
      return Array.from({ length: corners.length / 24 }, (_, box) => corners.slice(box * 24, box * 24 + 24).join()).sort(); // eight corners each
    });
  },
  viewPdf: () => withReleasedExportGeometry((context) => {
    const source = readViewPdfSource(state(), context);
    assert.ok(source);
    return source.view.meshes.map((mesh) => shapeOf(mesh as MeshData)).sort();
  }),
};
type Output = Record<string, unknown>;
const outputs = async (): Promise<Output> => Object.fromEntries(await Promise.all(Object.entries(EXPORTS).map(async ([name, run]) => [name, await run()])));

/** What the tools that read boxes and volumes find. */
async function measured() {
  await buildPlacedSpatialIndex(state(), MODEL);
  const index = model().ifcDataStore.spatialIndex;
  assert.ok(index);
  return {
    boxes: [1, 2, 3, 4, 5].map((expressId) => readModelBounds(useViewerStore, { modelId: MODEL, expressId })),
    index: [...index.queryAABB({ min: [-9999, -9999, -9999], max: [9999, 9999, 9999] })].sort(),
    /** The elements in each square metre around the origin. */
    squares: Array.from({ length: 60 * 60 }, (_, i) => {
      const x = (i % 60) - 30, z = Math.floor(i / 60) - 30;
      return [...new Set(index.queryAABB({ min: [x + 0.1, 0.1, z + 0.1], max: [x + 0.4, 0.4, z + 0.4] }))].sort().join();
    }),
    volumes: [...gatherProvedVolumes().byGlobalId].sort(),
    moved: comparison(),
  };
}
const side = (id: number) => ({ ref: { modelId: MODEL, localId: id, globalId: id, meshed: true }, key: `wall ${id}`, ifcType: 'IfcWall' });
// Wall 2 is wall 1's box, half a metre along.
const entry = { key: 'wall 1', state: 'modified', changeKinds: ['geometry'], base: side(1), head: side(2) } as DiffEntry<CompareRef>;
const compared = { baseModelId: MODEL, headModelId: MODEL, baseName: 'A', headName: 'B', scope: 'both', geometryUnavailable: false, excludedHiddenIds: new Set(),
  diff: { scope: 'both', excludedTypes: [], entries: [entry], byKey: new Map([[entry.key, entry]]), counts: { added: 0, modified: 1, deleted: 0, unchanged: 0 } } } as unknown as CompareResult;
function comparison() {
  const [{ change, movedDistance }] = buildCompareReport(compared, state().models).rows;
  return { change, movedDistance, panel: describeChange(entry, state().models)?.geometry };
}

/** A second model, whose render frame starts at `x` metres east. */
function addAnnex(x?: number) {
  const annex = { ...fixtureModel('annex', { idOffset: 100 }), loadedAt: 1 }, coordinateInfo = structuredClone(model().geometryResult.coordinateInfo);
  annex.geometryResult = { meshes: [wall(101, 0, [1, 0, 0, 1])], totalVertices: 8, totalTriangles: 12,
    coordinateInfo: { ...coordinateInfo, ...(x === undefined ? {} : { wasmRtcOffset: { x, y: 0, z: 0 } }) } };
  useViewerStore.setState(({ models }) => ({ models: new Map(models).set('annex', annex) }));
  return annex;
}
const turn = (angle: number) => state().setModelRotation([MODEL], { angle, pivot: [4, 0, 0] });
/** What puts a model somewhere else than its stored copy has it, as the features do it. */
const PLACES: Record<string, () => Promise<void>> = {
  // Only a model without instanced shapes is moved. First in this file: the store remembers for good which model ids had any.
  'moved to the frame of a second model': async () => {
    addAnnex(1000);
    await moveToSharedFrame(MODEL);
  },
  turned: async () => { await turn(Math.PI / 2); rebuildScene(); }, // as the viewport does after a turn
  'aligned to a second model': async () => {
    const annex = addAnnex();
    const projectedCRS: ProjectedCRS = { id: 4, name: 'EPSG:2056', verticalDatum: 'EPSG:5729', mapUnitScale: 1 };
    const placed = (eastings: number) => {
      const mapConversion: MapConversion = { id: 1, sourceCRS: 2, targetCRS: 3, eastings, northings: 0, orthogonalHeight: 0, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 };
      return spatialReferenceFromIfc({ mapConversion, projectedCRS, lengthUnitScale: 1 });
    };
    await bringIntoMemory(MODEL);
    const result = await realignFederationModels<RealignableModel>({
      models: [...state().models], anchorModelId: 'annex', anchorModel: annex,
      resolveGeoref: (id, { geometryResult }) => ({ spatialReference: placed(id === MODEL ? 0 : 500), coordinateInfo: geometryResult?.coordinateInfo }),
      commit: (patches) => { for (const [id, patch] of patches) state().updateModel(id, patch); },
    });
    assert.ok(!result.stale);
    assert.deepEqual(result.movedModelIds, [MODEL]);
    state().bumpGeometryContentVersion(); // as the re-align does after it
  },
};
for (const [what, change] of Object.entries(PLACES)) {
  it(`#14787 a reopened model that is ${what} is exported and measured there, like on a first opening`, async (t) => {
    t.after(subscribeModelRotationSync());
    await firstOpening(what.startsWith('moved') ? [] : OCCURRENCES);
    const before = await outputs();
    await change();
    const expected: Output = { ...await outputs(), ...await measured() };
    assert.notDeepEqual(expected.kmz, before.kmz, 'its shapes are elsewhere now');
    if (what === 'turned') for (const name of Object.keys(EXPORTS)) assert.notDeepEqual(expected[name], before[name], name);

    fresh();
    await reopen();
    assert.deepEqual(await outputs(), before);
    const key = cesiumModelGLBKey(worldViewInput());
    await change();
    assert.notEqual(cesiumModelGLBKey(worldViewInput()), key, 'the world view is built again');
    assert.deepEqual({ ...await outputs(), ...await measured() }, expected);
  });
}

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

it('#14770 an owner read evicts only the broken generation captured at reopen', async t => {
  await firstOpening();
  const entry = Object.values(disk.entries)[0];
  await reopen();
  const backing = getOpfsAnalysisBacking(model().ifcDataStore);
  assert.ok(backing?.readOwner);
  const before = disk.deleted.length;
  // A later writer may have replaced the manifest while this model was open.
  disk.entries[entry.key] = { ...entry, dirName: 'replacement' };
  let failure = 'NotAllowedError';
  t.mock.method(navigator.storage, 'getDirectory', async () => ({
    getDirectoryHandle: async () => ({
      getDirectoryHandle: async (name: string) => {
        assert.equal(name, entry.dirName);
        return { getFileHandle: async () => {
          if (failure) throw new DOMException('unavailable', failure);
          return { getFile: async () => new Blob([new ArrayBuffer(64)]) };
        } };
      },
    }),
  }));
  await assert.rejects(backing.readOwner(1), { name: 'NotAllowedError' });
  assert.equal(disk.deleted.length, before);
  failure = '';
  await assert.rejects(backing.readOwner(1), /Reopen the IFC/);
  assert.deepEqual(disk.deleted.slice(before), [entry.dirName]);
  assert.equal(disk.entries[entry.key].dirName, 'replacement');
  await reopen();
});

type OwnerDamage = 'hidden sibling' | 'alias' | 'empty tag' | 'overrun';

async function damagedOwnerFile(damage: OwnerDamage) {
  const ids = damage === 'overrun' ? [2, 5, 1] : [1, 1, 1];
  const positions = damage === 'hidden sibling' ? [0, 64, 1] : [0, 64, 128];
  const pieces = ids.map((id, i) => wall(id, positions[i], [1, 0, 0, 1]));
  const bytes = await cpu.encodeOpfsCpuGeometry(pieces, model().geometryResult.coordinateInfo);
  const header = new DataView(bytes);
  const magic = header.getUint32(0, true), version = header.getUint32(4, true);
  const frame = unpackFramedSection<{
    payloadBytes: number; headBytes: number; chunkChecksums: number[]; ownersChecksum: number; owners: [number, number];
  }>(bytes, magic, version);
  assert.ok(frame);
  const { table, payloadStart } = frame;
  assert.equal(table.chunkChecksums.length, damage === 'hidden sibling' ? 2 : 3);
  const payload = new Uint8Array(bytes, payloadStart);
  // V13 ends the header with 44 bytes per chunk (six floats and five u32s).
  const first = table.headBytes - table.chunkChecksums.length * 44;
  if (damage === 'hidden sibling') {
    // A and C share the first chunk. Relabel A alone so the reader skips
    // its slot, then decodes the same chunk for C. B must not become piece 0.
    const [offset, length] = table.owners;
    const owners = new Uint32Array(bytes, payloadStart + offset, length / 4);
    assert.deepEqual([...owners], [1, 0, 1, 2, 1, 1]);
    owners[0] = 2;
    table.ownersChecksum = checksumPayload(bytes, owners.byteOffset, length);
  } else if (damage === 'alias') {
    payload.copyWithin(first + 44, first, first + 44);
    table.chunkChecksums[1] = table.chunkChecksums[0];
  } else if (damage === 'overrun') {
    // Replace the final record with a real deflate stream. The compressed
    // bytes fit in its slot, but the output far exceeds the declared 1 KiB.
    const last = payloadStart + first + 2 * 44;
    const offset = header.getUint32(last + 24, true);
    const compressed = new Uint8Array(deflateRawSync(new Uint8Array(128 * 1024)));
    assert.ok(compressed.byteLength <= header.getUint32(last + 28, true));
    payload.set(compressed, offset);
    header.setUint32(last + 28, compressed.byteLength, true);
    header.setUint32(last + 32, 1024, true);
    header.setUint32(last + 40, 1, true);
    table.chunkChecksums[2] = checksumPayload(compressed.buffer, 0, compressed.byteLength);
  }
  const headChecksum = checksumPayload(bytes, payloadStart, table.headBytes);
  const packer = new PayloadPacker();
  packer.place(payload);
  const damaged = packFramedSection(magic, version, {
    ...table, headChecksum, ...(damage === 'empty tag' ? { entityIds: [[0, [0, 0]]] } : {}),
  }, packer);
  const checked = unpackFramedSection(damaged, magic, version);
  assert.ok(checked);
  if (damage === 'hidden sibling') await assert.rejects(cpu.decodeOpfsCpuGeometry(damaged, 3), /mesh order/);
  const reads: number[] = [];
  const file = {
    size: damaged.byteLength,
    slice(start: number, end: number) {
      const offset = start - checked.payloadStart;
      if (offset >= table.headBytes && offset < table.owners[0]) reads.push(offset);
      return { arrayBuffer: async () => damaged.slice(start, end) };
    },
  };
  return { file, reads };
}

for (const damage of ['hidden sibling', 'alias', 'empty tag', 'overrun', 'missing'] as const) {
  it(`#14770 owner ${damage} removes the matching generation and the next reopen misses`, async t => {
    await firstOpening();
    const [entry] = Object.values(disk.entries);
    await reopen();
    const backing = getOpfsAnalysisBacking(model().ifcDataStore);
    assert.ok(backing?.readOwner);
    const broken = damage === 'missing' ? null : await damagedOwnerFile(damage);
    t.mock.method(navigator.storage, 'getDirectory', async () => ({
      getDirectoryHandle: async () => ({
        getDirectoryHandle: async () => ({
          getFileHandle: async () => {
            if (!broken) throw new DOMException('missing', 'NotFoundError');
            return { getFile: async () => broken.file };
          },
        }),
      }),
    }));
    await assert.rejects(backing.readOwner(1), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Reopen the IFC/);
      if (broken) {
        assert.ok(error.cause instanceof cpu.CorruptOwnerGeometry);
        if (damage === 'overrun') assert.match(String(error.cause.cause), /Inflated owner chunk exceeds/);
        if (damage === 'overrun' || damage === 'hidden sibling') {
          assert.equal(broken.reads.length, 1);
        } else assert.deepEqual(broken.reads, []);
      }
      return true;
    });
    assert.equal(disk.entries[entry.key], undefined);
    assert.equal((await tryReopen()).outcome, 'miss');
  });
}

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
  await firstOpening();
  const first = await measured();
  assert.ok(first.boxes[0] && first.boxes[1], 'the ordinary walls have boxes');
  assert.deepEqual(first.volumes, [[1, 0.5], [2, 1], [5, 2.5]], 'and volumes');
  await reopen();
  assert.deepEqual(await measured(), first);
});

it('#14770 a comparison reports how far an element moved, not a new shape, when the file is opened again', async () => {
  await firstOpening();
  const first = comparison();
  assert.deepEqual([first.change, first.movedDistance], ['Moved', 0.5]);
  await reopen();
  assert.deepEqual(comparison(), first);
});

it('#14846, #14787 a comparison gives the distance an element moved also once the model is turned, in the report and in the open panel', async (t) => {
  t.after(subscribeModelRotationSync());
  await firstOpening();
  await reopen();
  addStoredModel('annex', []); // the panel shows a comparison only beside a second model
  useViewerStore.setState({ compareBaseModelId: MODEL, compareHeadModelId: MODEL, compareResult: compared, compareSelectedKey: entry.key });
  const panel = render(createElement(ComparePanel));
  const text = () => panel.textContent ?? '';
  for (const angle of [undefined, Math.PI / 2, 0]) {
    if (angle !== undefined) await act(async () => { await turn(angle); });
    const { change, movedDistance } = comparison();
    assert.deepEqual([change, movedDistance?.toFixed(6)], ['Moved', '0.500000'], `heading ${angle}`);
    assert.doesNotMatch(reportToCsv(buildCompareReport(compared, state().models)), /Reshaped/);
    assert.match(text(), /0\.5/, `heading ${angle}`);
    assert.doesNotMatch(text(), /cannot be compared|Reshaped/i);
  }
});

it('#14770 the gap between two pieces of one wall stays empty after reopening', async () => {
  const read = async () => {
    await buildPlacedSpatialIndex(state(), MODEL);
    const index = model().ifcDataStore.spatialIndex;
    assert.ok(index);
    const hits = (x: number) => index.queryAABB({ min: [x, 0, 0], max: [x + 0.1, 1, 1] }).filter(id => id === 1);
    return [hits(0.2), hits(4), hits(8.2), index.raycast([4, 0.5, -1], [0, 0, 1]).includes(1)];
  };
  await firstOpening([], [wall(1, 8, [1, 0, 0, 1])]);
  const cold = await read();
  assert.deepEqual(cold, [[1], [], [1], false]);
  await reopen();
  assert.deepEqual(await read(), cold);
});
