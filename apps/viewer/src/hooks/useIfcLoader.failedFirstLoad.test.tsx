/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14549: a first model whose load fails after its geometry was drawn. What was drawn stays on
 * screen with raw express ids, so it has to own them before another model can take the same ones.
 *
 * Real STEP files through the real `loadFile`, geometry engine and parser. The tests only choose
 * when the first file's data parse, or its geometry stream, breaks.
 */
import { afterEach, beforeEach, it, mock, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { IfcCreator } from '@ifc-lite/create';
import { GeometryProcessor, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { Renderer } from '@ifc-lite/renderer';
import { GpuTessellator, IDENTITY_3X4 } from '@ifc-lite/renderer/gpu-tessellation';
import { subscribeGpuParametricDrain, type GpuParametricDrainParams } from '@/components/viewer/useGpuParametricDrain';
import { resolveEntityRef, useViewerStore } from '@/store';
import { discardGpuParametricBlobs, hasPendingGpuParametricBlobs } from '@/store/gpuParametricQueue';
import { hook, secondHook, skip } from '@/test/blank-ifc-loader-harness.js';
import { buildShardBytes } from '@/test/instanced-shard-fixture.js';
import { deferred, type Deferred } from '@/test/race.js';
import { hasGpuScoutOwner, recordProvisionalScoutFit, registerEarlyScoutStarter } from './ingest/earlyScoutSlot.js';
import { startEarlyGeometryScout } from './ingest/earlyGeometryScout.js';

const state = () => useViewerStore.getState();
const options = { skip, timeout: 30_000 };

interface Source { file: File; walls: number[] }

/** The same walls every time, so two files share their express ids and an overlap picks the wrong model. */
function source(name: string, walls = 2): Source {
  const creator = new IfcCreator({ Name: name });
  const level = creator.addIfcBuildingStorey({ Name: 'Level', Elevation: 0 });
  for (let i = 0; i < walls; i++) creator.addIfcWall(level, { Start: [0, i * 5, 0], End: [3 + i, i * 5, 0], Thickness: 0.2, Height: 3 });
  const { content } = creator.toIfc();
  const ids = [...content.matchAll(/#(\d+)\s*=\s*IFCWALL(?:STANDARDCASE)?\(/g)].map((match) => Number(match[1]));
  assert.equal(ids.length, walls);
  return { file: new File([content], `${name}.ifc`), walls: ids };
}

/** Breaks the data parse of `name` alone, once `when` settles. */
function breakDataOf(name: string, when: Promise<void> = Promise.resolve()): void {
  const parse = IfcParser.prototype.parseColumnar;
  mock.method(IfcParser.prototype, 'parseColumnar', async function (this: IfcParser, ...args: Parameters<typeof parse>) {
    const [input] = args;
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input as ArrayBuffer);
    if (!new TextDecoder().decode(bytes.slice()).includes(`'${name}'`)) return parse.apply(this, args);
    await when;
    throw new Error('the data model could not be read');
  });
}

const drawn = (modelId: string) => state().models.get(modelId)?.geometryResult?.meshes ?? [];

async function until(what: string, reached: () => boolean): Promise<void> {
  for (let turn = 0; turn < 400 && !reached(); turn++) await new Promise((done) => setTimeout(done, 5));
  assert.ok(reached(), what);
}

/** What a click does, on every visible mesh: its id must lead back to the model and element it came from. */
function assertEveryMeshLeadsHome(expected: Record<string, Source>): void {
  assert.deepEqual([...state().models.keys()].sort(), Object.keys(expected).sort());
  const owners = new Map<number, string>();
  for (const [modelId, { walls }] of Object.entries(expected)) {
    const picked = drawn(modelId).map((mesh) => resolveEntityRef(mesh.expressId));
    assert.deepEqual([...new Set(picked.map((ref) => ref.modelId))], [modelId], `a click on ${modelId} selects ${modelId}`);
    assert.deepEqual([...new Set(picked.map((ref) => ref.expressId))].sort((a, b) => a - b), walls, `and the walls of ${modelId}`);
    for (const { expressId } of drawn(modelId)) {
      assert.equal(owners.get(expressId) ?? modelId, modelId, `id ${expressId} is drawn by two models`);
      owners.set(expressId, modelId);
    }
  }
}

beforeEach(() => { for (const level of ['log', 'warn', 'error'] as const) mock.method(console, level, () => undefined); });
afterEach(async () => { await act(async () => { state().activeLoadCanceller?.(); }); });

it('#14549: a model added after the first one lost its data gets ids of its own', options, async () => {
  const first = source('first'), added = source('added');
  breakDataOf('first');
  await act(async () => { await hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' }); });
  assert.equal(state().models.get('first')?.loadState, 'error');
  assert.ok(drawn('first').length > 0, 'its geometry is still on screen');
  await act(async () => { await secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' }); });
  assertEveryMeshLeadsHome({ first, added });
  assert.deepEqual([...new Set(drawn('first').map((mesh) => mesh.expressId))], first.walls, 'the drawn meshes keep their ids');
});

it('#14549: a model that waited for the first one gets ids of its own when that one loses its data', options, async () => {
  const first = source('first', 3), added = source('added', 2);
  const parsing = deferred();
  breakDataOf('first', parsing.promise);
  await act(async () => {
    const loading = hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' });
    await until('the first model is drawn', () => drawn('first').length > 0);
    const adding = secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' });
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(state().models.has('added'), false, 'it waits');
    parsing.resolve();
    await Promise.all([loading, adding]);
  });
  assert.equal(state().models.get('first')?.loadState, 'error');
  assertEveryMeshLeadsHome({ first, added });
});

it('#14549: a first model whose geometry stream breaks owns what was drawn, instances included', options, async () => {
  const first = source('first'), added = source('added');
  const INSTANCED = 9_000; // drawn through GPU instances only: no mesh carries its id
  breakFirstStream({ instancedShards: [new ArrayBuffer(8)], instancedGeometryHashIds: Uint32Array.of(INSTANCED), instancedGeometryHashValues: BigUint64Array.of(1n) });
  await act(async () => { await hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' }); });
  assert.equal(state().models.get('first')?.loadState, 'error');
  assert.ok(drawn('first').length > 0, 'its geometry is still on screen');
  await act(async () => { await secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' }); });
  const onScreen = new Set(drawn('first').map((mesh) => mesh.expressId));
  assertEveryMeshLeadsHome({ first: { ...first, walls: first.walls.filter((id) => onScreen.has(id)) }, added });
  assert.deepEqual(resolveEntityRef(INSTANCED), { modelId: 'first', expressId: INSTANCED });
});

it('#14549: a failed replacement reopens the earlier scene, and an added model stays apart from it', options, async () => {
  const earlier = source('earlier'), first = source('first', 3), added = source('added');
  await act(async () => { await hook!.loadFile(earlier.file, { kind: 'primary', modelId: 'earlier' }); });
  breakDataOf('first');
  await act(async () => {
    await hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' });
    await until('the earlier scene is back', () => state().models.get('earlier')?.loadState === 'complete');
  });
  assertEveryMeshLeadsHome({ earlier });
  await act(async () => { await secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' }); });
  assertEveryMeshLeadsHome({ earlier, added });
});

it('#14549: an added model that keeps a failed replacement on screen stays apart from it', options, async () => {
  const earlier = source('earlier'), first = source('first', 3), added = source('added');
  await act(async () => { await hook!.loadFile(earlier.file, { kind: 'primary', modelId: 'earlier' }); });
  const parsing = deferred();
  breakDataOf('first', parsing.promise);
  await act(async () => {
    const loading = hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' });
    await until('the replacement is drawn', () => drawn('first').length > 0);
    const adding = secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' });
    await new Promise((done) => setTimeout(done, 100));
    parsing.resolve();
    await Promise.all([loading, adding]);
    await new Promise((done) => setTimeout(done, 50)); // the reopen decides in a later task
  });
  assertEveryMeshLeadsHome({ first, added });
});

it('#14549: cancelling a first model that is already drawn leaves no geometry and no ids behind', options, async () => {
  const first = source('first'), next = source('next'), added = source('added');
  const parsing = deferred();
  breakDataOf('first', parsing.promise);
  await act(async () => {
    const loading = hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' });
    await until('the first model is drawn', () => drawn('first').length > 0);
    state().activeLoadCanceller!();
    parsing.resolve();
    await loading;
  });
  assert.equal(state().models.size, 0);
  assert.equal(state().geometryResult, null);
  await act(async () => {
    await hook!.loadFile(next.file, { kind: 'primary', modelId: 'next' });
    await secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' });
  });
  assertEveryMeshLeadsHome({ next, added });
  assert.equal(state().models.get('next')?.idOffset, 0);
});

it('#14549: a shard of an element whose flat mesh still waits for its turn belongs to the first model', options, async () => {
  const first = source('first'), added = source('added');
  const WINDOW = 9_000; // an instanced frame and a flat pane: the engine sends no hash for an element with a flat mesh
  breakFirstStream({}, { last: (batch) => ({ ...batch, meshes: [{ ...batch.meshes[0]!, expressId: WINDOW }], instancedShards: [buildShardBytes(WINDOW)] }) });
  await act(async () => { await hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' }); });
  assert.equal(state().models.get('first')?.loadState, 'error');
  await act(async () => { await secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' }); });
  assert.deepEqual(resolveEntityRef(WINDOW), { modelId: 'first', expressId: WINDOW });
  assert.ok(drawn('first').some((mesh) => mesh.expressId === WINDOW), 'its pane is on screen beside its frame');
});

const GPU_DRAWN = 9_000; // drawn from an IFGP blob only: no mesh, hash or box carries its id

/** One IFGP v1 box extrusion for `id`. */
function ifgpBlob(id: number): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(12 + 164));
  [0x50474649, 1, 1, 0, id].forEach((value, i) => view.setUint32(i * 4, value, true));
  view.setFloat32(12 + 20, 1, true);
  IDENTITY_3X4.forEach((value, i) => view.setFloat64(12 + 24 + i * 8, value, true));
  view.setUint32(12 + 120, 40, true);
  for (const at of [128, 132, 136]) view.setFloat32(12 + at, 1, true);
  return view.buffer;
}

/** Turns GPU tessellation on; `start` attaches the real drain to a stand-in device whose readbacks wait in `dispatched`. */
function gpuDrain(t: TestContext) {
  const globals = {
    __IFC_LITE_GPU_TESSELLATION: 1,
    GPUBufferUsage: { COPY_SRC: 4, COPY_DST: 8, INDEX: 16, UNIFORM: 64 },
  };
  const targets: [object, string, unknown][] = [[navigator, 'gpu', {}], ...Object.entries(globals).map(([key, value]): [object, string, unknown] => [globalThis, key, value])];
  for (const [target, key, value] of targets) {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, value });
    t.after(() => { if (previous) Object.defineProperty(target, key, previous); else Reflect.deleteProperty(target, key); });
  }
  t.after(() => discardGpuParametricBlobs());
  const buffer = (size: number) => ({ size, usage: 0, destroy() {} }) as unknown as GPUBuffer;
  const device = {
    createBuffer: ({ size }: GPUBufferDescriptor) => buffer(size), createBindGroup: () => ({}), queue: { submit() {}, writeBuffer() {} },
  } as unknown as GPUDevice;
  const renderer = new Renderer({ width: 10, height: 10 } as HTMLCanvasElement, { gpuTessellation: true });
  const tessellator = new GpuTessellator(device);
  const dispatched: Deferred<Uint32Array>[] = [];
  t.mock.method(renderer, 'getGPUDevice', () => device);
  t.mock.method(renderer, 'getPipeline', () => ({ getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) }));
  t.mock.method(renderer, 'requestRender', () => {});
  t.mock.method(renderer, 'getGpuTessellator', () => tessellator);
  t.mock.method(tessellator, 'dispatchParametricExtrusions', (...[packed]: Parameters<typeof tessellator.dispatchParametricExtrusions>) => {
    const flags = deferred<Uint32Array>();
    dispatched.push(flags);
    const vertexBuffer = buffer(packed.totalVertices * 28), indexBuffer = buffer(packed.totalIndices * 4);
    return {
      result: {
        vertexBuffer, indexBuffer, vertexCount: packed.totalVertices, indexCount: packed.totalIndices,
        spans: packed.spans, fallbackIndices: packed.fallbackIndices, gpuTimeMs: null, destroy() {},
      },
      fallbackBuffer: buffer(4), fallbackFlags: flags.promise, gpuTimePromise: Promise.resolve(null), ready: Promise.resolve(null),
    };
  });
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const params: GpuParametricDrainParams = {
    rendererRef: { current: renderer }, isInitialized: true, gpuRecoveryEpoch: 0,
    // What Viewport passes: the models on screen, with the offsets they hold now.
    get modelIdToIndex() { return new Map([...state().models.keys()].map((id, index) => [id, index])); },
    get modelIdToOffset() { return new Map([...state().models].map(([id, model]) => [id, model.idOffset ?? 0])); },
    cameraFittedRef: { current: true }, cameraSnapshotRef: { current: null }, geometryBoundsRef: { current: box }, lastFitPolicyKindRef: { current: null },
  };
  return {
    dispatched,
    start: () => { t.after(subscribeGpuParametricDrain({ current: params }, { current: null })); },
    /** Lets the readback finish and returns the ids the GPU now draws. */
    async drawn(): Promise<number[]> {
      await until('the blob is dispatched', () => dispatched.length === 1);
      dispatched[0]!.resolve(new Uint32Array(1));
      await until('the blob is drawn', () => !hasPendingGpuParametricBlobs());
      return (renderer.getScene().getGpuTessellatedBatches?.() ?? []).flatMap((batch) => batch.expressIds);
    },
  };
}

type Batch = Extract<StreamingGeometryEvent, { type: 'batch' }>;

/** Breaks the first load's stream after its first meshes, which carry `extra`. `before` and `after` run on either side of them; `last` follows at once. */
function breakFirstStream(extra: Partial<Batch>, { before, after, last }: { before?(): Promise<void>; after?(): Promise<void>; last?(first: Batch): Batch } = {}): void {
  const stream = GeometryProcessor.prototype.processAdaptive;
  let broken = false;
  mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (this: GeometryProcessor, ...args: Parameters<typeof stream>): AsyncGenerator<StreamingGeometryEvent> {
    const breaks = !broken;
    broken = true;
    for await (const event of stream.apply(this, args)) {
      if (!breaks || event.type !== 'batch' || event.meshes.length === 0) { yield event; continue; }
      await before?.();
      yield { ...event, ...extra };
      await after?.();
      if (last) yield last(event);
      throw new Error('the stream broke');
    }
  });
}

for (const inFlight of [false, true]) it(`#14549: a GPU blob still ${inFlight ? 'in flight' : 'queued'} when the first load fails belongs to that model once drawn`, options, async (t) => {
  const first = source('first'), added = source('added');
  const gpu = gpuDrain(t);
  if (inFlight) gpu.start();
  breakFirstStream({ gpuParametricBlobs: [ifgpBlob(GPU_DRAWN)] }, {
    after: async () => { if (inFlight) await until('the blob is dispatched', () => gpu.dispatched.length === 1); },
  });
  await act(async () => { await hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' }); });
  assert.equal(state().models.get('first')?.loadState, 'error');
  await act(async () => { await secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' }); });
  assert.ok(hasPendingGpuParametricBlobs('first'), 'nothing of the blob is drawn yet');
  if (!inFlight) gpu.start();
  assert.deepEqual(await gpu.drawn(), [GPU_DRAWN]);
  assert.deepEqual(resolveEntityRef(GPU_DRAWN), { modelId: 'first', expressId: GPU_DRAWN });
  for (const { expressId } of drawn('added')) assert.equal(resolveEntityRef(expressId).modelId, 'added');
});

// The range ends at the highest id, so each kind has to be the highest once.
for (const [highest, INSTANCED] of [['GPU blob', GPU_DRAWN - 500], ['shard', GPU_DRAWN + 500]] as const) it(`#14549: a first load that fails while the prefix scout owns the scene keeps the ids still queued (${highest} highest)`, options, async (t) => {
  const first = source('first'), added = source('added');
  const gpu = gpuDrain(t);
  // The real scout; its worker answers with one preview mesh. The load itself runs without workers, as in the other tests.
  const preview = { expressId: first.walls[0]!, positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), normals: new Float32Array(9), indices: Uint32Array.of(0, 1, 2), color: [1, 1, 1, 1] };
  class ScoutWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    postMessage(): void { queueMicrotask(() => this.onmessage?.({ data: { type: 'scout-result', meshes: [preview], meta: { unitScale: 1, prefixBytes: 1, scannedEntities: 1 }, elapsedMs: 1 } })); }
    terminate(): void {}
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: ScoutWorker });
  t.after(() => { Reflect.deleteProperty(globalThis, 'Worker'); });
  t.after(registerEarlyScoutStarter((...args) => {
    const scout = startEarlyGeometryScout(...args);
    Reflect.deleteProperty(globalThis, 'Worker');
    return scout;
  }));
  breakFirstStream({
    gpuParametricBlobs: [ifgpBlob(GPU_DRAWN)],
    instancedShards: [new ArrayBuffer(8)], instancedGeometryHashIds: Uint32Array.of(INSTANCED), instancedGeometryHashValues: BigUint64Array.of(1n),
  }, { before: async () => {
    await until('the preview is in the slot', () => drawn('first').length > 0);
    // Viewport's step when it uploads the preview. It has not uploaded the real batch when the stream breaks.
    const pose = { px: 1, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, projection: 'perspective' as const, orthoSize: null };
    recordProvisionalScoutFit(drawn('first'), { bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, cameraSnapshot: pose });
    assert.ok(hasGpuScoutOwner());
  } });
  await act(async () => { await hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' }); });
  assert.equal(state().models.get('first')?.loadState, 'error');
  assert.equal(state().models.get('first')?.geometryResult, null, 'the scout emptied the slot');
  await act(async () => { await secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' }); });
  gpu.start();
  assert.deepEqual(await gpu.drawn(), [GPU_DRAWN]);
  for (const expressId of [GPU_DRAWN, INSTANCED]) assert.deepEqual(resolveEntityRef(expressId), { modelId: 'first', expressId });
  for (const { expressId } of drawn('added')) assert.equal(resolveEntityRef(expressId).modelId, 'added');
});
