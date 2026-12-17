/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The main-thread streaming path hands wasm the source file once (#13914).
 *
 * `processStreamingBytes` used to pass the whole file to `processGeometryBatch`
 * on every batch, and wasm-bindgen copies a `data` argument into the wasm heap
 * on each call, so a ~30-batch load copied the file ~30 times. It now installs
 * the file once with `setSourceBytes` before the pre-pass and meshes every
 * batch with `processGeometryBatchFromSource`, as long as `contentGeneration`
 * shows nobody replaced or cleared the instance's content since the pre-pass.
 * When someone did (another load on the same IfcAPI, or a caller of
 * `getApi()`), the stream copies per batch for the rest of the load, exactly as
 * before. The pre-pass cache, and with it the held file, is released once:
 * before `complete`, or on any other way out, and only while the generation
 * still shows this stream's own load: once someone else replaced or cleared
 * it, what is installed is theirs.
 *
 * The fake IfcAPI follows the Rust contract: `setSourceBytes`, a pre-pass and
 * `clearPrePassCache` each move `contentGeneration`; `clearPrePassCache` drops
 * the held file but keeps the diagnostics; a pre-pass keeps the held file but
 * resets the diagnostics, and so does `setSourceBytes`; a `FromSource` batch
 * with no held file returns nothing rather than throwing. It also records whose
 * pre-pass state (index, finishes) each batch ran against: a pre-pass installs
 * it, a per-call batch with none installed builds an index for its own bytes
 * without moving the generation, and `clearPrePassCache` drops it.
 */

import { describe, expect, it, vi } from 'vitest';
import { collectMeshesViaPrePass, processStreamingBytes } from './geometry-wasm-streaming.js';
import { CoordinateHandler } from './coordinate-handler.js';
import type { IfcLiteBridge } from './ifc-lite-bridge.js';
import type { StreamingGeometryEvent } from './geometry-processor-events.js';

const MODEL_A = new Uint8Array([65, 65, 65, 65, 65, 65]);
const MODEL_B = new Uint8Array([66, 66, 66, 66, 66, 66]);
const JOBS = new Uint32Array([11, 0, 2, 12, 2, 4, 13, 4, 6]);

function prePass(totalJobs: number) {
  return {
    jobs: totalJobs ? JOBS.slice(0, totalJobs * 3) : undefined,
    totalJobs,
    unitScale: 1,
    rtcOffset: new Float64Array([0, 0, 0]),
    needsShift: false,
    voidKeys: new Uint32Array(),
    voidCounts: new Uint32Array(),
    voidValues: new Uint32Array(),
    styleIds: new Uint32Array(),
    styleColors: new Uint8Array(),
  };
}

/** A collection with one GPU-parametric item, so every meshed batch yields an event. */
function collection(meshed: boolean) {
  const blob = new Uint8Array(12);
  new DataView(blob.buffer).setUint32(8, 1, true);
  return { length: 0, get: () => undefined, free: vi.fn(), ...(meshed ? { takeGpuParametric: () => blob } : {}) };
}

interface FakeOptions {
  /** `false`: a wasm build without `setSourceBytes` / `processGeometryBatchFromSource`. */
  sourceHeld?: boolean;
  /** `false`: a wasm build without `contentGeneration`. */
  generation?: boolean;
  totalJobs?: number;
  failOnBatch?: number;
  failPrePass?: boolean;
  failInstall?: boolean;
}

/** The IfcAPI surface the streaming path touches, recording calls and the bytes each batch meshed. */
function fakeApi(options: FakeOptions = {}) {
  const { sourceHeld = true, generation = true, totalJobs = 3, failOnBatch, failPrePass = false, failInstall = false } = options;
  const calls: string[] = [];
  /** The bytes each batch meshed; `null` for a `FromSource` batch with no held file. */
  const meshed: (Uint8Array | null)[] = [];
  /** Whose pre-pass state each batch ran against; `null` once cleared. */
  const installedFor: (Uint8Array | null)[] = [];
  let batches = 0;
  let gen = 0;
  let held: Uint8Array | null = null;
  let installed: Uint8Array | null = null;
  let diagnostics: { omittedTypeRecords?: number } | undefined;
  const run = (name: string, bytes: Uint8Array | null, lazyIndex = false) => {
    calls.push(name);
    if (lazyIndex && installed === null) installed = bytes;
    batches += 1;
    if (batches === failOnBatch) throw new Error('batch failed');
    meshed.push(bytes);
    installedFor.push(installed);
    return collection(bytes !== null);
  };
  const api: Record<string, unknown> = {
    buildPrePassOnce: vi.fn((bytes: Uint8Array) => {
      calls.push('buildPrePassOnce');
      gen += 1;
      if (failPrePass) throw new Error('pre-pass failed');
      installed = bytes;
      diagnostics = { omittedTypeRecords: bytes === MODEL_A ? 2 : 5 };
      return prePass(totalJobs);
    }),
    getPipelineDiagnostics: () => diagnostics,
    processGeometryBatch: vi.fn((bytes: Uint8Array, ..._args: unknown[]) => run('processGeometryBatch', bytes, true)),
    clearPrePassCache: vi.fn(() => { calls.push('clearPrePassCache'); gen += 1; held = null; installed = null; }),
  };
  if (sourceHeld) {
    api.setSourceBytes = vi.fn((bytes: Uint8Array) => {
      calls.push('setSourceBytes');
      gen += 1;
      if (failInstall) throw new Error('install failed');
      held = bytes;
      diagnostics = undefined;
    });
    api.processGeometryBatchFromSource = vi.fn((..._args: unknown[]) => run('processGeometryBatchFromSource', held));
  }
  if (generation) api.contentGeneration = () => gen;
  const bridge = { getApi: () => api } as unknown as IfcLiteBridge;
  return { api, bridge, calls, meshed, installedFor };
}

function stream(bridge: IfcLiteBridge, model = MODEL_A) {
  // A batch size of 1 job gives one batch per job: three for the default pre-pass.
  return processStreamingBytes(bridge, new CoordinateHandler(), false, model, 1);
}

async function drain(generator: AsyncGenerator<StreamingGeometryEvent>): Promise<StreamingGeometryEvent[]> {
  const events: StreamingGeometryEvent[] = [];
  for await (const event of generator) events.push(event);
  return events;
}

/** Stream model A, running `between` once right after its first batch event. */
async function streamWith(options: FakeOptions, between: (fake: ReturnType<typeof fakeApi>) => Promise<void> | void) {
  const fake = fakeApi(options);
  const events: StreamingGeometryEvent[] = [];
  for await (const event of stream(fake.bridge)) {
    events.push(event);
    if (event.type === 'batch' && events.filter((e) => e.type === 'batch').length === 1) await between(fake);
  }
  return { ...fake, events, diagnostics: (fake.api.getPipelineDiagnostics as () => unknown)() };
}

const batchCount = (events: StreamingGeometryEvent[]) => events.filter((event) => event.type === 'batch').length;

/** Pull events until one of `type` arrives (or the stream ends). */
async function advanceTo(generator: AsyncGenerator<StreamingGeometryEvent>, type: StreamingGeometryEvent['type']) {
  let result = await generator.next();
  while (!result.done && result.value.type !== type) result = await generator.next();
  return result;
}

describe('processStreamingBytes hands wasm the source once (#13914)', () => {
  it('installs the source once, before the pre-pass, and meshes every batch from it', async () => {
    const { api, bridge, calls, meshed } = fakeApi();

    const events = await drain(stream(bridge));

    expect(calls).toEqual([
      'setSourceBytes', 'buildPrePassOnce',
      'processGeometryBatchFromSource', 'processGeometryBatchFromSource', 'processGeometryBatchFromSource',
      'clearPrePassCache',
    ]);
    expect(api.setSourceBytes).toHaveBeenCalledWith(MODEL_A);
    expect(meshed).toEqual([MODEL_A, MODEL_A, MODEL_A]);
    const fromSource = api.processGeometryBatchFromSource as ReturnType<typeof vi.fn>;
    expect(fromSource.mock.calls.map((args) => Array.from(args[0] as Uint32Array))).toEqual([
      [11, 0, 2], [12, 2, 4], [13, 4, 6],
    ]);
    expect(batchCount(events)).toBe(3);
  });

  it('passes the batch the same arguments as the per-call copy, minus the source', async () => {
    const held = fakeApi();
    const copied = fakeApi({ sourceHeld: false });

    await drain(stream(held.bridge));
    await drain(stream(copied.bridge));

    const fromSource = (held.api.processGeometryBatchFromSource as ReturnType<typeof vi.fn>).mock.calls;
    const perCall = (copied.api.processGeometryBatch as ReturnType<typeof vi.fn>).mock.calls;
    expect(perCall.map((args) => args[0])).toEqual([MODEL_A, MODEL_A, MODEL_A]);
    expect(fromSource).toEqual(perCall.map((args) => args.slice(1)));
  });

  it.each([
    ['without the source setter', { sourceHeld: false }],
    ['without contentGeneration', { generation: false }],
  ])('keeps the per-call copy on a wasm build %s', async (_name, options: FakeOptions) => {
    const { bridge, calls } = fakeApi(options);

    await drain(stream(bridge));

    expect(calls).toEqual([
      'buildPrePassOnce', 'processGeometryBatch', 'processGeometryBatch', 'processGeometryBatch', 'clearPrePassCache',
    ]);
  });

  it('keeps the pre-pass diagnostics on the event and on the IfcAPI after the load', async () => {
    const { api, bridge } = fakeApi();

    const events = await drain(stream(bridge));

    expect(events.find((event) => event.type === 'complete')).toMatchObject({ omittedTypeRecords: 2 });
    expect((api.getPipelineDiagnostics as () => unknown)()).toEqual({ omittedTypeRecords: 2 });
  });

  it('releases the held source before yielding complete, for a consumer that stops there', async () => {
    const { bridge, calls } = fakeApi();
    const generator = stream(bridge);

    let result = await generator.next();
    while (!result.done && result.value.type !== 'complete') result = await generator.next();

    // Never resumed after `complete`, so no `finally` ran: the release came first.
    expect(calls.at(-1)).toBe('clearPrePassCache');
    expect(await generator.next()).toEqual({ done: true, value: undefined });
    expect(calls.filter((call) => call === 'clearPrePassCache')).toHaveLength(1);
  });

  it('releases the held source before complete for a model with no geometry jobs', async () => {
    const { bridge, calls } = fakeApi({ totalJobs: 0 });
    const generator = stream(bridge);

    let result = await generator.next();
    while (!result.done && result.value.type !== 'complete') result = await generator.next();

    expect(calls).toEqual(['setSourceBytes', 'buildPrePassOnce', 'clearPrePassCache']);
  });

  it.each([
    ['the install throws', { failInstall: true }, 'install failed', ['setSourceBytes', 'clearPrePassCache']],
    ['the pre-pass throws', { failPrePass: true }, 'pre-pass failed', ['setSourceBytes', 'buildPrePassOnce', 'clearPrePassCache']],
    ['a batch throws', { failOnBatch: 2 }, 'batch failed', [
      'setSourceBytes', 'buildPrePassOnce', 'processGeometryBatchFromSource', 'processGeometryBatchFromSource', 'clearPrePassCache',
    ]],
  ])('drops the held source when %s', async (_name, options: FakeOptions, message, expected) => {
    const { bridge, calls } = fakeApi(options);

    await expect(drain(stream(bridge))).rejects.toThrow(message);

    expect(calls).toEqual(expected);
  });

  it('drops the held source when the consumer stops reading', async () => {
    const { bridge, calls } = fakeApi();

    for await (const event of stream(bridge)) {
      if (event.type === 'batch') break; // calls generator.return()
    }

    expect(calls).toEqual(['setSourceBytes', 'buildPrePassOnce', 'processGeometryBatchFromSource', 'clearPrePassCache']);
  });
});

describe('content changed under a held source falls back to the per-call copy (#13914)', () => {
  /** Each intervention runs after the stream's first batch, on the stream's own IfcAPI. */
  const interventions: [string, (fake: ReturnType<typeof fakeApi>) => Promise<void> | void][] = [
    ['a synchronous load of another model', ({ bridge }) => { collectMeshesViaPrePass(bridge, new CoordinateHandler(), MODEL_B); }],
    ['a direct clearPrePassCache()', ({ api }) => { (api.clearPrePassCache as () => void)(); }],
    ['a direct setSourceBytes() of another model', ({ api }) => { (api.setSourceBytes as ((bytes: Uint8Array) => void) | undefined)?.(MODEL_B); }],
    ['a whole stream of another model', async ({ bridge }) => { await drain(stream(bridge, MODEL_B)); }],
  ];

  it.each(interventions)('meshes model A in every batch after %s, as the per-call copy does', async (_name, between) => {
    const held = await streamWith({}, between);
    // Base: the same wasm, but a stream that copies per call (it never reads contentGeneration).
    const copied = await streamWith({ generation: false }, between);

    // Every batch of the stream still meshed model A: none came out empty or from model B.
    const streamBatches = (meshed: (Uint8Array | null)[]) => [meshed[0], ...meshed.slice(-2)];
    expect(streamBatches(held.meshed)).toEqual([MODEL_A, MODEL_A, MODEL_A]);
    expect(batchCount(held.events)).toBe(3);
    // Same bytes in the same order, and the same diagnostics left behind, as the per-call copy.
    expect(held.meshed).toEqual(copied.meshed);
    expect(held.diagnostics).toEqual(copied.diagnostics);
    // The first batch read the held file; the rest copied model A per call and
    // cleaned up as the per-call copy does.
    expect(held.calls.slice(0, 3)).toEqual(['setSourceBytes', 'buildPrePassOnce', 'processGeometryBatchFromSource']);
    expect(held.calls.slice(-3)).toEqual(['processGeometryBatch', 'processGeometryBatch', 'clearPrePassCache']);
  });

  it('keeps the held source when nothing changed the content between batches', async () => {
    const { calls } = await streamWith({}, ({ api }) => { (api.getPipelineDiagnostics as () => unknown)(); });

    expect(calls.filter((call) => call === 'processGeometryBatch')).toHaveLength(0);
  });
});

describe('two streams on one IfcAPI (#13914)', () => {
  it('an older stream that completes leaves the newer running load installed', async () => {
    const fake = fakeApi();
    const older = stream(fake.bridge, MODEL_A);
    const newer = stream(fake.bridge, MODEL_B);
    await advanceTo(older, 'batch');
    await advanceTo(newer, 'batch');

    // The older stream runs to `complete` and its consumer stops there.
    await advanceTo(older, 'complete');
    expect(fake.calls).not.toContain('clearPrePassCache');

    const events = await drain(newer);

    // Every batch of the newer stream read its own file against its own pre-pass state.
    expect(batchCount(events)).toBe(2);
    expect(fake.meshed.slice(-2)).toEqual([MODEL_B, MODEL_B]);
    expect(fake.installedFor.slice(-2)).toEqual([MODEL_B, MODEL_B]);
    expect(fake.calls.slice(-3)).toEqual(['processGeometryBatchFromSource', 'processGeometryBatchFromSource', 'clearPrePassCache']);
    // The older one fell back to the per-call copy, so it clears when resumed, as base did.
    expect(await older.next()).toEqual({ done: true, value: undefined });
    expect(fake.calls.filter((call) => call === 'clearPrePassCache')).toHaveLength(2);
  });

  it('the newest stream clears when it ends, even while an older one still runs', async () => {
    const fake = fakeApi();
    const older = stream(fake.bridge, MODEL_A);
    await advanceTo(older, 'batch');

    await drain(stream(fake.bridge, MODEL_B));

    expect(fake.calls.at(-1)).toBe('clearPrePassCache');
    // The older stream then copies its own file per call, and cleans up, as base did.
    await drain(older);
    expect(fake.meshed.slice(-2)).toEqual([MODEL_A, MODEL_A]);
    expect(fake.installedFor.slice(-2)).toEqual([MODEL_A, MODEL_A]);
    expect(fake.calls.slice(-3)).toEqual(['processGeometryBatch', 'processGeometryBatch', 'clearPrePassCache']);
  });

  it('a stream that fell back clears the index its batches built, so the other stream builds its own', async () => {
    const fake = fakeApi();
    const a = stream(fake.bridge, MODEL_A);
    const b = stream(fake.bridge, MODEL_B);
    await advanceTo(a, 'batch');
    await advanceTo(b, 'batch');
    (fake.api.clearPrePassCache as () => void)();

    await drain(a);
    await drain(b);

    // Each stream's remaining batches copied its own file and ran against an index of its own.
    expect(fake.meshed.slice(-4)).toEqual([MODEL_A, MODEL_A, MODEL_B, MODEL_B]);
    expect(fake.installedFor.slice(-4)).toEqual([MODEL_A, MODEL_A, MODEL_B, MODEL_B]);
  });
});

describe('a stream never clears a load it does not own (#13914)', () => {
  it('leaves a source and pre-pass a direct caller installed after its last batch', async () => {
    // One job: the stream has no batch left to notice the change before `complete`.
    const fake = fakeApi({ totalJobs: 1 });
    const { api } = fake;
    const generator = stream(fake.bridge, MODEL_A);
    await advanceTo(generator, 'batch');

    // A direct `getApi()` caller installs model B and meshes from it.
    (api.setSourceBytes as (bytes: Uint8Array) => void)(MODEL_B);
    (api.buildPrePassOnce as (bytes: Uint8Array) => void)(MODEL_B);

    await advanceTo(generator, 'complete');
    expect(await generator.next()).toEqual({ done: true, value: undefined });
    expect(fake.calls).not.toContain('clearPrePassCache');

    (api.processGeometryBatchFromSource as () => void)();
    expect(fake.meshed.at(-1)).toBe(MODEL_B);
    expect(fake.installedFor.at(-1)).toBe(MODEL_B);
  });
});
