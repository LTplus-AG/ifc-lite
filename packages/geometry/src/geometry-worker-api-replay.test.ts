/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The geometry worker replays its cached engine switches and content installs
 * onto every IfcAPI it builds: the first one, and a fresh one built by a later
 * `init` (a prewarmed worker leased by a load, #7036) or a recovery re-init.
 * Each switch carries its own value, the entity index goes back before the
 * pre-pass columns that it would otherwise wipe, and a content install that
 * replaces the source drops both caches.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const wasm = vi.hoisted(() => {
  const calls: Array<[handle: number, name: string, value: unknown]> = [];
  const state = { handles: 0 };
  class MockIfcAPI {
    readonly handle = ++state.handles;
    private log(name: string, value?: unknown) { calls.push([this.handle, name, value]); }
    setMergeLayers(on: boolean) { this.log('setMergeLayers', on); }
    setGpuParametricEnabled(on: boolean) { this.log('setGpuParametricEnabled', on); }
    setComputeGeometryHashes(tolerance?: number | null) { this.log('setComputeGeometryHashes', tolerance); }
    setTessellationQuality(level?: string | null) { this.log('setTessellationQuality', level); }
    setSkipSmallCuts(on: boolean) { this.log('setSkipSmallCuts', on); }
    setSkipVoids(on: boolean) { this.log('setSkipVoids', on); }
    setEntityIndex(...columns: Uint32Array[]) { this.log('setEntityIndex', columns.map(column => [...column])); }
    setReferencedRepmaps(ids: Uint32Array) { this.log('setReferencedRepmaps', [...ids]); }
    setInstantiatedTypeIds(ids: Uint32Array) { this.log('setInstantiatedTypeIds', [...ids]); }
    setMappedInstancePlan(plan: Uint32Array) { this.log('setMappedInstancePlan', [...plan]); }
    setMaterialLayerIndex(...columns: (Uint32Array | Float64Array)[]) {
      this.log('setMaterialLayerIndex', columns.map(column => [...column]));
    }
    setGlobalInstancePlan(sourceIds: Uint32Array, counts: Uint32Array) { this.log('setGlobalInstancePlan', [[...sourceIds], [...counts]]); }
    addGlobalKeyPlan(jobIds: Uint32Array, planIndex: Uint32Array) { this.log('addGlobalKeyPlan', [[...jobIds], [...planIndex]]); }
    setProjectUnits(...columns: (Uint32Array | Float64Array)[]) { this.log('setProjectUnits', columns.map(column => [...column])); }
    processGeometryBatch() {
      this.log('processGeometryBatch');
      throw new WebAssembly.RuntimeError('unreachable');
    }
    sparseBegin() { this.log('sparseBegin'); }
    sparseSetInverseEdges() {}
    sparseStats() { return Float64Array.of(0); }
    free() {}
  }
  return { calls, state, MockIfcAPI, init: vi.fn(async () => undefined), initSync: vi.fn() };
});

vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null,
  default: wasm.init,
  initSync: wasm.initSync,
  setGeometryProgressCallback: () => undefined,
  IfcAPI: wasm.MockIfcAPI,
}));

interface Switches { mergeLayers: boolean; gpuParametric: boolean; tolerance: number; quality: 'low' | 'high'; skipSmallCuts: boolean; skipVoids: boolean }

/** Every pair of booleans differs in at least one config, so a value replayed onto the wrong switch shows. */
const CONFIGS: Switches[] = [
  { mergeLayers: true, gpuParametric: false, tolerance: 0.002, quality: 'high', skipSmallCuts: false, skipVoids: true },
  { mergeLayers: false, gpuParametric: false, tolerance: 0.01, quality: 'low', skipSmallCuts: true, skipVoids: false },
  { mergeLayers: true, gpuParametric: true, tolerance: 0.05, quality: 'high', skipSmallCuts: true, skipVoids: false },
];

const replayed = (s: Switches): Array<[string, unknown]> => [
  ['setMergeLayers', s.mergeLayers],
  ['setGpuParametricEnabled', s.gpuParametric], // always straight after merge layers
  ['setComputeGeometryHashes', s.tolerance],
  ['setTessellationQuality', s.quality],
  ['setSkipSmallCuts', s.skipSmallCuts],
  ['setSkipVoids', s.skipVoids],
];

const SWITCHES = new Set(replayed(CONFIGS[0]).map(([name]) => name));
const isSwitch = (name: string) => SWITCHES.has(name);
const notBatch = (name: string) => name !== 'processGeometryBatch';
const isContent = (name: string) => notBatch(name) && !isSwitch(name);
const callsOn = (handle: number, keep: (name: string) => boolean = () => true): Array<[string, unknown]> =>
  wasm.calls.filter(([h, name]) => h === handle && keep(name)).map(([, name, value]) => [name, value]);

const COLUMNS = {
  referencedRepmaps: Uint32Array.of(7),
  instantiatedTypeIds: Uint32Array.of(8),
  mappedInstancePlan: Uint32Array.of(6),
  mliElementIds: Uint32Array.of(9), mliAxis: Uint32Array.of(1), mliLayerCounts: Uint32Array.of(2),
  mliDirectionSense: Float64Array.of(-1), mliOffset: Float64Array.of(0.25),
  mliLayerMaterialIds: Uint32Array.of(10, 11), mliLayerThicknesses: Float64Array.of(0.125, 0.375),
};

const INDEX = { type: 'set-entity-index', ids: Uint32Array.of(1, 2), starts: Uint32Array.of(0, 5), lengths: Uint32Array.of(5, 3) };

const INDEX_CALL: [string, unknown] = ['setEntityIndex', [[1, 2], [0, 5], [5, 3]]];
const COLUMN_CALLS: Array<[string, unknown]> = [
  ['setReferencedRepmaps', [7]],
  ['setInstantiatedTypeIds', [8]],
  ['setMappedInstancePlan', [6]],
  ['setMaterialLayerIndex', [[9], [1], [2], [-1], [0.25], [10, 11], [0.125, 0.375]]],
];

const CONTENT = [INDEX_CALL, ...COLUMN_CALLS];

/** COLUMNS that arm the global instance plan, and what arming installs after them. */
const ARMED_COLUMNS = { type: 'set-prepass-columns', ...COLUMNS, globalInstancing: true, mappedInstanceCounts: Uint32Array.of(12) };
const ARMED_PLAN: [string, unknown] = ['setGlobalInstancePlan', [[...COLUMNS.mappedInstancePlan], [12]]];

let originalSelf: unknown;
let originalPostMessage: unknown;
let importCounter = 0;
/** Every `error` the worker posted back: a failed message handler lands here, and no test expects one. */
const errors: unknown[] = [];

async function send(data: unknown): Promise<void> {
  (self as unknown as Worker).onmessage!({ data } as MessageEvent);
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** Send `messages` with console.warn muted: the mock has no heap accounting, and a trapped batch warns. */
async function quietly(...messages: unknown[]): Promise<void> {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    for (const message of messages) await send(message);
  } finally {
    warn.mockRestore();
  }
}

const streamStart = () => ({
  type: 'stream-start', sourceSessionId: 'replay', sharedBuffer: new SharedArrayBuffer(16), unitScale: 1,
  rtcX: 0, rtcY: 0, rtcZ: 0, needsShift: false,
  voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array(),
  styleIds: new Uint32Array(), styleColors: new Float32Array(), planeAngleToRadians: 1,
  materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Float32Array(),
});

async function configure(s: Switches): Promise<void> {
  await send({ type: 'set-gpu-parametric', enabled: s.gpuParametric });
  await send({ type: 'set-merge-layers', enabled: s.mergeLayers });
  await send({ type: 'set-compute-geometry-hashes', tolerance: s.tolerance });
  await send({ type: 'set-tessellation-quality', level: s.quality });
  await send({ type: 'set-skip-small-cuts', enabled: s.skipSmallCuts, skipVoids: s.skipVoids });
}

beforeEach(async () => {
  wasm.calls.length = 0;
  const g = globalThis as Record<string, unknown>;
  originalSelf = g.self;
  originalPostMessage = g.postMessage;
  g.self = globalThis;
  errors.length = 0;
  g.postMessage = (message: { type?: string }) => { if (message.type === 'error') errors.push(message); };
  await import('./geometry.worker.js?replay=' + ++importCounter);
  // The GPU-parametric flag lives in a shared module the re-import keeps: reset it to the worker default (no handle yet, so nothing is logged).
  await send({ type: 'set-gpu-parametric', enabled: false });
});

afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0)); // let the worker's message queue drain before checking it
  const g = globalThis as Record<string, unknown>;
  if (originalSelf === undefined) delete g.self; else g.self = originalSelf;
  if (originalPostMessage === undefined) delete g.postMessage; else g.postMessage = originalPostMessage;
  expect(errors).toEqual([]);
});

const wasmModule = {} as WebAssembly.Module;

describe('geometry.worker.ts IfcAPI state replay', () => {
  it.each(CONFIGS)('replays switches posted before init, each with its own value (%o)', async (s) => {
    await configure(s);
    expect(wasm.calls).toEqual([]);
    await send({ type: 'init', wasmModule });
    expect(callsOn(wasm.state.handles, isSwitch)).toEqual(replayed(s));
  });

  it.each(CONFIGS)('forwards each switch change to the live handle (GPU parametric re-asserted after merge layers), and replays it onto the next handle (%o)', async (s) => {
    await send({ type: 'init', wasmModule });
    const first = wasm.state.handles;
    wasm.calls.length = 0;
    await configure(s);
    expect(callsOn(first)).toEqual([
      ['setGpuParametricEnabled', s.gpuParametric],
      ['setMergeLayers', s.mergeLayers],
      ['setGpuParametricEnabled', s.gpuParametric], // re-asserted after every merge-layers change
      ['setComputeGeometryHashes', s.tolerance],
      ['setTessellationQuality', s.quality],
      ['setSkipVoids', s.skipVoids], // forwarded straight away, before the small-cut switch
      ['setSkipSmallCuts', s.skipSmallCuts],
    ]);
    await send({ type: 'init', wasmModule });
    expect(callsOn(wasm.state.handles, isSwitch)).toEqual(replayed(s));
  });

  it.each(CONFIGS)('replays every switch, then the index, then the columns onto the handle rebuilt after a batch traps (%o)', async (s) => {
    await configure(s);
    await send({ type: 'init', wasmModule });
    await send(INDEX);
    await send({ type: 'set-prepass-columns', ...COLUMNS });
    const first = wasm.state.handles;
    const full = [...replayed(s), ...CONTENT];
    expect(callsOn(first)).toEqual(full);

    await quietly(streamStart(), { type: 'stream-chunk', jobsFlat: Uint32Array.of(1, 0, 5, 2, 5, 3), seq: 0 });
    // The two-entity batch trapped, so the worker freed the handle and split the batch onto a fresh one.
    expect(wasm.state.handles).toBeGreaterThan(first);
    expect(callsOn(first + 1, notBatch)).toEqual(full);
  });

  it('forwards a non-positive geometry-hash tolerance as disabled', async () => {
    await send({ type: 'init', wasmModule });
    await send({ type: 'set-compute-geometry-hashes', tolerance: 0 });
    await send({ type: 'set-compute-geometry-hashes', tolerance: -1 });
    await send({ type: 'set-compute-geometry-hashes', tolerance: 0.5 });
    expect(callsOn(wasm.state.handles, (name) => name === 'setComputeGeometryHashes').map(([, v]) => v))
      .toEqual([null, null, null, 0.5]);
  });

  it('replays the entity index, then the pre-pass columns, onto a re-built handle', async () => {
    await send({ type: 'init', wasmModule });
    await send(INDEX);
    await send({ type: 'set-prepass-columns', ...COLUMNS });
    const first = wasm.state.handles;
    expect(callsOn(first, isContent)).toEqual(CONTENT);

    await send({ type: 'init', wasmModule });
    expect(wasm.state.handles).toBe(first + 1);
    expect(callsOn(first + 1, isContent)).toEqual(CONTENT);
  });

  it('drops stale columns on sparse replacement and replays the source between the fresh index and pre-pass columns', async () => {
    await send({ type: 'init', wasmModule });
    await send(INDEX);
    await send({ type: 'set-prepass-columns', ...COLUMNS });
    await send({
      type: 'set-sparse-source', sharedBuffer: new SharedArrayBuffer(8), preamble: new Uint8Array(), budgetBytes: 8,
      inverseTargets: new Uint32Array(), inverseReferrers: new Uint32Array(),
      indexIds: new Uint32Array(), indexStarts: new Uint32Array(), indexLengths: new Uint32Array(),
    });
    await send({ type: 'init', wasmModule });
    const sparse = wasm.state.handles;
    expect(callsOn(sparse, isContent)).toEqual([['sparseBegin', undefined]]);

    await send(INDEX);
    await send({ type: 'set-prepass-columns', ...COLUMNS });
    await send({ type: 'init', wasmModule });
    expect(wasm.state.handles).toBe(sparse + 1);
    expect(callsOn(sparse + 1, isContent)).toEqual([INDEX_CALL, ['sparseBegin', undefined], ...COLUMN_CALLS]);
  });

  it('keeps the armed global plan (#11390) and every key-plan chunk of a load across a rebuild, then disarms it at stream-end so the next load replays only its own', async () => {
    await send({ type: 'init', wasmModule });
    await send(INDEX);
    await send(ARMED_COLUMNS);
    await send({ type: 'add-key-plan', jobIds: Uint32Array.of(1), planIndex: Uint32Array.of(3) });
    const planned: Array<[string, unknown]> = [...CONTENT, ARMED_PLAN, ['addGlobalKeyPlan', [[1], [3]]]];
    const first = wasm.state.handles;
    expect(callsOn(first, isContent)).toEqual(planned);

    await send(streamStart());
    // Streaming does not reset the load: the plan is still armed, so a key-plan chunk goes straight to the engine.
    await send({ type: 'add-key-plan', jobIds: Uint32Array.of(5), planIndex: Uint32Array.of(6) });
    const streamed: Array<[string, unknown]> = [...planned, ['addGlobalKeyPlan', [[5], [6]]]];
    expect(callsOn(first, isContent)).toEqual(streamed);
    // A mid-load rebuild re-arms the plan with every chunk so far, including the one that arrived while streaming.
    await send({ type: 'init', wasmModule });
    const midLoad = wasm.state.handles;
    expect(midLoad).toBe(first + 1);
    expect(callsOn(midLoad, isContent)).toEqual(streamed);
    await quietly({ type: 'stream-end' });
    await send({ type: 'init', wasmModule });
    const nextLoad = wasm.state.handles;
    expect(nextLoad).toBe(midLoad + 1);
    expect(callsOn(nextLoad, isContent)).toEqual([]);
    // The plan is disarmed too: a key-plan chunk arriving before the next load's columns is held, not forwarded.
    await send({ type: 'add-key-plan', jobIds: Uint32Array.of(2), planIndex: Uint32Array.of(4) });
    expect(callsOn(nextLoad, isContent)).toEqual([]);
    // The next load's columns arm a plan of their own and replay only this load's chunk, not the last load's.
    await send(ARMED_COLUMNS);
    expect(callsOn(nextLoad, isContent)).toEqual([
      ...COLUMN_CALLS, ARMED_PLAN, ['addGlobalKeyPlan', [[2], [4]]],
    ]);
  });

  it('replays the units of mixed projects (#14634) after the index and forgets them with the load', async () => {
    const units = { ids: Uint32Array.of(7), groups: Uint32Array.of(0), unitScales: Float64Array.of(0.001), planeAngles: Float64Array.of(1) };
    const installed: [string, unknown] = ['setProjectUnits', [[7], [0], [0.001], [1]]];
    const unitsOrIndex = (name: string) => name === 'setProjectUnits' || name === 'setEntityIndex';
    await send({ type: 'init', wasmModule });
    await send(INDEX);
    await send({ type: 'set-project-units', ...units });
    expect(callsOn(wasm.state.handles, unitsOrIndex)).toEqual([INDEX_CALL, installed]);
    await send({ type: 'init', wasmModule });
    expect(callsOn(wasm.state.handles, unitsOrIndex)).toEqual([INDEX_CALL, installed]);

    await send(INDEX);
    await send({ type: 'init', wasmModule });
    expect(callsOn(wasm.state.handles, unitsOrIndex)).toEqual([INDEX_CALL]);
  });

  it('a new entity index clears the old columns, so a re-built handle gets only the index', async () => {
    await send({ type: 'init', wasmModule });
    await send(INDEX);
    await send({ type: 'set-prepass-columns', ...COLUMNS });
    await send({ type: 'set-entity-index', ids: Uint32Array.of(3), starts: Uint32Array.of(0), lengths: Uint32Array.of(4) });
    await send({ type: 'init', wasmModule });
    expect(callsOn(wasm.state.handles, isContent)).toEqual([['setEntityIndex', [[3], [0], [4]]]]);
  });
});
