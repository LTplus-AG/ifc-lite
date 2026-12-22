/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Pool wiring for file-backed loads (#14355): source hand-off on acceptance or refusal, and hung-worker replay order. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoordinateHandler } from './coordinate-handler.js';
import { processParallel } from './geometry-parallel.js';
import { SparsePool } from './geometry-parallel-sparse.js';
import { startHungJobMonitor } from './hung-job-recovery.js';
import { FILE_SHARD_BLOCK_SIZE } from './shard-file-ranges.js';

vi.mock('./hung-job-recovery.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./hung-job-recovery.js')>();
  return { ...original, startHungJobMonitor: vi.fn(original.startHungJobMonitor) };
});

// The pool ignores messages after an abort, which would hide a source that is still held. The abort test
// switches that guard off for the pre-pass, leaving only whether the abort itself dropped the source.
const abortGuard = vi.hoisted(() => ({ off: false }));
vi.mock('./pool-prepass.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./pool-prepass.js')>();
  return {
    installPoolPrepass: (host: Parameters<typeof original.installPoolPrepass>[0]) =>
      original.installPoolPrepass(abortGuard.off ? { ...host, isAborted: () => false } : host),
  };
});

interface PoolMessage { type: string; [k: string]: unknown }

interface PoolWorker {
  received: PoolMessage[];
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  terminate: ReturnType<typeof vi.fn>;
  postMessage(message: PoolMessage): void;
  reply(data: unknown): void;
}

/** 10 MiB clears the shard-scan minimum; the marked byte tells real source bytes from a zeroed stand-in. */
const SOURCE_BYTES = new Uint8Array(10 * 1024 * 1024);
SOURCE_BYTES[0] = 0x23;

/** Fake pool whose file shards carry verbatim blocks of {@link SOURCE_BYTES}, so range reads return real bytes. */
function installOocWorkers(onMessage: (worker: PoolWorker, message: PoolMessage) => void): PoolWorker[] {
  const created: PoolWorker[] = [];
  vi.stubGlobal('Worker', vi.fn().mockImplementation(function () {
    const worker: PoolWorker = {
      received: [], onmessage: null, onerror: null, terminate: vi.fn(),
      reply: (data) => worker.onmessage?.({ data }),
      postMessage(message) {
        worker.received.push(message);
        if (message.type === 'scan-file-shard') queueMicrotask(() => worker.reply(shardResult(message)));
        else onMessage(worker, message);
      },
    };
    created.push(worker);
    return worker;
  }));
  return created;
}

function shardResult(message: PoolMessage) {
  const first = message.shardIndex === 0;
  const start = message.rangeStart as number, end = message.rangeEnd as number;
  const blocks = Math.ceil((end - start) / FILE_SHARD_BLOCK_SIZE);
  return {
    type: 'shard-result', shardIndex: message.shardIndex,
    ids: Uint32Array.of(first ? 2 : 1), starts: Uint32Array.of(start), lengths: Uint32Array.of(4),
    classes: Uint8Array.of(2), handoff: first ? end : -1,
    typeIndices: Uint16Array.of(0), typeStrings: ['IFCPROJECT'],
    compressedBlocks: SOURCE_BYTES.slice(start, end),
    blockSizes: Uint32Array.from({ length: blocks }, (_, i) => Math.min(FILE_SHARD_BLOCK_SIZE, end - start - i * FILE_SHARD_BLOCK_SIZE)),
    storedMask: new Uint8Array(blocks).fill(1), sha256ChunkHexes: ['aa'],
  };
}

function emitPrepass(worker: PoolWorker, event: Record<string, unknown>): void {
  worker.reply({ type: 'prepass-stream', event });
}

const META = { type: 'meta', unitScale: 1, rtcOffset: new Float64Array(3), needsShift: false };
const STYLES = {
  type: 'styles', styleIds: new Uint32Array(0), styleColors: new Uint8Array(0),
  voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0),
};

function sparseFacts(unsupported?: string) {
  return {
    type: 'sparse-facts', ...(unsupported ? { unsupported } : {}),
    preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0),
  };
}

/** The worker that received `type`, once one has. */
async function workerWith(created: PoolWorker[], type: string): Promise<PoolWorker> {
  return vi.waitFor(() => {
    const worker = created.find((w) => w.received.some((m) => m.type === type));
    if (!worker) throw new Error(`no worker received ${type}`);
    return worker;
  }, { timeout: 5_000, interval: 5 });
}

// Assert on call counts and identity below: a failing matcher would print the 10 MiB source for minutes.
const load = (file: File, options: Parameters<typeof processParallel>[4] = {}) =>
  processParallel(new Uint8Array(0), new CoordinateHandler(), undefined, undefined, {
    file, outOfCore: true, workerCountOverride: 2, globalInstancing: false, ...options,
  });

async function drain(gen: ReturnType<typeof processParallel>): Promise<string[]> {
  const types: string[] = [];
  for await (const event of gen) types.push(event.type);
  return types;
}

const completeOnStreamEnd = (worker: PoolWorker, message: { type: string }) => {
  if (message.type === 'stream-end') queueMicrotask(() => worker.reply({ type: 'complete' }));
};

beforeEach(() => {
  vi.mocked(startHungJobMonitor).mockClear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  abortGuard.off = false;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (globalThis as { __IFC_LITE_OOC_STATS__?: unknown }).__IFC_LITE_OOC_STATS__;
});

describe('file-backed source hand-off', () => {
  it('holds the compressed source until the sparse pre-pass accepts it, then delivers it once', async () => {
    const created = installOocWorkers(completeOnStreamEnd);
    const onBlockedSource = vi.fn();
    const done = drain(load(new File([SOURCE_BYTES], 'accept.ifc'), { onBlockedSource }));

    const prepass = await workerWith(created, 'prepass-streaming-sparse');
    expect(onBlockedSource.mock.calls.length).toBe(0);

    emitPrepass(prepass, META);
    emitPrepass(prepass, sparseFacts());
    expect(onBlockedSource.mock.calls.length).toBe(1);
    const launched = prepass.received.find((m) => m.type === 'prepass-streaming-sparse');
    expect(onBlockedSource.mock.calls[0][0] === launched?.source).toBe(true);

    emitPrepass(prepass, STYLES);
    emitPrepass(prepass, { type: 'complete', totalJobs: 0 });
    expect((await done).at(-1)).toBe('complete');
    expect(onBlockedSource.mock.calls.length).toBe(1);
  });

  it('on refusal, releases every reference to the compressed source before reading the fallback buffer', async () => {
    const created = installOocWorkers(completeOnStreamEnd);
    const onBlockedSource = vi.fn();
    const clearSource = vi.spyOn(SparsePool.prototype, 'clearSource');
    const file = new File([SOURCE_BYTES], 'refuse.ifc');
    let releaseRead = () => {};
    const readFile = vi.spyOn(file, 'slice').mockImplementation(() => ({
      arrayBuffer: () => new Promise((resolve) => { releaseRead = () => resolve(SOURCE_BYTES.slice().buffer); }),
    }) as unknown as Blob);
    const done = drain(load(file, { onBlockedSource, hungJobTimeoutMs: 60_000 }));

    const prepass = await workerWith(created, 'prepass-streaming-sparse');
    const readJobRange = vi.mocked(startHungJobMonitor).mock.calls[0][0].readJobRange!;
    expect(Array.from(readJobRange(0, 1))).toEqual([0x23]); // served from the compressed blocks

    emitPrepass(prepass, sparseFacts('fixture refusal'));
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(clearSource).toHaveBeenCalledTimes(1);
    expect(clearSource.mock.invocationCallOrder[0]).toBeLessThan(readFile.mock.invocationCallOrder[0]);
    expect(readJobRange(0, 1)).toHaveLength(0); // the read source is gone while the fallback is pending

    releaseRead();
    await workerWith(created, 'prepass-streaming');
    expect(Array.from(readJobRange(0, 1))).toEqual([0x23]); // served from the fallback buffer
    // A later acceptance must not resurrect the refused source.
    emitPrepass(prepass, sparseFacts());
    expect(onBlockedSource.mock.calls.map(([source]) => source instanceof SharedArrayBuffer)).toEqual([true]);

    emitPrepass(prepass, META);
    emitPrepass(prepass, { type: 'entity-index', ids: Uint32Array.of(1), starts: Uint32Array.of(0), lengths: Uint32Array.of(4) });
    emitPrepass(prepass, STYLES);
    emitPrepass(prepass, { type: 'complete', totalJobs: 0 });
    expect((await done).at(-1)).toBe('complete');
  });

  it('drops the held compressed source when the load is aborted', async () => {
    abortGuard.off = true;
    const created = installOocWorkers(() => {});
    const controller = new AbortController();
    const onBlockedSource = vi.fn();
    const done = drain(load(new File([SOURCE_BYTES], 'abort.ifc'), { signal: controller.signal, onBlockedSource }));

    const prepass = await workerWith(created, 'prepass-streaming-sparse');
    controller.abort();
    emitPrepass(prepass, sparseFacts());
    await done;
    expect(onBlockedSource.mock.calls.length).toBe(0);
  });
});

describe('hung-worker recovery on a sparse pool', () => {
  it('replays at most two slices at a time and ends the replacement only after its last slice', async () => {
    // A worker with jobs completes only when the test says so.
    const created = installOocWorkers((worker, message) => {
      if (!worker.received.some((m) => m.type === 'stream-chunk')) completeOnStreamEnd(worker, message);
    });
    const done = drain(load(new File([SOURCE_BYTES], 'hang.ifc'), { hungJobTimeoutMs: 40 }));

    const prepass = await workerWith(created, 'prepass-streaming-sparse');
    emitPrepass(prepass, META);
    emitPrepass(prepass, sparseFacts());
    emitPrepass(prepass, STYLES);
    // One affinity key: both 512-job slices go to one worker, which leaves nothing queued, so the stream ends.
    const jobs = new Uint32Array(1024 * 3);
    for (let i = 0; i < 1024; i++) jobs.set([i + 1, 0, 4], i * 3);
    emitPrepass(prepass, { type: 'jobs', jobs, affinity: new Uint32Array(1024).fill(7) });
    emitPrepass(prepass, { type: 'complete', totalJobs: 1024 });

    const chunksOf = (w: PoolWorker) => w.received.filter((m) => m.type === 'stream-chunk');
    const summary = (w: PoolWorker) => chunksOf(w).map((m) => [(m.jobsFlat as Uint32Array)[0], (m.jobsFlat as Uint32Array).length / 3, m.maxBatchJobs]);
    const hung = await workerWith(created, 'stream-chunk');
    expect(summary(hung)).toEqual([[1, 512, undefined], [513, 512, undefined]]);
    expect(hung.received.at(-1)?.type).toBe('stream-end');

    // It goes silent inside its first 32-job call, so its work replays as 32 + 480 + 512 jobs.
    const before = created.length;
    hung.reply({ type: 'progress', processedJobs: 0, totalJobs: 512, seq: chunksOf(hung)[0].seq, callJobs: 32 });
    const replacement = await vi.waitFor(() => {
      if (created.length === before) throw new Error('not replaced yet');
      return created[before];
    }, { timeout: 5_000, interval: 5 });

    expect(summary(replacement)).toEqual([[1, 32, 1], [33, 480, undefined]]);
    expect(replacement.received.map((m) => m.type)).not.toContain('stream-end');

    replacement.reply({ type: 'slice-done', seq: chunksOf(replacement)[0].seq });
    expect(summary(replacement).slice(2)).toEqual([[513, 512, undefined]]);
    expect(replacement.received.slice(-2).map((m) => m.type)).toEqual(['stream-chunk', 'stream-end']);
    expect(replacement.received.filter((m) => m.type === 'stream-end')).toHaveLength(1);
    replacement.reply({ type: 'complete' });
    expect((await done).at(-1)).toBe('complete');
  });
});
