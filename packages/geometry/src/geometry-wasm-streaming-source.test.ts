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
 * before. Before `complete` it hands back only the file (`releaseSourceBytes`),
 * and only while the content is still its own; the pre-pass cache is cleared
 * from `finally`, exactly as before.
 *
 * The fake IfcAPI follows the Rust contract. `setSourceBytes`, a pre-pass and
 * `clearPrePassCache` each move `contentGeneration`; `releaseSourceBytes` does
 * not, and drops only the file. `clearPrePassCache` drops the file, the index
 * and the finishes but keeps the diagnostics; a pre-pass keeps the file but
 * resets the diagnostics, and so does `setSourceBytes`. A pre-pass installs an
 * index with finishes; a per-call batch with no index installed builds a bare
 * one for its own bytes without moving the generation. A `FromSource` batch
 * with no held file returns nothing rather than throwing. Each batch records
 * the model it meshed and the pre-pass state it ran against, by model letter,
 * so two copies of one model compare equal.
 */

import { describe, expect, it, vi } from 'vitest';
import { collectMeshesViaPrePass, processStreamingBytes } from './geometry-wasm-streaming.js';
import { CoordinateHandler } from './coordinate-handler.js';
import type { IfcLiteBridge } from './ifc-lite-bridge.js';
import type { StreamingGeometryEvent } from './geometry-processor-events.js';

const MODEL_A = new Uint8Array([65, 65, 65, 65, 65, 65]);
const MODEL_A_COPY = new Uint8Array(MODEL_A);
const MODEL_B = new Uint8Array([66, 66, 66, 66, 66, 66]);
const JOBS = new Uint32Array([11, 0, 2, 12, 2, 4, 13, 4, 6]);
const letter = (bytes: Uint8Array | null) => (bytes ? String.fromCharCode(bytes[0]) : null);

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
  /** `false`: a wasm build without `releaseSourceBytes`. */
  releasable?: boolean;
  totalJobs?: number;
  failOnBatch?: number;
  failPrePass?: boolean;
  failInstall?: boolean;
}

/** The IfcAPI surface the streaming path touches, recording calls and what each batch meshed against. */
function fakeApi(options: FakeOptions = {}) {
  const {
    sourceHeld = true, generation = true, releasable = true, totalJobs = 3,
    failOnBatch, failPrePass = false, failInstall = false,
  } = options;
  const calls: string[] = [];
  /** The model each batch meshed; `null` for a `FromSource` batch with no held file. */
  const meshed: (string | null)[] = [];
  /** The pre-pass state each batch ran against: `A+finishes` from a pre-pass, `A` lazily built, `null` none. */
  const installedFor: (string | null)[] = [];
  let batches = 0;
  let gen = 0;
  let held: Uint8Array | null = null;
  let installed: string | null = null;
  let diagnostics: { omittedTypeRecords?: number } | undefined;
  const run = (name: string, bytes: Uint8Array | null, lazyIndex = false) => {
    calls.push(name);
    batches += 1;
    if (batches === failOnBatch) throw new Error('batch failed');
    if (lazyIndex && installed === null) installed = letter(bytes);
    meshed.push(letter(bytes));
    installedFor.push(installed);
    return collection(bytes !== null);
  };
  const api: Record<string, unknown> = {
    buildPrePassOnce: vi.fn((bytes: Uint8Array) => {
      calls.push('buildPrePassOnce');
      gen += 1;
      if (failPrePass) throw new Error('pre-pass failed');
      installed = `${letter(bytes)}+finishes`;
      diagnostics = { omittedTypeRecords: bytes[0] === 65 ? 2 : 5 };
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
  if (releasable) api.releaseSourceBytes = vi.fn(() => { calls.push('releaseSourceBytes'); held = null; });
  const bridge = { getApi: () => api } as unknown as IfcLiteBridge;
  return { api, bridge, calls, meshed, installedFor, held: () => letter(held), installed: () => installed };
}

type Fake = ReturnType<typeof fakeApi>;

/** A batch size of 1 gives one batch per job: three for the default pre-pass. */
function stream(bridge: IfcLiteBridge, model = MODEL_A, batchSize = 1) {
  return processStreamingBytes(bridge, new CoordinateHandler(), false, model, batchSize);
}

async function drain(generator: AsyncGenerator<StreamingGeometryEvent>): Promise<StreamingGeometryEvent[]> {
  const events: StreamingGeometryEvent[] = [];
  for await (const event of generator) events.push(event);
  return events;
}

/** Stream model A, running `between` once right after its first batch event. */
async function streamWith(options: FakeOptions, between: (fake: Fake) => Promise<void> | void) {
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

/**
 * Run `schedule` on this build and on the per-call copy of the same wasm (no
 * `contentGeneration`, so the stream behaves exactly as before #13914), and
 * require every batch to mesh the same model against the same pre-pass state.
 */
async function sameAsPerCallCopy(schedule: (fake: Fake) => Promise<void>, options: FakeOptions = {}) {
  const held = fakeApi(options);
  await schedule(held);
  const copied = fakeApi({ ...options, generation: false });
  await schedule(copied);
  expect(held.meshed).toEqual(copied.meshed);
  expect(held.installedFor).toEqual(copied.installedFor);
  return held;
}

describe('processStreamingBytes hands wasm the source once (#13914)', () => {
  it('installs the source once, before the pre-pass, and meshes every batch from it', async () => {
    const { api, bridge, calls, meshed } = fakeApi();

    const events = await drain(stream(bridge));

    expect(calls).toEqual([
      'setSourceBytes', 'buildPrePassOnce',
      'processGeometryBatchFromSource', 'processGeometryBatchFromSource', 'processGeometryBatchFromSource',
      'releaseSourceBytes', 'clearPrePassCache',
    ]);
    expect(api.setSourceBytes).toHaveBeenCalledWith(MODEL_A);
    expect(meshed).toEqual(['A', 'A', 'A']);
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
    ['without releaseSourceBytes', { releasable: false }],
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

  it.each([
    ['a model with geometry jobs', 3],
    ['a model with no geometry jobs', 0],
  ])('hands back only the file before complete for %s, and clears the cache from finally', async (_name, totalJobs) => {
    const fake = fakeApi({ totalJobs });
    const generator = stream(fake.bridge);

    await advanceTo(generator, 'complete');

    // Never resumed after `complete`: the file is gone, the index and finishes stay, as before.
    expect(fake.calls.at(-1)).toBe('releaseSourceBytes');
    expect(fake.held()).toBeNull();
    expect(fake.installed()).toBe('A+finishes');
    expect(await generator.next()).toEqual({ done: true, value: undefined });
    expect(fake.calls.at(-1)).toBe('clearPrePassCache');
    expect(fake.installed()).toBeNull();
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
  const interventions: [string, (fake: Fake) => Promise<void> | void][] = [
    ['a synchronous load of another model', ({ bridge }) => { collectMeshesViaPrePass(bridge, new CoordinateHandler(), MODEL_B); }],
    ['a direct clearPrePassCache()', ({ api }) => { (api.clearPrePassCache as () => void)(); }],
    ['a direct setSourceBytes() of another model', ({ api }) => { (api.setSourceBytes as (bytes: Uint8Array) => void)(MODEL_B); }],
    ['a whole stream of another model', async ({ bridge }) => { await drain(stream(bridge, MODEL_B)); }],
  ];

  it.each(interventions)('meshes model A in every batch after %s, as the per-call copy does', async (_name, between) => {
    const held = await streamWith({}, between);
    // Base: the same wasm, but a stream that copies per call (it never reads contentGeneration).
    const copied = await streamWith({ generation: false }, between);

    // Every batch of the stream still meshed model A: none came out empty or from model B.
    expect([held.meshed[0], ...held.meshed.slice(-2)]).toEqual(['A', 'A', 'A']);
    expect(batchCount(held.events)).toBe(3);
    // Same models against the same pre-pass state, and the same diagnostics left behind.
    expect(held.meshed).toEqual(copied.meshed);
    expect(held.installedFor).toEqual(copied.installedFor);
    expect(held.diagnostics).toEqual(copied.diagnostics);
    // The first batch read the held file; the rest copied model A per call. The
    // content was no longer this stream's, so it handed nothing back early.
    expect(held.calls.slice(0, 3)).toEqual(['setSourceBytes', 'buildPrePassOnce', 'processGeometryBatchFromSource']);
    expect(held.calls.slice(-3)).toEqual(['processGeometryBatch', 'processGeometryBatch', 'clearPrePassCache']);
  });

  it('keeps the held source when nothing changed the content between batches', async () => {
    const { calls } = await streamWith({}, ({ api }) => { (api.getPipelineDiagnostics as () => unknown)(); });

    expect(calls.filter((call) => call === 'processGeometryBatch')).toHaveLength(0);
  });
});

describe('streams sharing one IfcAPI see the same pre-pass state as the per-call copy (#13914)', () => {
  it('an older stream that stops at complete leaves the newer running load installed', async () => {
    const fake = await sameAsPerCallCopy(async ({ bridge }) => {
      const older = stream(bridge, MODEL_A);
      const newer = stream(bridge, MODEL_B);
      await advanceTo(older, 'batch');
      await advanceTo(newer, 'batch');
      await advanceTo(older, 'complete');
      await drain(newer);
      await drain(older);
    });

    expect(fake.installedFor.slice(-4, -2)).toEqual(['B+finishes', 'B+finishes']);
  });

  it('the older stream rebuilds its own index after the newer one ends', async () => {
    const fake = await sameAsPerCallCopy(async ({ bridge }) => {
      const older = stream(bridge, MODEL_A);
      await advanceTo(older, 'batch');
      await drain(stream(bridge, MODEL_B));
      await drain(older);
    });

    expect(fake.installedFor.slice(-2)).toEqual(['A', 'A']);
  });

  it('after a direct clear, each stream meshes against an index of its own', async () => {
    const fake = await sameAsPerCallCopy(async ({ api, bridge }) => {
      const a = stream(bridge, MODEL_A);
      const b = stream(bridge, MODEL_B);
      await advanceTo(a, 'batch');
      await advanceTo(b, 'batch');
      (api.clearPrePassCache as () => void)();
      await drain(a);
      await drain(b);
    });

    expect(fake.installedFor.slice(-4)).toEqual(['A', 'A', 'B', 'B']);
  });

  it.each([
    ['drained after a third stream installs', 'drain', 'stream'],
    ['closed after a third stream installs', 'return', 'stream'],
    ['drained after a direct pre-pass', 'drain', 'pre-pass'],
  ] as const)('a displaced one-batch stream %s still clears, so the oldest builds its own index', async (_name, end, install) => {
    const fake = await sameAsPerCallCopy(async ({ api, bridge }) => {
      const oldest = stream(bridge, MODEL_B);
      await advanceTo(oldest, 'batch');
      const middle = stream(bridge, MODEL_A, 3);
      await advanceTo(middle, 'batch');
      if (install === 'stream') await advanceTo(stream(bridge, MODEL_A_COPY, 3), 'model-open');
      else (api.buildPrePassOnce as (bytes: Uint8Array) => void)(MODEL_A_COPY);
      if (end === 'drain') await drain(middle);
      else await middle.return(undefined);
      await drain(oldest);
    });

    expect(fake.installedFor.slice(-2)).toEqual(['B', 'B']);
  });

  it('a stream of the same model that stops at complete leaves its finishes for the other stream', async () => {
    const fake = await sameAsPerCallCopy(async ({ bridge }) => {
      const first = stream(bridge, MODEL_A);
      await advanceTo(first, 'batch');
      await advanceTo(stream(bridge, MODEL_A_COPY, 3), 'complete');
      await drain(first);
    });

    expect(fake.installedFor.slice(-2)).toEqual(['A+finishes', 'A+finishes']);
  });

  it('a stream that stops at complete leaves a source and pre-pass a direct caller installed after its last batch', async () => {
    const fake = await sameAsPerCallCopy(async ({ api, bridge }) => {
      const generator = stream(bridge, MODEL_A);
      await advanceTo(generator, 'batch');
      (api.setSourceBytes as (bytes: Uint8Array) => void)(MODEL_B);
      (api.buildPrePassOnce as (bytes: Uint8Array) => void)(MODEL_B);
      await advanceTo(generator, 'complete');
      (api.processGeometryBatchFromSource as () => void)();
    }, { totalJobs: 1 });

    expect(fake.meshed.at(-1)).toBe('B');
    expect(fake.installedFor.at(-1)).toBe('B+finishes');
    expect(fake.calls).not.toContain('releaseSourceBytes');
  });
});
