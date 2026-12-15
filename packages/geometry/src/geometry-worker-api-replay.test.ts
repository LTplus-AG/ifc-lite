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
    setEntityIndex(ids: Uint32Array) { this.log('setEntityIndex', [...ids]); }
    setReferencedRepmaps(ids: Uint32Array) { this.log('setReferencedRepmaps', [...ids]); }
    setInstantiatedTypeIds(ids: Uint32Array) { this.log('setInstantiatedTypeIds', [...ids]); }
    setMappedInstancePlan(plan: Uint32Array) { this.log('setMappedInstancePlan', [...plan]); }
    setMaterialLayerIndex(elementIds: Uint32Array) { this.log('setMaterialLayerIndex', [...elementIds]); }
    processGeometryBatch() {
      this.log('processGeometryBatch');
      throw new WebAssembly.RuntimeError('unreachable');
    }
    sparseBegin() {}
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
  mliElementIds: Uint32Array.of(9), mliAxis: new Uint32Array(), mliLayerCounts: new Uint32Array(),
  mliDirectionSense: new Float64Array(), mliOffset: new Float64Array(),
  mliLayerMaterialIds: new Uint32Array(), mliLayerThicknesses: new Float64Array(),
};

const INDEX = { type: 'set-entity-index', ids: Uint32Array.of(1, 2), starts: Uint32Array.of(0, 5), lengths: Uint32Array.of(5, 5) };

/** What INDEX then COLUMNS install on a handle, in order. */
const CONTENT: Array<[string, unknown]> = [
  ['setEntityIndex', [1, 2]],
  ['setReferencedRepmaps', [7]],
  ['setInstantiatedTypeIds', [8]],
  ['setMappedInstancePlan', [6]],
  ['setMaterialLayerIndex', [9]],
];

let originalSelf: unknown;
let originalPostMessage: unknown;
let importCounter = 0;

async function send(data: unknown): Promise<void> {
  (self as unknown as Worker).onmessage!({ data } as MessageEvent);
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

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
  g.postMessage = () => undefined;
  await import('./geometry.worker.js?replay=' + ++importCounter);
  // The GPU-parametric flag lives in a shared module the re-import keeps: reset it to the worker default (no handle yet, so nothing is logged).
  await send({ type: 'set-gpu-parametric', enabled: false });
});

afterEach(() => {
  const g = globalThis as Record<string, unknown>;
  if (originalSelf === undefined) delete g.self; else g.self = originalSelf;
  if (originalPostMessage === undefined) delete g.postMessage; else g.postMessage = originalPostMessage;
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

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await send({
        type: 'stream-start', sourceSessionId: 'replay', sharedBuffer: new SharedArrayBuffer(16), unitScale: 1,
        rtcX: 0, rtcY: 0, rtcZ: 0, needsShift: false,
        voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array(),
        styleIds: new Uint32Array(), styleColors: new Float32Array(), planeAngleToRadians: 1,
        materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Float32Array(),
      });
      await send({ type: 'stream-chunk', jobsFlat: Uint32Array.of(1, 0, 5, 2, 5, 5), seq: 0 });
    } finally {
      warn.mockRestore();
    }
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

  it('drops the cached index and columns when a sparse source replaces the content', async () => {
    await send({ type: 'init', wasmModule });
    await send(INDEX);
    await send({ type: 'set-prepass-columns', ...COLUMNS });
    await send({
      type: 'set-sparse-source', sharedBuffer: new SharedArrayBuffer(8), preamble: new Uint8Array(), budgetBytes: 8,
      inverseTargets: new Uint32Array(), inverseReferrers: new Uint32Array(),
      indexIds: new Uint32Array(), indexStarts: new Uint32Array(), indexLengths: new Uint32Array(),
    });
    await send({ type: 'init', wasmModule });
    expect(callsOn(wasm.state.handles, isContent)).toEqual([]);
  });

  it('a new entity index clears the old columns, so a re-built handle gets only the index', async () => {
    await send({ type: 'init', wasmModule });
    await send(INDEX);
    await send({ type: 'set-prepass-columns', ...COLUMNS });
    await send({ type: 'set-entity-index', ids: Uint32Array.of(3), starts: Uint32Array.of(0), lengths: Uint32Array.of(4) });
    await send({ type: 'init', wasmModule });
    expect(callsOn(wasm.state.handles, isContent)).toEqual([['setEntityIndex', [3]]]);
  });
});
