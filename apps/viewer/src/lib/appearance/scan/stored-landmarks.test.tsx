/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createBimContext } from '@ifc-lite/sdk';
import { LocalBackend } from '@/sdk/local-backend';
import { setGlobalRendererRef, clearGlobalRefs } from '@/hooks/useBCF';
import { createMainViewerToolHost } from '@/lib/agent-tools/main-viewer-host';
import { dispatchMainViewerTool } from '@/lib/agent-tools/main-viewer-dispatch';
import { nativeScanStates, type NativeScanState } from '@/lib/agent-tools/operations/appearance-native-scan-context';
import { AppearancePreviewSession } from '../preview';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { Raycaster, Renderer, type PickResult } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { deferred } from '@/test/race';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { seedSharedMeshedIds } from '@/lib/object-count';
import { hydrateStoredModelMeshes } from '@/lib/geometry-backing/hydrate-stored-model';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { checksumPayload, packFramedSection, PayloadPacker, unpackFramedSection } from '@/services/opfs-cache/opfs-format';
import * as cpu from '@/services/opfs-cache/opfs-cpu-geometry';
import { modelAppearanceAssets } from '../model-assets';
import { prepareScanSession } from './session';
import { appendNativeScanPair } from '../appearance-native-scan';
import type { ScanLandmark } from './types';
import { targetLandmark } from './landmarks';

afterEach(() => mock.restoreAll());

const wall: MeshData = {
  expressId: 10, geometryItemId: 20, color: [1, 1, 1, 1],
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  indices: new Uint32Array([0, 1, 2]), normals: new Float32Array(9),
};
const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } };
const coordinateInfo = { originShift: bounds.min, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };

async function fixture(pickSize?: number) {
  const bytes = new TextEncoder().encode(`ISO-10303-21;HEADER;FILE_DESCRIPTION(('alignment'),'2;1');FILE_NAME('target.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;DATA;
#10=IFCWALL('0Wall00000000000000001',$,'Wall',$,$,$,$,$,.NOTDEFINED.);
#11=IFCWALL('0Wall00000000000000002',$,'Wall',$,$,$,$,$,.NOTDEFINED.);
ENDSEC;END-ISO-10303-21;`);
  const store = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const sourceMesh = { ...wall, expressId: 1, uvs: new Float32Array(6),
    textureRef: { textureId: 1, url: 'scan.png', repeatS: false, repeatT: false } };
  const source = { ...fixtureModel('source', { idOffset: 1_000_000 }), maxExpressId: 1, ifcDataStore: null,
    sourceFile: new File(['source'], 'source.glb'),
    geometryResult: { meshes: [sourceMesh], totalTriangles: 1, totalVertices: 3, coordinateInfo } };
  const target = { ...fixtureModel('target'), maxExpressId: 11, ifcDataStore: store, schemaVersion: 'IFC4' as const };
  mock.method(modelAppearanceAssets, 'resolveImageAsset', () => 'retained-image');
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = pickSize ? 200 : 100;
  mock.method(canvas, 'getBoundingClientRect', () => ({ width: pickSize ?? 100, height: pickSize ?? 100 }));
  const renderer = new Renderer(canvas);
  const point = { x: 0.25, y: 0.25, z: 0 };
  let id = 10, revision = 0;
  mock.method(renderer, 'getPickGeometryRevision', () => revision);
  mock.method(renderer, 'readbackRaycastViewKey', () => 'view');
  mock.method(renderer, 'hasActiveClipping', () => false);
  // An eight-metre view makes even the 8192 cap observable at 0.1 mm.
  const witness = pickSize ? 0.25 + 4 / Math.min(8192, pickSize) : 0.25;
  mock.method(renderer, 'pick', async () => ({ expressId: id, worldXYZ: { x: witness, y: witness, z: 0 } }));
  mock.method(renderer, 'raycastScene', () => ({ intersection: { expressId: id, point } }));
  mock.method(renderer.getCamera(), 'unprojectToRay', (x: number, y: number, width: number, height: number) => ({
    origin: pickSize ? { x: 0.25 + 8 * (x / width - 0.5), y: 0.25 + 8 * (y / height - 0.5), z: 1 } : { ...point, z: 1 },
    direction: { x: 0, y: 0, z: -1 },
  }));
  const setup = (meshes: MeshData[], readOwner?: (localId: number) => Promise<MeshData[]>) => {
    const geometryResult = { ...source.geometryResult, meshes };
    if (readOwner) {
      seedSharedMeshedIds(geometryResult, new Set([10, 11]));
      setOpfsAnalysisBacking(store, { flatEvidence: [{ expressId: 10 }, { expressId: 11 }], readOwner,
        readMeshes: async () => { throw new Error('unexpected whole-model read'); } });
    }
    useViewerStore.setState({ ...fixtureModels(source, { ...target, geometryResult }),
      mutationViews: new Map([['target', new MutablePropertyView(store.properties, 'target')]]), mutationVersion: 0 });
  };
  const prepare = (...args: Parameters<typeof setup>) => {
    setup(...args);
    return prepareScanSession('source', 0, 'target', new AbortController().signal);
  };
  return { setup, prepare, renderer, store, move: () => revision++, select: (next: number) => { id = next; } };
}

// The renderer retains only B for CPU scene queries. Both models contribute
// to the pick texture. Resolve both answers from the same positioned walls.
async function mixedWalls(front: 'stored' | 'resident') {
  const { renderer, setup } = await fixture(1000);
  const stored: MeshData = { ...wall, origin: [0, 0, front === 'stored' ? 0 : -1] };
  setup([], async () => [stored]);
  const bytes = new TextEncoder().encode(`ISO-10303-21;HEADER;FILE_DESCRIPTION(('alignment'),'2;1');FILE_NAME('resident.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;DATA;
#10=IFCWALL('0Wall00000000000000003',$,'Other wall',$,$,$,$,$,.NOTDEFINED.);
ENDSEC;END-ISO-10303-21;`);
  const store = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const models = new Map(useViewerStore.getState().models);
  const other = fixtureModel('resident', { idOffset: 2_000_000 });
  models.set(other.id, other);
  const resident: MeshData = { ...wall, expressId: toGlobalIdFromModels(models, other.id, 10),
    origin: [0, 0, front === 'resident' ? 0 : -1] };
  models.set(other.id, { ...other, maxExpressId: 10, ifcDataStore: store, schemaVersion: 'IFC4',
    geometryResult: { meshes: [resident], totalTriangles: 1, totalVertices: 3, coordinateInfo } });
  const mutationViews = new Map(useViewerStore.getState().mutationViews);
  mutationViews.set(other.id, new MutablePropertyView(store.properties, other.id));
  useViewerStore.setState({ models, mutationViews });
  const session = (target: string) => prepareScanSession('source', 0, target, new AbortController().signal);
  const at = (px: number, walls: MeshData[]) => {
    const hit = new Raycaster().raycast(renderer.getCamera().unprojectToRay(px, px, 1000, 1000), walls);
    assert.ok(hit);
    return hit;
  };
  const cpu = at(500, [resident]);
  mock.method(renderer, 'raycastScene', () => ({ intersection: cpu }));
  mock.method(renderer, 'pick', async () => {
    const visible = useViewerStore.getState().models.get('target')?.visible;
    const sample = at(500.5, visible ? [stored, resident] : [resident]);
    return { expressId: sample.expressId, worldXYZ: sample.point };
  });
  return { renderer, session, cpu };
}

for (const front of ['stored', 'resident'] as const) {
  test(`#14770 mixed federation only accepts the front wall (${front}) for scan alignment`, async () => {
    const { renderer, session } = await mixedWalls(front);
    const storedFirst = front === 'stored';
    const behind = await session(storedFirst ? 'resident' : 'target');
    await assert.rejects(targetLandmark(behind, renderer, 500, 500), /chosen IFC model/);
    const visible = await session(storedFirst ? 'target' : 'resident');
    const hit = await targetLandmark(visible, renderer, 500, 500);
    assert.ok(hit);
    assert.ok(hit.feature.startsWith(storedFirst ? '0Wall00000000000000001:' : '0Wall00000000000000003:'));
    assert.match(hit.feature, /:bary:0.5,0.25,0.25$/);
    hit.retain();
  });
}

test('#14770 a partial CPU pick cannot certify a resident wall behind a stored model', async () => {
  const { renderer, session, cpu } = await mixedWalls('stored');
  mock.method(renderer, 'pick', async () => ({ expressId: cpu.expressId, worldXYZ: cpu.point, cpuRay: 'partial' as const }));
  await assert.rejects(targetLandmark(await session('resident'), renderer, 500, 500), /cannot confirm which surface/);
});

test('#14770 revealing a stored wall before retaining a resident pick invalidates the witness', async () => {
  const { renderer, session } = await mixedWalls('stored');
  useViewerStore.getState().updateModel('target', { visible: false });
  const target = await session('resident');
  const hit = await targetLandmark(target, renderer, 500, 500);
  assert.ok(hit);
  useViewerStore.getState().updateModel('target', { visible: true });
  assert.throws(() => hit.retain(), /surface changed/);
});

test('#14770 the texel on a flange cannot witness a hidden rear face of the same item', async () => {
  const { prepare, renderer } = await fixture(1000);
  // Pointer x=.250, texel x=.254. The flange starts at .252 and the
  // neighbouring owner's wall ends there, halfway to the rear face.
  const folded: MeshData = { ...wall, positions: new Float32Array([
    0.252, 0, 0, 1, 0, 0, 0.252, 1, 0,
    0, 0, -1, 1, 0, -1, 0, 1, -1,
  ]), indices: new Uint32Array([0, 1, 2, 3, 4, 5]), normals: new Float32Array(18) };
  const middle: MeshData = { ...wall, expressId: 11, geometryItemId: 21,
    positions: new Float32Array([0, 0, -0.5, 0.252, 0, -0.5, 0.252, 1, -0.5]) };
  const session = await prepare([], async id => [id === 10 ? folded : middle]);
  const cast = (px: number, meshes: MeshData[]) =>
    new Raycaster().raycast(renderer.getCamera().unprojectToRay(px, px, 1000, 1000), meshes);
  const texel = cast(500.5, [folded, middle]);
  assert.equal(texel?.expressId, 10);
  assert.equal(texel?.point.z, 0);
  assert.equal(cast(500, [folded, middle])?.expressId, 11);
  assert.equal(cast(500, [folded])?.point.z, -1);
  await assert.rejects(targetLandmark(session, renderer, 500, 500), /surface changed/);
});

test('#14770 a sloped plane across a triangle seam keeps the CSS triangle and point', async () => {
  const { prepare, renderer } = await fixture(1000);
  // z = x on both triangles. Opposite winding, with the diagonal at x + y = 129/256.
  const edge = 129 / 256;
  const slope: MeshData = { ...wall, positions: new Float32Array([
    0, 0, 0, edge, 0, edge, 0, edge, 0, edge, edge, edge,
  ]), indices: new Uint32Array([0, 1, 2, 1, 2, 3]), normals: new Float32Array(12) };
  const session = await prepare([], async () => [slope]);
  const sample = new Raycaster().raycast(renderer.getCamera().unprojectToRay(500.5, 500.5, 1000, 1000), [slope]);
  assert.ok(sample);
  assert.equal(sample.triangleIndex, 1);
  mock.method(renderer, 'pick', async () => ({ expressId: 10, worldXYZ: sample.point }));
  const hit = await targetLandmark(session, renderer, 500, 500);
  assert.ok(hit);
  assert.match(hit.feature, /:triangle:0:/);
  assert.ok(Math.abs(hit.point[1] + 0.25) < 1e-9);
});

for (const size of [100, 16384]) {
  test(`#14770 verifies the GPU texel at ${size} CSS pixels and keeps pointer barycentrics`, async () => {
    const { prepare, renderer } = await fixture(size);
    const session = await prepare([], async () => [wall]);
    const hit = await targetLandmark(session, renderer, size / 2, size / 2);
    assert.ok(hit);
    assert.match(hit.feature, /:bary:0.5,0.25,0.25$/);
  });
}

// At 1000 px over eight metres the texel centre is 4 mm away from the pointer on each axis.
const cpuPicks: { name: string; hit: Omit<PickResult, 'expressId'>; refused?: RegExp }[] = [
  { name: 'accepts an unchanged surface', hit: { worldXYZ: { x: 0.25, y: 0.25, z: 0 }, cpuRay: 'complete' } },
  { name: 'reports a surface that moved in depth', hit: { worldXYZ: { x: 0.25, y: 0.25, z: 0.001 }, cpuRay: 'complete' }, refused: /surface changed/ },
  { name: 'does not accept the texel centre', hit: { worldXYZ: { x: 0.254, y: 0.254, z: 0 }, cpuRay: 'complete' }, refused: /surface changed/ },
  { name: 'refuses when a nearer surface may be missing', hit: { worldXYZ: { x: 0.25, y: 0.25, z: 0 }, cpuRay: 'partial' }, refused: /cannot confirm which surface/ },
  { name: 'accepts a matching geometry item', hit: { worldXYZ: { x: 0.25, y: 0.25, z: 0 }, cpuRay: 'complete', geometryItemId: 20 } },
  { name: 'rejects a mismatched geometry item', hit: { worldXYZ: { x: 0.25, y: 0.25, z: 0 }, cpuRay: 'complete', geometryItemId: 99 }, refused: /surface changed/ },
];
for (const { name, hit, refused } of cpuPicks) {
  test(`#14770 CPU fallback pick at 1000 CSS pixels ${name}`, async () => {
    const { prepare, renderer } = await fixture(1000);
    mock.method(renderer, 'pick', async () => ({ expressId: 10, ...hit }));
    let reads = 0;
    const session = await prepare([], async () => { reads++; return [wall]; });
    const picked = targetLandmark(session, renderer, 500, 500);
    if (refused) await assert.rejects(picked, refused);
    else {
      const accepted = await picked;
      assert.ok(accepted);
      assert.match(accepted.feature, /:bary:0.5,0.25,0.25$/);
    }
    assert.equal(reads, hit.cpuRay === 'partial' ? 0 : 1);
  });
}

test('#14770 scan limits and tagged surfaces do not mark a valid generation corrupt', async () => {
  const bytes = await cpu.encodeOpfsCpuGeometry([{ ...wall, entityIds: new Uint32Array([10, 10, 10]) }], coordinateInfo);
  const file = { size: bytes.byteLength, slice: (a: number, b: number) => ({ arrayBuffer: async () => bytes.slice(a, b) }) };
  await assert.rejects(cpu.decodeOpfsOwner(file, 1, 10), /per-vertex ownership/);
  const [mesh] = await cpu.decodeOpfsCpuGeometry(bytes, 1);
  assert.deepEqual(mesh.entityIds, new Uint32Array([10, 10, 10]));
  // Simulate a large directory without allocating the advertised table.
  new DataView(bytes).setUint32(8, 9 * 1024 * 1024, true);
  await assert.rejects(cpu.decodeOpfsOwner({ ...file, size: 10 * 1024 * 1024 }, 1, 10), /read limit/);
});

test('#14770 owner reads reject duplicate and out-of-range ordinals even on another owner', async () => {
  const encoded = await cpu.encodeOpfsCpuGeometry([wall, { ...wall, expressId: 11 }], coordinateInfo);
  const header = new DataView(encoded);
  const magic = header.getUint32(0, true), version = header.getUint32(4, true);
  const frame = unpackFramedSection<{ payloadBytes: number; owners: [number, number] }>(encoded, magic, version);
  assert.ok(frame);
  const [offset, length] = frame.table.owners;
  const directory = new Uint32Array(encoded, frame.payloadStart + offset, length / 4);
  for (const ordinal of [0, 2]) {
    directory[3] = ordinal;
    const packer = new PayloadPacker();
    packer.place(new Uint8Array(encoded, frame.payloadStart));
    const ownersChecksum = checksumPayload(encoded, directory.byteOffset, length);
    const bytes = packFramedSection(magic, version, { ...frame.table, ownersChecksum }, packer);
    const file = { size: bytes.byteLength, slice: (a: number, b: number) => ({ arrayBuffer: async () => bytes.slice(a, b) }) };
    await assert.rejects(cpu.decodeOpfsOwner(file, 2, 10), /Cannot verify/);
    await assert.rejects(cpu.decodeOpfsCpuGeometry(bytes, 2), /mesh order/);
  }
});

function coordinates(hit: Awaited<ReturnType<typeof targetLandmark>>) {
  assert.ok(hit);
  return { point: hit.point, feature: hit.feature };
}

test('#14770 spatial chunk order cannot rename a picked IFC piece, item, triangle or barycentrics', async () => {
  const { prepare, renderer, store } = await fixture();
  // The third piece shares a cell with the first, so storage emits A,C,B.
  const pieces: MeshData[] = [
    { ...wall, origin: [64, 0, 0], geometryItemId: 19 }, wall,
    { ...wall, origin: [65, 0, 0], geometryItemId: 21 },
  ];
  // The tagged neighbour moves from input slot 2 to emitted slot 3.
  const other: MeshData = { ...wall, expressId: 11, origin: [128, 0, 0], entityIds: new Uint32Array([11, 11, 11]) };
  const input = [pieces[0], pieces[1], other, pieces[2]];
  const first = coordinates(await targetLandmark(await prepare(input), renderer, 50, 50));
  assert.match(first.feature, /:piece:1:item:20:triangle:0:bary:0.5,0.25,0.25$/);
  const bytes = await cpu.encodeOpfsCpuGeometry(input, coordinateInfo);
  const ranges: number[] = [];
  const file = { size: bytes.byteLength, slice(start: number, end: number) {
    ranges.push(end - start);
    return { arrayBuffer: async () => bytes.slice(start, end) };
  } };
  const reads: number[] = [];
  const session = await prepare([], async id => {
    reads.push(id);
    return cpu.decodeOpfsOwner(file, 4, id);
  });
  const stored = await targetLandmark(session, renderer, 50, 50);
  assert.ok(stored);
  assert.deepEqual(coordinates(stored), first);
  appendNativeScanPair([], pending(0), stored);
  assert.deepEqual(reads, [10]);
  assert.ok(ranges.reduce((total, size) => total + size, 0) < file.size, 'unrelated chunk stays on disk');
  assert.deepEqual(useViewerStore.getState().models.get('target')!.geometryResult!.meshes, []);
  // Remeshing #11 first hydrates the entire model. A new scan on the
  // untouched wall must still name B, even after the backing is cleared.
  setOpfsAnalysisBacking(store, {
    flatEvidence: [{ expressId: 10 }, { expressId: 11 }],
    readMeshes: () => cpu.decodeOpfsCpuGeometry(bytes, input.length),
  });
  assert.throws(session.validate, /changed/);
  assert.equal(await hydrateStoredModelMeshes('target'), true);
  assert.equal(getOpfsAnalysisBacking(store), undefined);
  const hydrated = useViewerStore.getState().models.get('target')!.geometryResult!.meshes;
  assert.deepEqual(hydrated.map(m => m.expressId), input.map(m => m.expressId));
  assert.deepEqual(hydrated.map(m => m.entityIds), input.map(m => m.entityIds));
  const next = await prepareScanSession('source', 0, 'target', new AbortController().signal);
  assert.deepEqual(coordinates(await targetLandmark(next, renderer, 50, 50)), first);
});

test('#14770 a stale read cannot add a scan landmark', async () => {
  const { prepare, renderer, move } = await fixture();
  const session = await prepare([], async () => { move(); return [wall]; });
  await assert.rejects(targetLandmark(session, renderer, 50, 50), /changed/);
});

function pending(index: number) {
  const point: ScanLandmark = { kind: 'point', index, observation: `point:${index}`, point: [index, 0, 0] };
  return { point, partition: 'fit' as const };
}

test('#14770 cancelling a pending stored pick leaves the whole retention budget available', async () => {
  const { prepare, renderer, select } = await fixture();
  const started = deferred();
  const release = deferred();
  const session = await prepare([], async expressId => {
    if (expressId === 10) {
      started.resolve();
      await release.promise;
    }
    const positions = new Float32Array(100_001 * 3);
    positions.set(wall.positions);
    return [{ ...wall, expressId, positions }];
  });
  const controller = new AbortController();
  const pick = targetLandmark(session, renderer, 50, 50).then(target => {
    if (!controller.signal.aborted && target) return appendNativeScanPair([], pending(0), target);
    return null;
  });
  await started.promise;
  controller.abort();
  release.resolve();
  assert.equal(await pick, null);
  select(11);
  const accepted = await targetLandmark(session, renderer, 50, 50);
  assert.ok(accepted);
  const pairs = appendNativeScanPair([], pending(1), accepted);
  assert.equal(pairs.length, 1);
  select(10);
  const over = await targetLandmark(session, renderer, 50, 50);
  assert.ok(over);
  assert.throws(() => appendNativeScanPair(pairs, pending(2), over), /totalling at most/);
});

for (const fails of [false, true]) {
  const scenario = fails ? 'failed preview cancellation leaves room for another owner' : 'restoring the preview keeps the verified pick';
  test(`#14770 tool: ${scenario}`, async t => {
    const { prepare, renderer, select, move } = await fixture();
    const session = await prepare([], async expressId => {
      const positions = new Float32Array(100_001 * 3);
      positions.set(wall.positions);
      return [{ ...wall, expressId, positions }];
    });
    setGlobalRendererRef({ current: renderer });
    t.after(() => clearGlobalRefs());
    const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
    const cancel = mock.fn(() => {
      // Restoring the original draw geometry advances the renderer's pick revision.
      move();
      if (fails) throw new Error('renderer cancellation failed');
    });
    mock.method(renderer, 'getAppearancePreview', () => ({ begin: () => ({}), update() {}, cancel }));
    mock.method(renderer, 'requestRender', () => {});
    const preview = new AppearancePreviewSession(renderer);
    const groups = [{ globalId: 10, modelIndex: 0, parts: [wall] }];
    preview.stage(groups);
    assert.ok(preview.isStaged);
    const state: NativeScanState = {
      session, pairs: [], pending: pending(0), version: 0,
      transfer: {
        renderer, owner: { kind: 'draft', id: 'staged-preview' }, stage: { groups, preview },
        get output(): never { throw new Error('Discarding a preview must not read its output'); },
      },
    };
    nativeScanStates({ host }).set('scan', state);
    const pick = () => dispatchMainViewerTool(host, 'viewer_operation_execute', {
      model_id: 'target', operation_id: 'appearance.scan.targetLandmark',
      input: { token: 'scan', version: 0, viewport_x: 50, viewport_y: 50 },
    }, { canEdit: () => true, signal: new AbortController().signal });
    let accepted = await pick();
    assert.equal(cancel.mock.callCount(), 1, accepted.text);
    assert.equal(preview.isStaged, false);
    if (fails) {
      assert.equal(accepted.isError, true, accepted.text);
      assert.equal(state.pairs.length, 0);
      assert.equal(state.version, 0);
      select(11);
      accepted = await pick();
    }
    assert.equal(accepted.isError, false, accepted.text);
    assert.equal(state.pairs.length, 1);
    assert.equal(state.version, 1);
  });
}

test('#14770 duplicate, full and stale pairs never retain a staged mesh', async () => {
  const { prepare, renderer, move } = await fixture();
  const session = await prepare([], async () => [wall]);
  const retain = mock.method(session, 'retainTargetMesh');
  const target = await targetLandmark(session, renderer, 50, 50);
  assert.ok(target);
  const existing = appendNativeScanPair([], pending(0), { point: [0, 0, 0], feature: 'other' });
  assert.throws(() => appendNativeScanPair(existing, pending(0), target), /duplicateLandmark/);
  const full = Array.from({ length: 256 }, () => existing[0]);
  assert.throws(() => appendNativeScanPair(full, pending(1), target), /pairLimit/);
  move();
  assert.throws(() => appendNativeScanPair([], pending(1), target), /changed/);
  assert.equal(retain.mock.callCount(), 0);
});

for (const limit of ['vertices', 'triangles']) {
  test(`#14770 stored ${limit} count once per piece and accumulate across owners`, async () => {
    const { prepare, renderer, select } = await fixture();
    const session = await prepare([], async expressId => {
      const positions = new Float32Array((limit === 'vertices' ? 100_001 : 3) * 3);
      positions.set(wall.positions);
      const indices = new Uint32Array((limit === 'triangles' ? 100_001 : 1) * 3);
      indices.set(wall.indices);
      return [{ ...wall, expressId, positions, indices }];
    });
    const first = await targetLandmark(session, renderer, 50, 50);
    assert.ok(first);
    const pairs = appendNativeScanPair([], pending(0), first);
    const repeat = await targetLandmark(session, renderer, 50, 50);
    assert.ok(repeat);
    assert.deepEqual(coordinates(repeat), coordinates(first));
    repeat.retain();
    select(11);
    const second = await targetLandmark(session, renderer, 50, 50);
    assert.ok(second);
    assert.throws(() => appendNativeScanPair(pairs, pending(1), second), /totalling at most/);
  });
}

test('#14770 tool: budget-rejected pair keeps staged preview intact while already-retained piece still deduplicates and cleans up', async t => {
  const { prepare, renderer, select, move } = await fixture();
  const session = await prepare([], async expressId => {
    const positions = new Float32Array(100_001 * 3);
    positions.set(wall.positions);
    return [{ ...wall, expressId, positions }];
  });
  setGlobalRendererRef({ current: renderer });
  t.after(() => clearGlobalRefs());
  const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
  const order: string[] = [];
  const realRetain = session.retainTargetMesh.bind(session);
  const retain = mock.method(session, 'retainTargetMesh', (mesh: MeshData, storedOrdinal?: number) => {
    order.push('retain');
    return realRetain(mesh, storedOrdinal);
  });
  const cancel = mock.fn(() => {
    order.push('cancel');
    // Restoring the original draw geometry advances the renderer's pick revision.
    move();
  });
  mock.method(renderer, 'getAppearancePreview', () => ({ begin: () => ({}), update() {}, cancel }));
  mock.method(renderer, 'requestRender', () => {});

  // First accept owner #10 (100,001 vertices) with no preview staged yet.
  const state: NativeScanState = { session, pairs: [], pending: pending(0), version: 0 };
  nativeScanStates({ host }).set('scan', state);
  const pick = (version: number) => dispatchMainViewerTool(host, 'viewer_operation_execute', {
    model_id: 'target', operation_id: 'appearance.scan.targetLandmark',
    input: { token: 'scan', version, viewport_x: 50, viewport_y: 50 },
  }, { canEdit: () => true, signal: new AbortController().signal });
  const first = await pick(0);
  assert.equal(first.isError, false, first.text);
  assert.equal(state.pairs.length, 1);
  assert.equal(state.version, 1);
  assert.deepEqual(order, ['retain']);

  // Stage a transfer preview, then reject distinct owner #11 (would total 200,002 > 200,000 vertices).
  const preview = new AppearancePreviewSession(renderer);
  const groups = [{ globalId: 10, modelIndex: 0, parts: [wall] }];
  preview.stage(groups);
  assert.ok(preview.isStaged);
  const transfer: NonNullable<NativeScanState['transfer']> = {
    renderer, owner: { kind: 'draft', id: 'staged-preview' }, stage: { groups, preview },
    get output(): never { throw new Error('Discarding a preview must not read its output'); },
  };
  state.transfer = transfer;
  state.pending = pending(1);
  select(11);
  const overBudget = await pick(1);
  assert.equal(overBudget.isError, true, overBudget.text);
  assert.match(overBudget.text, /totalling at most/);
  assert.equal(cancel.mock.callCount(), 0, 'budget-rejected pair must leave staged preview intact');
  assert.equal(preview.isStaged, true);
  assert.equal(state.transfer, transfer);
  assert.equal(state.pairs.length, 1);
  assert.equal(state.version, 1);
  assert.equal(retain.mock.callCount(), 1, 'budget-rejected pair must not charge retainTargetMesh');
  assert.deepEqual(order, ['retain']);

  // Re-picking the already-retained owner #10 at a distinct point on the same piece passes deduplication,
  // runs preview cleanup before charging, and accepts the pair without double-counting its 100,001 vertices.
  const secondPoint = { x: 0.1, y: 0.1, z: 0 };
  mock.method(renderer, 'pick', async () => ({ expressId: 10, worldXYZ: secondPoint }));
  mock.method(renderer.getCamera(), 'unprojectToRay', () => ({ origin: { ...secondPoint, z: 1 }, direction: { x: 0, y: 0, z: -1 } }));
  state.pending = pending(2);
  const deduplicated = await pick(1);
  assert.equal(deduplicated.isError, false, deduplicated.text);
  assert.equal(cancel.mock.callCount(), 1);
  assert.equal(preview.isStaged, false);
  assert.equal(state.transfer, undefined);
  assert.equal(state.pairs.length, 2);
  assert.equal(state.version, 2);
  assert.deepEqual(order, ['retain', 'cancel', 'retain']);
});
