/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { adoptCompactMeshes, loadCompactGeometry } from '@ifc-lite/geometry/compact';
import type { Renderer } from '@ifc-lite/renderer';
import { getViewerStoreApi, settledStoreOf, useViewerStore, type FederatedModel } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { holdSettledState } from '@/store/settled-store';
import { device as fixtureDevice, pipeline as fixturePipeline, wall } from '@/test/reopened-model-fixture';
import { cleanup, render } from '@/test/render';
import { subscribeShapeMoves } from '@/lib/geometry-backing/shape-moves';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { reconcileModelRotations } from '@/components/viewer/useModelRotationSync';
import { getToasts } from '@/components/ui/toast-store';
import { resolve } from '@/i18n/registry';
import { forgetNotices } from '@/lib/remesh/remesh-notices';
import { WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { CHAIR, SHELF, WALL, withHostedElements } from '@/test/hosted-on-wall-fixture';
import { usePlacementMutationDrain } from '@/components/viewer/usePlacementMutationDrain';
import { Scene } from '../../../../../packages/renderer/src/scene.js';
import { modelRotationBaker } from './rotation-bake.js';
import { emptyPlacementState } from './state.js';
import { clearPendingPlacementQueues } from '@/lib/collab/placement-sweep';
import { holdElementMoves, moveElementMesh, movesInFile, releaseElementMoves } from './move-element.js';
import { settleQueuedMoves, turnQueuedMoves } from './settle-moves.js';

const state = () => useViewerStore.getState();
const inWorld = (meshes: readonly MeshData[]) => meshes.flatMap(({ positions: at, origin = [0, 0, 0] }) => [...at].map((v, i) => v + origin[i % 3]));
/** The wall in the model, and in the scene, which is filled again from it with the next upload. */
const inModel = () => inWorld(state().models.get('ifc')!.geometryResult!.meshes);
const inScene = () => inWorld(scene.getMeshDataPieces(1)!);
let scene: Scene, renderer: Renderer;

/** The viewport's drain, with the queue as the last render saw it. */
function Drain({ pending }: { pending: Map<number, [number, number, number]> }): null {
  usePlacementMutationDrain({ rendererRef: { current: renderer }, isInitialized: true, gpuRecoveryEpoch: 0,
    kind: 'translations', pending, clearPending: state().clearPendingMeshTranslations });
  return null;
}
/** The same for turns. */
function TurnDrain({ pending }: { pending: NonNullable<ReturnType<typeof state>['pendingMeshRotations']> }): null {
  usePlacementMutationDrain({ rendererRef: { current: renderer }, isInitialized: true, gpuRecoveryEpoch: 0,
    kind: 'rotations', pending, clearPending: state().clearPendingMeshRotations });
  return null;
}

describe('a queued move of an element whose model is about to be rebuilt (#14907)', () => {
  beforeEach(() => {
    modelRotationBaker.clear();
    const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 3, y: 0, z: 1 } };
    const geometryResult = { meshes: [{ expressId: 1, positions: Float32Array.of(0, 0, 0, 3, 0, 0, 3, 0, 1),
      normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0), indices: Uint32Array.of(0, 1, 2), color: [1, 1, 1, 1], origin: [0, 0, 0] } as MeshData],
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false } } as unknown as GeometryResult;
    useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('ifc'), geometryResult } as FederatedModel), modelPlacement: emptyPlacementState() });
    state().clearPendingMeshTranslations();
    scene = new Scene();
    scene.addMeshData(geometryResult.meshes[0]);
    renderer = { getScene: () => scene, getGPUDevice: () => ({}), getPipeline: () => ({}), clearCaches() {}, requestRender() {},
      setModelRotation() {}, setModelInstanceFrame() {} } as unknown as Renderer;
    setGlobalRendererRef({ current: renderer });
  });
  afterEach(() => {
    cleanup();
    setGlobalRendererRef(null);
    modelRotationBaker.clear();
    state().clearPendingMeshTranslations();
    state().clearPendingMeshRotations();
  });
  const halfTurn = () => { state().setModelRotation(['ifc'], { angle: Math.PI, pivot: [0, 0, 0] }); reconcileModelRotations(state()); };

  for (const split of [false, true]) it(`warns when draining a wall move leaves a carried colour-merged shelf ${split ? 'partly' : 'entirely'} still (#14992)`, async () => {
    forgetNotices(WALL_MODEL);
    await seedRectangleWall(WALL_UNITS[0].unit, 1, withHostedElements(1));
    const model = state().models.get(WALL_MODEL)!, geometry = model.geometryResult!;
    const [wall] = geometry.meshes;
    const shelf = { ...wall, expressId: CHAIR, positions: wall.positions.slice(),
      entityIds: Uint32Array.of(SHELF, SHELF, CHAIR, CHAIR) };
    geometry.meshes.push(shelf);
    scene = new Scene();
    scene.addMeshData(wall);
    scene.addMeshData(shelf);
    const dedicated = split ? { ...wall, expressId: SHELF, positions: wall.positions.slice() } : null;
    if (dedicated) {
      geometry.meshes.push(dedicated);
      scene.addMeshData(dedicated);
    }
    const fromWall = wall.positions[0], fromShelf = shelf.positions[0];
    const lastNotice = Math.max(-1, ...getToasts().map(({ seq }) => seq));
    assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok);
    render(<Drain pending={state().pendingMeshTranslations!} />);
    assert.equal(wall.positions[0], fromWall + 1);
    assert.equal(shelf.positions[0], fromShelf, 'the shared mesh has vertices belonging to the chair');
    if (dedicated) assert.equal(dedicated.positions[0], fromWall + 1, 'the separate shelf mesh still moves');
    assert.equal(state().pendingMeshTranslations, null, 'the viewport consumed the queued translation');
    assert.ok(getToasts().some(({ seq, message }) => seq > lastNotice && message === resolve('remesh.refused.colourMerged')), 'the user is told the shelf stayed behind');
  });

  it('detects a merged shape streamed into the existing mesh list between drag steps (#14992)', async () => {
    await seedRectangleWall(WALL_UNITS[0].unit, 1, withHostedElements(1));
    const model = state().models.get(WALL_MODEL)!, meshes = model.geometryResult!.meshes;
    const [wall] = meshes;
    scene = new Scene();
    scene.addMeshData(wall);
    const step = () => {
      const lastNotice = Math.max(-1, ...getToasts().map(({ seq }) => seq));
      assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok);
      render(<Drain pending={state().pendingMeshTranslations!} />);
      assert.equal(state().pendingMeshTranslations, null);
      return getToasts().some(({ seq, message }) => seq > lastNotice && message === resolve('remesh.refused.colourMerged'));
    };
    forgetNotices(WALL_MODEL);
    assert.equal(step(), false, 'no shared mesh is present yet');
    const shared = { ...wall, expressId: CHAIR, positions: wall.positions.slice(),
      entityIds: Uint32Array.of(SHELF, SHELF, CHAIR, CHAIR) };
    meshes.push(shared);
    scene.addMeshData(shared);
    assert.equal(step(), true, 'appending to the same array invalidates the membership');
    forgetNotices(WALL_MODEL);
    assert.equal(step(), true, 'a later step can report the skipped shape using the cached membership');
  });

  it('leaves the scene ready for the recovery of a lost device, which refuses one with work waiting', () => {
    moveElementMesh(state(), 'ifc', 1, [10, 0, 0]);
    const version = state().geometryContentVersion;
    halfTurn();
    assert.ok(Math.abs(inModel()[0] + 10) < 1e-5, `${inModel()}`);
    assert.equal(state().pendingMeshTranslations, null);
    assert.ok(state().geometryContentVersion > version, 'what is drawn is uploaded again');
    assert.equal(scene.prepareDeviceRecovery().ok, true);
  });

  for (const [how, apply] of [
    ['before a rebuild', () => settleQueuedMoves('ifc')],
    ['with the next frame', () => { render(<Drain pending={state().pendingMeshTranslations!} />); }],
  ] as const) {
    it(`#14787 is made once and whole after memory ran out between two meshes of the element, ${how}`, (t) => {
      const { meshes } = state().models.get('ifc')!.geometryResult!;
      const second = { ...meshes[0], positions: meshes[0].positions.map((v) => v + 1), normals: meshes[0].normals.slice() };
      meshes.push(second);
      scene.addMeshData(second);
      const before = inModel();
      moveElementMesh(state(), 'ifc', 1, [10, 0, 0]);
      const full = t.mock.method(settledStoreOf(getViewerStoreApi()), 'preserveMeshBuffers', (mesh: MeshData) => {
        if (mesh.positions === second.positions) throw new RangeError('Array buffer allocation failed');
      });
      assert.throws(apply, RangeError);
      cleanup();
      assert.deepEqual(inModel(), before, 'nothing has moved');
      assert.equal(state().pendingElementMoves?.size, 1, 'and it still waits');
      full.mock.restore();
      apply();
      assert.deepEqual(inModel(), before.map((v, i) => (i % 3 === 0 ? v + 10 : v)));
      assert.equal(state().pendingElementMoves?.size ?? 0, 0);
    });
  }

  it('#14787 the stored copy is told of a repeated shape\'s move once, also after memory ran out before it was made', (t) => {
    const told: unknown[] = [];
    t.after(subscribeShapeMoves({ instancesMoved: (moves) => told.push([...moves]), rewritten() {}, instancesLifted() {}, instancesRemoved() {}, movesOf: () => undefined }));
    t.mock.method(scene, 'isInstancedEntity', (id: number) => id === 2);
    t.mock.method(scene, 'translateInstancedEntity', (id: number) => id === 2);
    for (const id of [1, 2]) state().setPendingMeshTranslations(new Map([[id, [10, 0, 0]]]), { modelId: 'ifc', move: [10, 0, 0] });
    const full = t.mock.method(settledStoreOf(getViewerStoreApi()), 'preserveMeshBuffers', () => { throw new RangeError('Array buffer allocation failed'); });
    assert.throws(() => settleQueuedMoves('ifc'), RangeError);
    assert.deepEqual(told, []);
    full.mock.restore();
    settleQueuedMoves('ifc');
    assert.deepEqual(told, [[[2, [10, 0, 0]]]]);
  });

  it('#14787 the stored copy is told of a move once, also after a shape could not be taken off its compact page', (t) => {
    const told: unknown[] = [], asked: number[][] = [];
    t.after(subscribeShapeMoves({ instancesMoved: (moves) => told.push([...moves]), rewritten() {}, instancesLifted() {}, instancesRemoved() {}, movesOf: () => undefined }));
    t.mock.method(scene, 'isInstancedEntity', (id: number) => id === 2);
    scene.compact = { demote: ({ ids }: { ids: Iterable<number> }) => {
      asked.push([...ids]);
      if (asked.length === 1) throw new RangeError('Array buffer allocation failed');
      return false;
    } } as unknown as NonNullable<Scene['compact']>;
    const before = inModel();
    for (const id of [1, 2]) state().setPendingMeshTranslations(new Map([[id, [10, 0, 0]]]), { modelId: 'ifc', move: [10, 0, 0] });
    const drain = () => { render(<Drain pending={state().pendingMeshTranslations!} />); };
    assert.throws(drain, RangeError);
    cleanup();
    assert.deepEqual([told, inModel()], [[], before]);
    drain();
    assert.deepEqual(told, [[[2, [10, 0, 0]]]]);
    assert.deepEqual(inModel(), before.map((v, i) => (i % 3 === 0 ? v + 10 : v)));
    assert.deepEqual(asked[0], [1, 2], 'only the moved elements leave their pages');
  });

  for (const kind of ['a move', 'a turn'] as const) {
    it(`#14787 ${kind} of two elements the scene does not hold is made once and whole after memory ran out while the second was decoded`, () => {
      const { meshes } = state().models.get('ifc')!.geometryResult!;
      const other = { ...meshes[0], expressId: 2, positions: meshes[0].positions.slice(), normals: meshes[0].normals.slice() };
      meshes.push(other);
      useViewerStore.setState({ models: new Map([...state().models].map(([id, model]) => [id, { ...model, visible: false }])) });
      scene = new Scene();
      const before = inModel(), { positions } = other;
      Object.defineProperty(other, 'positions', { configurable: true, enumerable: true, get() { throw new RangeError('Array buffer allocation failed'); } });
      const apply = kind === 'a move'
        ? () => { render(<Drain pending={state().pendingMeshTranslations!} />); }
        : () => { render(<TurnDrain pending={state().pendingMeshRotations!} />); };
      if (kind === 'a move') state().setPendingMeshTranslations(new Map([1, 2].map((id) => [id, [10, 0, 0]])));
      else state().setPendingMeshRotations(new Map([1, 2].map((id) => [id, { angle: Math.PI, pivot: [0, 0, 0] }])));
      assert.throws(apply, RangeError);
      cleanup();
      Object.defineProperty(other, 'positions', { configurable: true, enumerable: true, writable: true, value: positions });
      assert.deepEqual(inModel(), before, 'nothing has moved');
      apply();
      inModel().forEach((v, i) => assert.ok(Math.abs(v - (kind === 'a move' ? before[i] + (i % 3 === 0 ? 10 : 0) : i % 3 === 1 ? before[i] : -before[i])) < 1e-5, `${inModel()}`));
    });
  }

  // Fail each binary allocation, snapshot copy and GPU upload in order. Always start
  // from a fresh scene, then retry with the actual queue left by the failed operation.
  for (const how of ['drain', 'settle'] as const) it(`#14787 ${how} retries a mixed move exactly once at every failure point`, async () => {
    await loadCompactGeometry();
    Object.assign(globalThis, {
      GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
      GPUTextureUsage: { TEXTURE_BINDING: 4, COPY_DST: 2 },
    });
    const run = (fail: number) => {
      const steps: string[] = [], stored: unknown[] = [], writes = new Map<string, number[]>();
      let armed = false;
      const step = (label: string) => {
        if (!armed) return;
        steps.push(label);
        if (steps.length === fail) throw new RangeError('interrupted ' + label);
      };
      const device = Object.assign({ ...fixtureDevice }, {
        createBuffer: (desc: GPUBufferDescriptor) => Object.assign(fixtureDevice.createBuffer(desc), {
          label: desc.label ?? 'texture', getMappedRange: () => new ArrayBuffer(desc.size), unmap() {},
        }),
        createTexture: () => ({ createView: () => ({}), destroy() {} }), createSampler: () => ({}),
        createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createShaderModule: () => ({}),
        createComputePipeline: () => ({}), pushErrorScope() {}, popErrorScope: async () => null,
        queue: { submit() {}, writeTexture() {}, writeBuffer(buffer: GPUBuffer, offset: number, data: ArrayBuffer | ArrayBufferView, start = 0, size?: number) {
          step(buffer.label);
          const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
          writes.set(`${buffer.label}:${offset}`, [...bytes.subarray(start, size === undefined ? undefined : start + size)]);
        } },
      });
      scene = new Scene();
      const first = wall(1, 0.125, [1, 1, 1, 1]), second = wall(1, 3, [1, 1, 1, 1]);
      for (const mesh of [first, second]) mesh.entityIds = new Uint32Array(8).fill(1);
      first.texture = { rgba: new Uint8Array(4), width: 1, height: 1, repeatS: true, repeatT: true };
      first.uvs = new Float32Array(16);
      scene.appendToBatches([first], device, new Proxy(fixturePipeline, {
        get(target, key) { return key === 'createTexturedBindGroup' ? () => ({}) : Reflect.get(target, key); },
      }));
      scene.addMeshData(second);
      const hidden = wall(4, 0, [1, 0, 0, 1]);
      Object.assign(hidden, { compact: { batch: 0, row: 0 } });
      adoptCompactMeshes([hidden], [{ records: new Uint8Array(36), indices: Uint16Array.of(0, 1, 2),
        table: Uint32Array.of(0, 0, 3, 0, 3, 10, 3), windows: new Float64Array(3), bounds: new Float64Array(6), cells: new Int32Array(3) }]);
      const meshes = [first, second, hidden];
      const model = state().models.get('ifc')!;
      useViewerStore.setState({ models: new Map([['ifc', { ...model, geometryResult: { ...model.geometryResult!, meshes } }]]) });
      scene.setGpuInstancing(true, 0);
      scene.addInstancedShard(device, { carriesItemIds: false, templates: [{ ...wall(0, 0, [1, 1, 1, 1]), origin: [0, 0, 0] }],
        instances: [2, 2, 3].map((entityId, i) => ({ templateIndex: 0, entityId, color: [1, 1, 1, 1],
          transform: Float32Array.of(1, 0, 0, i, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1) })) });
      assert.ok(scene.getGpuInstancePool());
      writes.clear();
      const stop = subscribeShapeMoves({ instancesMoved: moves => stored.push([...moves]), rewritten() {}, instancesLifted() {}, instancesRemoved() {}, movesOf: () => undefined });
      const settled = settledStoreOf(getViewerStoreApi());
      const unsubscribe = settled.subscribe(() => {});
      const release = holdSettledState();
      useViewerStore.setState({ mutationVersion: state().mutationVersion + 1 });
      try {
        for (const id of [1, 2, 3, 4]) state().setPendingMeshTranslations(new Map([[id, [10, 0, 0]]]), { modelId: 'ifc', move: [10, 0, 0] });
        const apply = () => {
          if (how === 'settle') settleQueuedMoves('ifc');
          else render(<Drain pending={state().pendingMeshTranslations!} />);
        };
        const constructors = { ArrayBuffer, DataView, Float32Array, Float64Array, Uint32Array, Uint8Array };
        const slice = Float32Array.prototype.slice;
        try {
          for (const [name, ctor] of Object.entries(constructors)) {
            Reflect.set(globalThis, name, new Proxy(ctor, { construct(target, args) {
              step(name);
              return Reflect.construct(target, args);
            } }));
          }
          Float32Array.prototype.slice = function(this: Float32Array, start?: number, end?: number) {
            step(this === second.positions ? 'second original' : 'slice');
            return slice.call(this, start, end);
          };
          armed = true;
          if (fail) assert.throws(apply, /interrupted/);
          else apply();
        } finally {
          armed = false;
          Object.assign(globalThis, constructors);
          Float32Array.prototype.slice = slice;
          cleanup();
        }
        if (fail) {
          assert.deepEqual(stored, [], `step ${fail} ${steps.at(-1)}`);
          assert.ok(state().pendingMeshTranslations);
          apply();
          cleanup();
        }
        const picture = { flat: inModel(), boxes: [1, 2, 3].map(id => scene.getEntityBoundingBox(id)),
          occurrences: scene.getInstancedTemplates().map(gpu => [...gpu.canonicalAnchors]), writes, stored,
          pending: state().pendingMeshTranslations, held: settled.getState().models.get('ifc')!.geometryResult!.meshes[1].positions[0] };
        return { steps, picture };
      } finally { release(); unsubscribe(); stop(); state().clearPendingMeshTranslations(); }
    };
    const { steps, picture } = run(0);
    assert.ok(steps.includes('second original') && steps.includes('gpu-instance-pool-cull'), steps.join(','));
    assert.equal(picture.flat[0], 10.125);
    assert.equal(picture.held, 3);
    assert.deepEqual(picture.stored, [[[2, [10, 0, 0]], [3, [10, 0, 0]]]]);
    assert.equal(picture.pending, null);
    for (const [i, name] of steps.entries()) assert.deepEqual(run(i + 1).picture, picture, `step ${i + 1} ${name}`);
  });

  it('is not added again by a drain that was rendered before', () => {
    moveElementMesh(state(), 'ifc', 1, [10, 0, 0]);
    const seen = state().pendingMeshTranslations!;
    halfTurn();
    const there = inScene();
    render(<Drain pending={seen} />);
    assert.deepEqual(inScene(), there);
  });

  it('moves a mesh that is kept as GPU records, which would be drawn at the old place again', async () => {
    await loadCompactGeometry();
    const records = new Uint8Array(36), view = new DataView(records.buffer); // a triangle with 1 m sides, in steps of 1/1024 m
    [[0, 0, 0], [1, 0, 0], [0, 1, 0]].forEach((corner, i) => corner.forEach((v, axis) => view.setUint16(i * 12 + axis * 2, v * 1024, true)));
    const wall = { expressId: 2, color: [1, 1, 1, 1], origin: [0, 0, 0], positions: new Float32Array(0), normals: new Float32Array(0),
      indices: new Uint32Array(0), compact: { batch: 0, row: 0 } } as unknown as MeshData;
    adoptCompactMeshes([wall], [{ records, indices: Uint16Array.from([0, 1, 2]), table: Uint32Array.from([0, 0, 3, 0, 3, 10, 3]),
      windows: new Float64Array(3), bounds: Float64Array.from([0, 0, 0, 1, 1, 0]), cells: new Int32Array(3) }]);
    state().models.get('ifc')!.geometryResult!.meshes.push(wall);
    moveElementMesh(state(), 'ifc', 2, [10, 0, 0]);
    assert.ok(wall.compact, 'setup: still its records');
    settleQueuedMoves('ifc');
    assert.equal(wall.positions[0], 10);
    assert.equal(wall.compact, undefined, 'the records describe the place before');
  });

  it('is forgotten when the element was meshed again with it, also if a re-alignment let go of it in between', () => {
    holdElementMoves();
    moveElementMesh(state(), 'ifc', 1, [10, 0, 0]);
    const meshed = movesInFile(state, 'ifc');
    releaseElementMoves(state);
    assert.equal(state().pendingElementMoves!.size, 1, 'setup: it waits to be drawn');
    meshed(new Set([1]));
    assert.equal(state().pendingMeshTranslations, null);
  });

  it('counts once when another move joined it after the file was read for the new mesh', () => {
    moveElementMesh(state(), 'ifc', 1, [10, 0, 0]);
    const meshed = movesInFile(state, 'ifc');
    moveElementMesh(state(), 'ifc', 1, [0, 0, 5]);
    meshed(new Set([1]));
    assert.deepEqual([...state().pendingMeshTranslations!], [[1, [0, 0, 5]]], 'only the later one is not in the mesh');
    assert.deepEqual(state().pendingElementMoves!.get(1)!.inModel, [0, 0, 5]);
  });

  it('counts once when both waited for the end of a re-alignment, and only one was in the file', () => {
    holdElementMoves();
    moveElementMesh(state(), 'ifc', 1, [10, 0, 0]);
    const meshed = movesInFile(state, 'ifc');
    moveElementMesh(state(), 'ifc', 1, [0, 0, 5]);
    releaseElementMoves(state);
    meshed(new Set([1]));
    assert.deepEqual([...state().pendingMeshTranslations!], [[1, [0, 0, 5]]]);
  });

  it('is forgotten when the element was meshed again with it, also if its model was turned in between', () => {
    moveElementMesh(state(), 'ifc', 1, [10, 0, 0]);
    const meshed = movesInFile(state, 'ifc');
    state().setModelRotation(['ifc'], { angle: Math.PI, pivot: [0, 0, 0] });
    turnQueuedMoves('ifc');
    assert.ok(state().pendingMeshTranslations!.get(1)![0] < -9, 'setup: it waits along the new axes');
    meshed(new Set([1]));
    assert.equal(state().pendingMeshTranslations, null);
  });

  it('is not mistaken for one that was drawn since the file was read', () => {
    moveElementMesh(state(), 'ifc', 1, [10, 0, 0]);
    const meshed = movesInFile(state, 'ifc');
    state().clearPendingMeshTranslations(); // drawn
    moveElementMesh(state(), 'ifc', 1, [0, 0, 5]);
    meshed(new Set([1]));
    assert.deepEqual([...state().pendingMeshTranslations!], [[1, [0, 0, 5]]]);
  });

  it('a turn that is in the new mesh is not added again by a drain that was rendered before (#14913)', () => {
    const turn = (id: number, angle = 1) => state().setPendingMeshRotations(new Map([[id, { angle, pivot: [0, 0, 0] }]]));
    turn(1); turn(2);
    const meshed = movesInFile(state, 'ifc'), seen = state().pendingMeshRotations!, there = inScene();
    meshed(new Set([1]));
    assert.deepEqual([...state().pendingMeshRotations!.keys()], [2], 'only that of the element that was meshed');
    render(<TurnDrain pending={seen} />);
    assert.deepEqual(inScene(), there);
    assert.deepEqual([...state().pendingMeshRotations!.keys()], [2], 'the next render brings the other');
  });

  it('a turn stays when it was made after the file was read for the new mesh, and goes although a storey was lifted since (#14913)', () => {
    const turn = (angle: number) => state().setPendingMeshRotations(new Map([[1, { angle, pivot: [0, 0, 0] }]]));
    const first = movesInFile(state, 'ifc');
    turn(1);
    const second = movesInFile(state, 'ifc');
    first(new Set([1]));
    assert.equal(state().pendingMeshRotations?.get(1)?.angle, 1);
    state().setPendingMeshTranslations(new Map([[1, [0, 3.5, 0]]])); // moves the point of the waiting turn
    second(new Set([1]));
    assert.equal(state().pendingMeshRotations, null);
  });

  it('a fresh turn queued after an earlier drain stays even at the same angle, and an added undrained turn leaves only its delta (#14913)', () => {
    const turn = (angle: number) => state().setPendingMeshRotations(new Map([[1, { angle, pivot: [0, 0, 0] }]]));
    turn(0.5);
    const meshed = movesInFile(state, 'ifc');
    state().clearPendingMeshRotations(); // drawn
    turn(0.5); // brand-new turn with the same angle after the snapshot
    meshed(new Set([1]));
    assert.equal(state().pendingMeshRotations?.get(1)?.angle, 0.5, 'new turn after drain is not mistaken for the earlier one');

    const second = movesInFile(state, 'ifc');
    turn(0.3); // added onto the same undrained entry (total 0.8)
    second(new Set([1]));
    assert.ok(Math.abs((state().pendingMeshRotations?.get(1)?.angle ?? 0) - 0.3) < 1e-9, 'only the delta added after snapshot stays');
  });

  it('a room sweep for another entity keeps a waiting turn recognisable to movesInFile (#14913)', () => {
    state().setPendingMeshRotations(new Map([
      [1, { angle: 0.5, pivot: [0, 0, 0] }],
      [2, { angle: 0.5, pivot: [0, 0, 0] }],
    ]));
    const meshed = movesInFile(state, 'ifc');
    clearPendingPlacementQueues(state(), [2]);
    meshed(new Set([1]));
    assert.equal(state().pendingMeshRotations, null, 'entity 1 turn was dropped with its new mesh, not re-stamped by sweeping entity 2');
  });

  it('stays when it was made after the file was read for the new mesh', () => {
    const meshed = movesInFile(state, 'ifc');
    moveElementMesh(state(), 'ifc', 1, [10, 0, 0]);
    meshed(new Set([1]));
    assert.deepEqual([...state().pendingMeshTranslations!], [[1, [10, 0, 0]]]);
  });

  it('takes the move out of the queue and leaves the storey lift in it', () => {
    state().setPendingMeshTranslations(new Map([[1, [0, 3.5, 0]]]));
    moveElementMesh(state(), 'ifc', 1, [10, 0, 0]);
    halfTurn();
    assert.deepEqual([...state().pendingMeshTranslations!], [[1, [0, 3.5, 0]]]);
    assert.equal(state().pendingElementMoves, null);
  });
});
