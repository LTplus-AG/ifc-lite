/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoordinateHandler } from './coordinate-handler.js';
import { processParallel } from './geometry-parallel.js';

interface WorkerMsg {
  type: string;
  [k: string]: unknown;
}

function makeJobs(count: number, idBase = 1): Uint32Array {
  const out = new Uint32Array(count * 3);
  for (let i = 0; i < count; i++) {
    out[i * 3] = idBase + i;
    out[i * 3 + 1] = i * 16;
    out[i * 3 + 2] = i * 16 + 12;
  }
  return out;
}

interface MockWorkerRecord {
  index: number;
  received: WorkerMsg[];
  inFlight: number;
  maxInFlight: number;
  pendingSlices: number[];
  done: () => void;
  finishOneSlice: () => boolean;
}

function installWholeFilePool(script: {
  chunks: Array<{ jobs: Uint32Array; affinity?: Uint32Array }>;
  /** Worker indices that hold their first slice until released manually. */
  stallWorker?: number;
  unitRefused?: boolean;
  projectUnits?: import('./project-unit-batches.js').ProjectUnitColumns;
  /** Keep first wave in flight on worker 0 until chunk 2 arrives. */
  holdFirstWave?: boolean;
}) {
  const records: MockWorkerRecord[] = [];
  let created = 0;
  let releaseStalled: (() => void) | null = null;

  vi.stubGlobal('Worker', vi.fn().mockImplementation(function () {
    const index = created++;
    let onmessage: ((e: { data: unknown }) => void) | null = null;
    let endReceived = false;
    const rec: MockWorkerRecord = {
      index,
      received: [],
      inFlight: 0,
      maxInFlight: 0,
      pendingSlices: [],
      done: () => { onmessage?.({ data: { type: 'complete', totalMeshes: 0 } }); },
      finishOneSlice: () => {
        const seq = rec.pendingSlices.shift();
        if (seq === undefined) return false;
        rec.inFlight--;
        onmessage?.({ data: { type: 'slice-done', seq } });
        if (endReceived && rec.pendingSlices.length === 0) queueMicrotask(() => rec.done());
        return true;
      },
    };
    records.push(rec);

    const worker = {
      get onmessage() { return onmessage; },
      set onmessage(fn: ((e: { data: unknown }) => void) | null) { onmessage = fn; },
      onerror: null as ((e: unknown) => void) | null,
      terminate: vi.fn(),
      postMessage(msg: WorkerMsg) {
        rec.received.push(msg);
        const reply = (data: unknown) => onmessage?.({ data });
        if (msg.type === 'prepass-streaming') {
          queueMicrotask(() => {
            const emit = (event: Record<string, unknown>) => reply({ type: 'prepass-stream', event });
            emit({ type: 'meta', unitScale: script.unitRefused ? NaN : 1, unitRefused: script.unitRefused,
              rtcOffset: new Float64Array(3), needsShift: false });
            emit({ type: 'entity-index', ids: Uint32Array.of(1), starts: Uint32Array.of(0), lengths: Uint32Array.of(12) });
            emit({
              type: 'styles',
              styleIds: new Uint32Array(0), styleColors: new Uint8Array(0),
              voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0),
            });
            if (script.projectUnits) emit({ type: 'project-units', ...script.projectUnits });
            let totalJobs = 0;
            for (const c of script.chunks) {
              totalJobs += Math.floor(c.jobs.length / 3);
              emit(c.affinity ? { type: 'jobs', jobs: c.jobs, affinity: c.affinity } : { type: 'jobs', jobs: c.jobs });
            }
            emit({ type: 'complete', totalJobs });
          });
          return;
        }
        if (msg.type === 'stream-chunk') {
          rec.inFlight++;
          rec.maxInFlight = Math.max(rec.maxInFlight, rec.inFlight);
          const seq = msg.seq as number;
          rec.pendingSlices.push(seq);
          if (script.stallWorker === index && rec.received.filter((m) => m.type === 'stream-chunk').length === 1) {
            releaseStalled = () => {
              while (rec.finishOneSlice()) { /* drain stalled worker */ }
            };
            return;
          }
          if (script.holdFirstWave && index === 0 && rec.received.filter((m) => m.type === 'stream-chunk').length === 1) {
            queueMicrotask(() => { rec.finishOneSlice(); });
            return;
          }
          queueMicrotask(() => {
            // While worker 0 is stalled, fast workers complete immediately and steal pending slices.
            if (script.stallWorker === index && releaseStalled) return;
            rec.finishOneSlice();
            // Once fast worker has drained everything queued for it, release the stalled worker so the load completes.
            if (script.stallWorker !== undefined && index !== script.stallWorker && releaseStalled) {
              queueMicrotask(() => {
                const fastStillBusy = records.slice(0, 2).some((r) => r.index !== script.stallWorker && r.pendingSlices.length > 0);
                if (!fastStillBusy && releaseStalled) {
                  const fn = releaseStalled;
                  releaseStalled = null;
                  fn();
                }
              });
            }
          });
          return;
        }
        if (msg.type === 'stream-end') {
          endReceived = true;
          if (rec.pendingSlices.length === 0) queueMicrotask(() => rec.done());
        }
      },
    };
    return worker;
  }));

  return records;
}

function collectJobIds(record: MockWorkerRecord): number[] {
  const out: number[] = [];
  for (const m of record.received) {
    if (m.type !== 'stream-chunk') continue;
    const flat = m.jobsFlat as Uint32Array;
    for (let i = 0; i < flat.length; i += 3) out.push(flat[i]);
  }
  return out;
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('whole-file multi-worker demand-driven work queue', () => {
  it('keeps a whole-file unit refusal after rtcOffset with no job chunks (#7678, #16104)', async () => {
    installWholeFilePool({ chunks: [], unitRefused: true });
    const sab = new SharedArrayBuffer(64 * 1024);
    const events = [];
    for await (const event of processParallel(new Uint8Array(sab), new CoordinateHandler(), undefined, sab,
      { workerCountOverride: 2, outOfCore: false })) events.push(event.type);
    expect(events).toEqual(['start', 'model-open', 'rtcOffset', 'unitRefused', 'complete']);
  });

  it('waits for the project units before treating a refused first project as a whole-file refusal (#16104)', async () => {
    installWholeFilePool({
      chunks: [], unitRefused: true,
      projectUnits: {
        jobIds: new Uint32Array(), jobClasses: new Uint32Array(),
        lengthScales: Float64Array.of(NaN, 1), planeAngles: Float64Array.of(1, 1),
      },
    });
    const sab = new SharedArrayBuffer(64 * 1024);
    for await (const event of processParallel(new Uint8Array(sab), new CoordinateHandler(), undefined, sab,
      { workerCountOverride: 2, outOfCore: false })) expect(event.type).not.toBe('unitRefused');
    expect(vi.mocked(console.warn).mock.calls.map(String).filter(line => /length unit/i.test(line))).toEqual([]);
  });

  it.each([0, 1])('skips no products for an unscheduled unit class with %i valid jobs (#16104)', async count => {
    installWholeFilePool({
      chunks: count ? [{ jobs: makeJobs(count, 10) }] : [],
      projectUnits: {
        jobIds: Uint32Array.of(11), jobClasses: Uint32Array.of(1),
        lengthScales: Float64Array.of(1, NaN), planeAngles: Float64Array.of(1, 1),
      },
    });
    const sab = new SharedArrayBuffer(64 * 1024);
    for await (const event of processParallel(new Uint8Array(sab), new CoordinateHandler(), undefined, sab,
      { workerCountOverride: 2, outOfCore: false })) expect(event.type).not.toBe('unitRefused');
    expect(vi.mocked(console.warn).mock.calls.map(String).filter(line => /length unit/i.test(line))).toEqual([]);
  });

  it('reports one partial length unit refusal over multiple job chunks (#16104)', async () => {
    installWholeFilePool({
      chunks: [{ jobs: makeJobs(2, 10) }, { jobs: makeJobs(2, 20) }],
      projectUnits: {
        jobIds: Uint32Array.of(11, 21), jobClasses: Uint32Array.of(1, 1),
        lengthScales: Float64Array.of(1, NaN), planeAngles: Float64Array.of(1, 1),
      },
    });
    const sab = new SharedArrayBuffer(64 * 1024);
    const events = [];
    for await (const event of processParallel(new Uint8Array(sab), new CoordinateHandler(), undefined, sab,
      { workerCountOverride: 2, outOfCore: false })) {
      events.push(event.type);
      if (event.type === 'unitRefused') expect(event.partial).toBe(true);
    }
    expect(events.filter(type => type === 'unitRefused')).toHaveLength(1);
    expect(events).toContain('complete');
    expect(vi.mocked(console.warn).mock.calls.map(String).filter(line => /length unit/i.test(line)))
      .toEqual([expect.stringMatching(/2 products.*#11.*#21/)]);
  });

  it('lets fast workers steal unique-job slices around a slow straggler while capping in-flight slices at <=2', async () => {
    const total = 4096;
    const jobs = makeJobs(total, 1);
    // Unique affinity key per job (matches Rust routing_key fallback to expressId).
    const affinity = Uint32Array.from({ length: total }, (_, i) => i + 1);
    const records = installWholeFilePool({ chunks: [{ jobs, affinity }], stallWorker: 0 });
    const sab = new SharedArrayBuffer(64 * 1024);

    for await (const _e of processParallel(new Uint8Array(sab), new CoordinateHandler(), undefined, sab, {
      workerCountOverride: 2,
      outOfCore: false,
    })) { /* drain */ }

    const [w0, w1] = records;
    const w0Jobs = collectJobIds(w0);
    const w1Jobs = collectJobIds(w1);

    // Worker 0 was stalled on its first slice: it must keep <= 2 in flight and NOT get half the model statically.
    expect(w0.maxInFlight).toBeLessThanOrEqual(2);
    expect(w1.maxInFlight).toBeLessThanOrEqual(2);
    expect(w0Jobs.length).toBeLessThan(total / 2);
    expect(w1Jobs.length).toBeGreaterThan(total / 2);

    // Every job delivered exactly once across the pool.
    const combined = [...w0Jobs, ...w1Jobs];
    expect(combined).toHaveLength(total);
    expect(new Set(combined).size).toBe(total);
  });

  it('keeps repeated affinity keys sticky on one worker while unique jobs flow through the shared work queue', async () => {
    const total = 3000;
    const jobs = makeJobs(total, 1);
    const affinity = new Uint32Array(total);
    // 600 repeated jobs across 3 mapped keys (777, 888, 999); remaining 2,400 jobs are unique.
    for (let i = 0; i < total; i++) {
      if (i < 200) affinity[i] = 777;
      else if (i < 400) affinity[i] = 888;
      else if (i < 600) affinity[i] = 999;
      else affinity[i] = 10_000 + i;
    }
    const records = installWholeFilePool({ chunks: [{ jobs, affinity }], stallWorker: 0 });
    const sab = new SharedArrayBuffer(64 * 1024);

    for await (const _e of processParallel(new Uint8Array(sab), new CoordinateHandler(), undefined, sab, {
      workerCountOverride: 2,
      outOfCore: false,
    })) { /* drain */ }

    const [w0, w1] = records;
    const w0Set = new Set(collectJobIds(w0));
    const w1Set = new Set(collectJobIds(w1));

    // Each repeated key (jobs 1..200, 201..400, 401..600) must stay sticky on one worker.
    for (const [start, end] of [[1, 200], [201, 400], [401, 600]] as const) {
      const owner = w0Set.has(start) ? w0Set : w1Set;
      for (let id = start; id <= end; id++) expect(owner.has(id)).toBe(true);
    }

    // Fast worker 1 stole unique slices while worker 0 was stalled.
    expect(w0.maxInFlight).toBeLessThanOrEqual(2);
    expect(w1.maxInFlight).toBeLessThanOrEqual(2);
    expect(w1Set.size).toBeGreaterThan(w0Set.size);
    expect(w0Set.size + w1Set.size).toBe(total);
  });

  it('routes large whole-file chunks without an affinity array through the demand-driven queue', async () => {
    const total = 3072;
    const jobs = makeJobs(total, 1);
    const records = installWholeFilePool({ chunks: [{ jobs }], stallWorker: 0 });
    const sab = new SharedArrayBuffer(64 * 1024);

    for await (const _e of processParallel(new Uint8Array(sab), new CoordinateHandler(), undefined, sab, {
      workerCountOverride: 2,
      outOfCore: false,
    })) { /* drain */ }

    const [w0, w1] = records;
    const w0Jobs = collectJobIds(w0);
    const w1Jobs = collectJobIds(w1);

    expect(w0.maxInFlight).toBeLessThanOrEqual(2);
    expect(w1.maxInFlight).toBeLessThanOrEqual(2);
    expect(w1Jobs.length).toBeGreaterThan(w0Jobs.length);
    expect(w0Jobs.length + w1Jobs.length).toBe(total);
    expect(new Set([...w0Jobs, ...w1Jobs]).size).toBe(total);
  });

  it('accounts for in-flight first-wave slices when transitioning into the work queue on chunk 2', async () => {
    const wave1 = makeJobs(256, 1);
    const wave2 = makeJobs(3072, 257);
    const aff1 = Uint32Array.from({ length: 256 }, (_, i) => i + 1);
    const aff2 = Uint32Array.from({ length: 3072 }, (_, i) => 257 + i);
    const records = installWholeFilePool({
      chunks: [{ jobs: wave1, affinity: aff1 }, { jobs: wave2, affinity: aff2 }],
      holdFirstWave: true,
    });
    const sab = new SharedArrayBuffer(64 * 1024);

    for await (const _e of processParallel(new Uint8Array(sab), new CoordinateHandler(), undefined, sab, {
      workerCountOverride: 2,
      outOfCore: false,
    })) { /* drain */ }

    const [w0, w1] = records;
    const totalChunks =
      w0.received.filter((m) => m.type === 'stream-chunk').length +
      w1.received.filter((m) => m.type === 'stream-chunk').length;
    expect(totalChunks).toBeGreaterThan(4);
    expect(w0.maxInFlight).toBeLessThanOrEqual(2);
    expect(w1.maxInFlight).toBeLessThanOrEqual(2);
    const all = [...collectJobIds(w0), ...collectJobIds(w1)];
    expect(all).toHaveLength(256 + 3072);
    expect(new Set(all).size).toBe(256 + 3072);
  });

  it('resets pre-queue in-flight counts when a worker is replaced before the work queue is created', async () => {
    const stepText = '#1=IFCWALL();#2=IFCWALL();#3=IFCWALL();#4=IFCWALL();';
    const sab = new SharedArrayBuffer(64 * 1024);
    new Uint8Array(sab).set(new TextEncoder().encode(stepText));
    const jobAt = (id: number): [number, number, number] => {
      const start = stepText.indexOf(`#${id}=`);
      return [id, start, stepText.indexOf(';', start) + 1];
    };

    interface ReplacementRec {
      index: number;
      received: WorkerMsg[];
      inFlight: number;
      maxInFlight: number;
      terminate: ReturnType<typeof vi.fn>;
    }
    const records: ReplacementRec[] = [];
    let emitLargeWave: (() => void) | null = null;

    vi.stubGlobal('Worker', vi.fn().mockImplementation(function () {
      const index = records.length;
      let onmessage: ((e: { data: unknown }) => void) | null = null;
      let endReceived = false;
      let hung = false;
      const pendingSlices: number[] = [];
      const rec: ReplacementRec = {
        index,
        received: [],
        inFlight: 0,
        maxInFlight: 0,
        terminate: vi.fn(),
      };
      records.push(rec);

      const finishSlice = () => {
        const seq = pendingSlices.shift();
        if (seq === undefined) return;
        rec.inFlight--;
        onmessage?.({ data: { type: 'slice-done', seq } });
        if (index === 3 && emitLargeWave) {
          const fn = emitLargeWave;
          emitLargeWave = null;
          fn();
        }
        if (endReceived && pendingSlices.length === 0) {
          queueMicrotask(() => onmessage?.({ data: { type: 'complete', totalMeshes: 0 } }));
        }
      };

      return {
        get onmessage() { return onmessage; },
        set onmessage(fn: ((e: { data: unknown }) => void) | null) { onmessage = fn; },
        onerror: null as ((e: unknown) => void) | null,
        terminate: rec.terminate,
        postMessage(msg: WorkerMsg) {
          rec.received.push(msg);
          const reply = (data: unknown) => onmessage?.({ data });
          if (msg.type === 'prepass-streaming') {
            queueMicrotask(() => {
              const emit = (event: Record<string, unknown>) => reply({ type: 'prepass-stream', event });
              emit({ type: 'meta', unitScale: 1, rtcOffset: new Float64Array(3), needsShift: false });
              emit({ type: 'entity-index', ids: Uint32Array.of(1, 2, 3, 4), starts: Uint32Array.of(0, 13, 26, 39), lengths: Uint32Array.of(13, 13, 13, 13) });
              emit({
                type: 'styles',
                styleIds: new Uint32Array(0), styleColors: new Uint8Array(0),
                voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0),
              });
              // Two small pre-queue chunks map sticky key 777 onto worker 0 (2 slices in flight before queue exists).
              emit({ type: 'jobs', jobs: Uint32Array.of(...jobAt(1), ...jobAt(2)), affinity: Uint32Array.of(777, 888) });
              emit({ type: 'jobs', jobs: Uint32Array.of(...jobAt(3), ...jobAt(4)), affinity: Uint32Array.of(777, 888) });
              emitLargeWave = () => {
                const largeCount = 2048;
                const largeJobs = makeJobs(largeCount, 101);
                const largeAffinity = new Uint32Array(largeCount);
                for (let i = 0; i < largeCount; i++) {
                  largeAffinity[i] = i < 200 ? 777 : 10_000 + i;
                }
                emit({ type: 'jobs', jobs: largeJobs, affinity: largeAffinity });
                emit({ type: 'complete', totalJobs: 4 + largeCount });
              };
            });
            return;
          }
          if (msg.type === 'stream-chunk') {
            const seq = msg.seq as number;
            const flat = msg.jobsFlat as Uint32Array;
            if (index === 0) {
              // Original worker 0 hangs on its first single-job slice (id 1) with 2 slices in flight.
              if (!hung) {
                hung = true;
                reply({ type: 'progress', processedJobs: 0, totalJobs: flat.length / 3, seq, callJobs: 1 });
              }
              return;
            }
            rec.inFlight++;
            rec.maxInFlight = Math.max(rec.maxInFlight, rec.inFlight);
            pendingSlices.push(seq);
            queueMicrotask(() => finishSlice());
            return;
          }
          if (msg.type === 'stream-end') {
            endReceived = true;
            if (pendingSlices.length === 0) {
              queueMicrotask(() => reply({ type: 'complete', totalMeshes: 0 }));
            }
          }
        },
      };
    }));

    const events: Array<{ type: string; skippedHungElements?: { expressIds: number[] } }> = [];
    const deadline = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('TIMED_OUT: replacement worker slots exhausted by stale preQueueInFlight')), 3_000).unref?.();
    });
    const drain = (async () => {
      for await (const e of processParallel(new Uint8Array(sab), new CoordinateHandler(), undefined, sab, {
        workerCountOverride: 2,
        outOfCore: false,
        hungJobTimeoutMs: 30,
      })) {
        events.push(e as { type: string; skippedHungElements?: { expressIds: number[] } });
      }
    })();
    await Promise.race([drain, deadline]);

    const complete = events.find((e) => e.type === 'complete');
    expect(complete?.skippedHungElements?.expressIds).toEqual([1]);
    expect(records[0].terminate).toHaveBeenCalled();

    const replacement = records[3];
    const worker1 = records[1];
    expect(replacement).toBeDefined();
    expect(replacement.maxInFlight).toBeLessThanOrEqual(2);
    expect(worker1.maxInFlight).toBeLessThanOrEqual(2);

    const replacementIds = new Set<number>();
    const largeDelivered: number[] = [];
    for (const r of [replacement, worker1]) {
      for (const m of r.received) {
        if (m.type !== 'stream-chunk') continue;
        const flat = m.jobsFlat as Uint32Array;
        for (let i = 0; i < flat.length; i += 3) {
          const id = flat[i];
          if (r === replacement) replacementIds.add(id);
          if (id >= 101) largeDelivered.push(id);
        }
      }
    }
    // Every sticky key-777 job from the large wave (ids 101..300) reached replacement worker 0.
    for (let id = 101; id <= 300; id++) expect(replacementIds.has(id)).toBe(true);
    expect(largeDelivered).toHaveLength(2048);
    expect(new Set(largeDelivered).size).toBe(2048);
  });
});
