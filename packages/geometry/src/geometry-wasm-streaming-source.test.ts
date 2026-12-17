/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The main-thread streaming path hands wasm the source file once (#13914).
 *
 * `processStreamingBytes` used to pass the whole file to `processGeometryBatch`
 * on every batch (wasm-bindgen copies it per call). It now installs the file
 * once with `setSourceBytes`, runs the pre-pass over it
 * (`buildPrePassOnceFromSource`, no second copy) and meshes with
 * `processGeometryBatchFromSource` while neither `contentGeneration` nor the
 * file's `sourceToken` moved; otherwise it copies per call, as before. It hands
 * back only its own file (`releaseSourceBytes(token)`) once it stops reading it,
 * and clears the pre-pass cache from `finally`, exactly as before. A new stream
 * first hands back the file a suspended stream holds, and then both copy per call.
 *
 * The fake follows the Rust contract. `setSourceBytes`, a pre-pass and
 * `clearPrePassCache` move the generation; `setSourceBytes`, a matching release
 * and `clearPrePassCache` move the token. A pre-pass installs an index with
 * finishes and keeps the file; a per-call batch with no index builds a bare one
 * without moving anything; `clearPrePassCache` keeps the diagnostics. Batches
 * record the model meshed and the pre-pass state used, by model letter.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectMeshesViaPrePass, processStreamingBytes } from './geometry-wasm-streaming.js';
import { CoordinateHandler } from './coordinate-handler.js';
import type { IfcLiteBridge } from './ifc-lite-bridge.js';
import type { StreamingGeometryEvent } from './geometry-processor-events.js';

const MODEL_A = new Uint8Array([65, 65, 65, 65, 65, 65]);
const MODEL_A_COPY = new Uint8Array(MODEL_A);
const MODEL_B = new Uint8Array([66, 66, 66, 66, 66, 66]);
const JOBS = new Uint32Array([11, 0, 2, 12, 2, 4, 13, 4, 6]);
const letter = (bytes: Uint8Array | null) => (bytes ? String.fromCharCode(bytes[0]) : null);

const prePass = (totalJobs: number) => ({
  jobs: totalJobs ? JOBS.slice(0, totalJobs * 3) : undefined, totalJobs, unitScale: 1,
  rtcOffset: new Float64Array([0, 0, 0]), needsShift: false, voidKeys: new Uint32Array(), voidCounts: new Uint32Array(),
  voidValues: new Uint32Array(), styleIds: new Uint32Array(), styleColors: new Uint8Array(),
});

/** A collection with one GPU-parametric item, so every meshed batch yields an event. */
function collection(meshed: boolean) {
  const blob = new Uint8Array(12);
  new DataView(blob.buffer).setUint32(8, 1, true);
  return { length: 0, get: () => undefined, free: vi.fn(), ...(meshed ? { takeGpuParametric: () => blob } : {}) };
}

interface FakeOptions {
  sourceHeld?: boolean; // false: no `setSourceBytes` / `processGeometryBatchFromSource`
  generation?: boolean; // false: no `contentGeneration`, so the stream copies per call as before
  releasable?: boolean; // false: no `hasSourceBytes` / `sourceToken` / `releaseSourceBytes`
  totalJobs?: number; failOnBatch?: number; failPrePass?: boolean; failInstall?: boolean;
}

/** The IfcAPI surface the streaming path touches, recording calls and what each batch meshed against. */
function fakeApi(options: FakeOptions = {}) {
  const { sourceHeld = true, generation = true, releasable = true, totalJobs = 3, failOnBatch, failPrePass, failInstall } = options;
  const calls: string[] = [];
  const meshed: (string | null)[] = []; // `null`: a FromSource batch with no held file
  const installedFor: (string | null)[] = []; // `A+finishes` from a pre-pass, `A` built lazily
  let batches = 0;
  let gen = 0;
  let token = 0;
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
  const preparePass = (name: string, bytes: Uint8Array | null) => {
    calls.push(name);
    gen += 1;
    if (failPrePass) throw new Error('pre-pass failed');
    installed = `${letter(bytes)}+finishes`;
    diagnostics = { omittedTypeRecords: bytes?.[0] === 65 ? 2 : 5 };
    return prePass(totalJobs);
  };
  const api: Record<string, unknown> = {
    getMemory: () => ({ buffer: { byteLength: 0 } }),
    buildPrePassOnce: vi.fn((bytes: Uint8Array) => preparePass('buildPrePassOnce', bytes)),
    getPipelineDiagnostics: () => diagnostics,
    processGeometryBatch: vi.fn((bytes: Uint8Array, ..._args: unknown[]) => run('processGeometryBatch', bytes, true)),
    clearPrePassCache: vi.fn(() => { calls.push('clearPrePassCache'); gen += 1; token += 1; held = null; installed = null; }),
  };
  if (sourceHeld) {
    api.setSourceBytes = vi.fn((bytes: Uint8Array) => {
      calls.push('setSourceBytes');
      gen += 1;
      token += 1;
      held = bytes;
      diagnostics = undefined;
      if (failInstall) throw new Error('install failed'); // after the file landed
    });
    api.buildPrePassOnceFromSource = () => preparePass('buildPrePassOnceFromSource', held);
    api.processGeometryBatchFromSource = vi.fn((..._args: unknown[]) => run('processGeometryBatchFromSource', held));
  }
  if (generation) api.contentGeneration = () => gen;
  if (releasable) {
    api.hasSourceBytes = () => held !== null;
    api.sourceToken = () => token;
    api.releaseSourceBytes = (owned: number) => {
      calls.push('releaseSourceBytes');
      if (owned === token) { token += 1; held = null; }
    };
  }
  const bridge = { getApi: () => api } as unknown as IfcLiteBridge;
  return { api, bridge, calls, meshed, installedFor, held: () => letter(held), installed: () => installed };
}

type Fake = ReturnType<typeof fakeApi>;
const call = (fake: Fake, name: string, ...args: unknown[]) => (fake.api[name] as (...a: unknown[]) => unknown)(...args);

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
  return { ...fake, events, diagnostics: call(fake, 'getPipelineDiagnostics') };
}

// A stream a test left suspended would keep holding into the next test; the next stream hands its file back.
afterEach(async () => { await drain(stream(fakeApi({ sourceHeld: false }).bridge)); });

const batchCount = (events: StreamingGeometryEvent[]) => events.filter((event) => event.type === 'batch').length;

async function advanceTo(generator: AsyncGenerator<StreamingGeometryEvent>, type: StreamingGeometryEvent['type']) {
  let result = await generator.next();
  while (!result.done && result.value.type !== type) result = await generator.next();
  return result;
}

/** Run `schedule` here and on the per-call copy (no `contentGeneration`: base behaviour); every batch must match. */
async function sameAsPerCallCopy(schedule: (fake: Fake) => Promise<void>, options: FakeOptions = {}) {
  const held = fakeApi(options);
  await schedule(held);
  const copied = fakeApi({ ...options, generation: false });
  await schedule(copied);
  expect(held.meshed).toEqual(copied.meshed);
  expect(held.installedFor).toEqual(copied.installedFor);
  return { held, copied };
}

describe('processStreamingBytes hands wasm the source once (#13914)', () => {
  it('installs the source once, before the pre-pass, and meshes every batch from it', async () => {
    const { api, bridge, calls, meshed } = fakeApi();
    const events = await drain(stream(bridge));
    expect(calls).toEqual(['setSourceBytes', 'buildPrePassOnceFromSource', ...Array(3).fill('processGeometryBatchFromSource'),
      'releaseSourceBytes', 'clearPrePassCache']);
    expect(api.setSourceBytes).toHaveBeenCalledWith(MODEL_A);
    expect(api.buildPrePassOnce).not.toHaveBeenCalled(); // the pre-pass read the held file: no second copy
    expect(meshed).toEqual(['A', 'A', 'A']);
    const fromSource = api.processGeometryBatchFromSource as ReturnType<typeof vi.fn>;
    expect(fromSource.mock.calls.map((args) => Array.from(args[0] as Uint32Array))).toEqual([[11, 0, 2], [12, 2, 4], [13, 4, 6]]);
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
    ['a wasm build without the source setter', { sourceHeld: false }, MODEL_A],
    ['a wasm build without contentGeneration', { generation: false }, MODEL_A],
    ['a wasm build without the source token', { releasable: false }, MODEL_A],
  ])('keeps the per-call copy on %s', async (_name, options: FakeOptions, model) => {
    const { bridge, calls, meshed } = fakeApi(options);
    await drain(stream(bridge, model));
    expect(calls).toEqual(['buildPrePassOnce', ...Array(3).fill('processGeometryBatch'), 'clearPrePassCache']);
    expect(meshed).toEqual(['A', 'A', 'A']);
  });

  it('keeps the pre-pass diagnostics on the event and on the IfcAPI after the load', async () => {
    const { api, bridge } = fakeApi();
    const events = await drain(stream(bridge));
    expect(events.find((event) => event.type === 'complete')).toMatchObject({ omittedTypeRecords: 2 });
    expect((api.getPipelineDiagnostics as () => unknown)()).toEqual({ omittedTypeRecords: 2 });
  });

  it.each([3, 0])('hands back only the file before complete with %i jobs, and clears the cache from finally', async (totalJobs) => {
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
    ['the pre-pass throws', { failPrePass: true }, 'pre-pass failed', ['setSourceBytes', 'buildPrePassOnceFromSource', 'clearPrePassCache']],
    ['a batch throws', { failOnBatch: 2 }, 'batch failed', [
      'setSourceBytes', 'buildPrePassOnceFromSource', 'processGeometryBatchFromSource', 'processGeometryBatchFromSource', 'clearPrePassCache',
    ]],
  ])('drops the held source when %s', async (_name, options: FakeOptions, message, expected) => {
    const fake = fakeApi(options);
    await expect(drain(stream(fake.bridge))).rejects.toThrow(message);
    expect(fake.calls).toEqual(expected);
    expect(fake.held()).toBeNull();
    const next = fakeApi();
    await drain(stream(next.bridge));
    expect(next.calls[0]).toBe('setSourceBytes'); // the failed stream no longer counts as holding
  });

  it('drops the held source when the consumer stops reading', async () => {
    const { bridge, calls } = fakeApi();
    for await (const event of stream(bridge)) {
      if (event.type === 'batch') break; // calls generator.return()
    }
    expect(calls).toEqual(['setSourceBytes', 'buildPrePassOnceFromSource', 'processGeometryBatchFromSource', 'clearPrePassCache']);
  });
});

describe('content changed under a held source falls back to the per-call copy (#13914)', () => {
  /** Each intervention runs after the stream's first batch, on the stream's own IfcAPI. */
  const interventions: [string, (fake: Fake) => Promise<void> | void][] = [
    ['a synchronous load of another model', ({ bridge }) => { collectMeshesViaPrePass(bridge, new CoordinateHandler(), MODEL_B); }],
    ['a direct clearPrePassCache()', (fake) => { call(fake, 'clearPrePassCache'); }],
    ['a direct setSourceBytes() of another model', (fake) => { call(fake, 'setSourceBytes', MODEL_B); }],
    ['a direct releaseSourceBytes()', (fake) => { call(fake, 'releaseSourceBytes', call(fake, 'sourceToken')); }],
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
    // The first batch read the held file; the rest copied model A per call.
    expect(held.calls.slice(0, 3)).toEqual(['setSourceBytes', 'buildPrePassOnceFromSource', 'processGeometryBatchFromSource']);
    expect(held.calls.slice(-3)).toEqual(['processGeometryBatch', 'processGeometryBatch', 'clearPrePassCache']);
  });

  it('keeps the held source when nothing changed the content between batches', async () => {
    const { calls } = await streamWith({}, (fake) => { call(fake, 'getPipelineDiagnostics'); });
    expect(calls.filter((name) => name === 'processGeometryBatch')).toHaveLength(0);
  });

  it('hands back its own file at the fallback after a direct pre-pass, so complete holds nothing', async () => {
    const fake = fakeApi();
    const generator = stream(fake.bridge);
    await advanceTo(generator, 'batch');
    call(fake, 'buildPrePassOnce', MODEL_A_COPY); // keeps the file, moves the generation
    await advanceTo(generator, 'complete');
    expect(fake.held()).toBeNull();
    expect(fake.meshed).toEqual(['A', 'A', 'A']);
  });
});

describe('streams sharing one IfcAPI see the same pre-pass state as the per-call copy (#13914)', () => {
  it('an older stream that stops at complete leaves the newer running load installed', async () => {
    const { held } = await sameAsPerCallCopy(async ({ bridge }) => {
      const older = stream(bridge, MODEL_A);
      const newer = stream(bridge, MODEL_B);
      await advanceTo(older, 'batch');
      await advanceTo(newer, 'batch');
      await advanceTo(older, 'complete');
      await drain(newer);
      await drain(older);
    });
    expect(held.installedFor.slice(-4, -2)).toEqual(['B+finishes', 'B+finishes']);
  });

  it.each([
    ['the newer stream ends while the older one runs', 'A', false],
    ['the older stream is drained while the newer one is paused', 'B', true],
  ] as const)('%s: the other one rebuilds its own index, as before', async (_name, rest, olderFirst) => {
    const { held } = await sameAsPerCallCopy(async ({ bridge }) => {
      const older = stream(bridge, MODEL_A);
      await advanceTo(older, 'batch');
      const newer = stream(bridge, MODEL_B);
      await advanceTo(newer, 'batch');
      await drain(olderFirst ? older : newer);
      await drain(olderFirst ? newer : older);
    });
    expect(held.installedFor.slice(-2)).toEqual([rest, rest]);
  });

  it('after a direct clear, each stream meshes against an index of its own', async () => {
    const { held } = await sameAsPerCallCopy(async (fake) => {
      const a = stream(fake.bridge, MODEL_A);
      const b = stream(fake.bridge, MODEL_B);
      await advanceTo(a, 'batch');
      await advanceTo(b, 'batch');
      call(fake, 'clearPrePassCache');
      await drain(a);
      await drain(b);
    });
    expect(held.installedFor.slice(-4)).toEqual(['A', 'A', 'B', 'B']);
  });

  it.each([
    ['drained after a third stream installs', 'drain', 'stream'],
    ['closed after a third stream installs', 'return', 'stream'],
    ['drained after a direct pre-pass', 'drain', 'pre-pass'],
  ] as const)('a displaced one-batch stream %s still clears, so the oldest builds its own index', async (_name, end, install) => {
    const { held } = await sameAsPerCallCopy(async (fake) => {
      const oldest = stream(fake.bridge, MODEL_B);
      await advanceTo(oldest, 'batch');
      const middle = stream(fake.bridge, MODEL_A, 3);
      await advanceTo(middle, 'batch');
      if (install === 'stream') await advanceTo(stream(fake.bridge, MODEL_A_COPY, 3), 'model-open');
      else call(fake, 'buildPrePassOnce', MODEL_A_COPY);
      if (end === 'drain') await drain(middle);
      else await middle.return(undefined);
      await drain(oldest);
    });
    expect(held.installedFor.slice(-2)).toEqual(['B', 'B']);
  });

  it('a stream of the same model that stops at complete leaves its finishes for the other stream', async () => {
    const { held } = await sameAsPerCallCopy(async ({ bridge }) => {
      const first = stream(bridge, MODEL_A);
      await advanceTo(first, 'batch');
      await advanceTo(stream(bridge, MODEL_A_COPY, 3), 'complete');
      await drain(first);
    });
    expect(held.installedFor.slice(-2)).toEqual(['A+finishes', 'A+finishes']);
  });
});

describe('a direct caller keeps the file it installed (#13914)', () => {
  it.each([
    ['after the stream\'s last batch', 'after'],
    ['before the stream starts', 'before'],
  ] as const)('a file installed %s survives the stream reaching complete', async (_name, when) => {
    const install = (fake: Fake) => { call(fake, 'setSourceBytes', MODEL_B); call(fake, 'buildPrePassOnce', MODEL_B); };
    const { held, copied } = await sameAsPerCallCopy(async (fake) => {
      if (when === 'before') install(fake);
      const generator = stream(fake.bridge, MODEL_A);
      await advanceTo(generator, 'batch');
      if (when === 'after') install(fake);
      await advanceTo(generator, 'complete');
      call(fake, 'processGeometryBatchFromSource');
    }, { totalJobs: 1 });
    expect(held.meshed.at(-1)).toBe('B');
    expect(held.held()).toBe(copied.held());
    expect(held.calls.filter((name) => name === 'setSourceBytes')).toHaveLength(when === 'before' ? 1 : 2);
  });
});

describe('a new stream hands back the file a suspended stream holds before it marshals its own (#13914)', () => {
  it.each([['the same IfcAPI', true], ['another IfcAPI on the same wasm heap', false]] as const)(
    'on %s: the older stream drops its file first, then both copy per call', async (_name, shared) => {
      const a = fakeApi();
      const b = shared ? a : fakeApi();
      const older = stream(a.bridge, MODEL_A);
      await advanceTo(older, 'batch');
      const heldAtMarshal: (string | null)[] = [];
      const copyIn = b.api.buildPrePassOnce as (bytes: Uint8Array) => unknown;
      b.api.buildPrePassOnce = (bytes: Uint8Array) => { heldAtMarshal.push(a.held()); return copyIn(bytes); };
      await drain(stream(b.bridge, MODEL_B));
      await drain(older);
      expect(heldAtMarshal).toEqual([null]); // only one copy of a file in wasm at a time, as before
      expect(a.calls.filter((name) => name.endsWith('FromSource'))).toEqual(['buildPrePassOnceFromSource', 'processGeometryBatchFromSource']);
      expect(b.calls.filter((name) => name === 'setSourceBytes')).toHaveLength(shared ? 1 : 0);
      expect(shared ? a.meshed : [...a.meshed, ...b.meshed]).toEqual(shared ? ['A', 'B', 'B', 'B', 'A', 'A'] : ['A', 'A', 'A', 'B', 'B', 'B']);
    });
});
