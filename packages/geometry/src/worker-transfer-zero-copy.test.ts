/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { postPrepassEvent } from './worker-trace.js';
import { WorkerPrepass } from './worker-prepass.js';
import { ShardedPrepass } from './sharded-prepass.js';
import { createPoolDispatch } from './pool-dispatch.js';
import { createPoolSetup } from './pool-setup.js';
import { CoordinateHandler } from './coordinate-handler.js';
import { WorkerJobLedger } from './hung-job-recovery.js';
import { PoolSetupBroadcast } from './prepass-overlap-gate.js';
import { GateTracker, PhaseBoundTimers } from './stall-phase.js';

interface PostedTransfer {
  msg: Record<string, unknown>;
  transfer?: Transferable[];
  cloned: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function expectRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Expected object message');
  return value;
}

/**
 * Typed mock Worker that executes real `structuredClone(msg, { transfer })`,
 * detaching every transferred `ArrayBuffer` on the sender side and failing on
 * duplicate/already-detached/SAB transfer bugs just like the browser runtime.
 */
class TransferWorker extends EventTarget implements Worker {
  onmessage: Worker['onmessage'] = null;
  onmessageerror: Worker['onmessageerror'] = null;
  onerror: Worker['onerror'] = null;
  terminate = vi.fn();
  readonly posted: PostedTransfer[] = [];

  postMessage(message: unknown, options?: Transferable[] | StructuredSerializeOptions): void {
    const transfer = Array.isArray(options) ? options : options?.transfer;
    const msg = expectRecord(message);
    const cloned = expectRecord(structuredClone(msg, transfer ? { transfer } : undefined));
    this.posted.push({ msg, transfer, cloned });
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('zero-copy worker postMessage transfers', () => {
  it('postPrepassEvent transfers non-empty owned buffers, deduplicates shared buffers, and skips SAB/empty/subarray views', () => {
    const calls: PostedTransfer[] = [];
    vi.stubGlobal('self', {
      postMessage: (message: unknown, transfer?: Transferable[]) => {
        const msg = expectRecord(message);
        const cloned = expectRecord(structuredClone(msg, transfer ? { transfer } : undefined));
        calls.push({ msg, transfer, cloned });
      },
    });

    const ids = Uint32Array.of(1, 2, 3);
    const starts = Uint32Array.of(0, 10, 20);
    const lengths = Uint32Array.of(10, 10, 10);
    const empty = new Uint32Array(0);
    const parent = new Uint32Array(8);
    parent.set([10, 20, 30, 40, 50, 60, 70, 80]);
    const partial = parent.subarray(2, 5);
    const shared = new Uint32Array(new SharedArrayBuffer(12));
    shared.set([7, 8, 9]);
    const alias = new Uint8Array(ids.buffer);

    postPrepassEvent({
      type: 'entity-index',
      ids,
      starts,
      lengths,
      empty,
      partial,
      shared,
      alias,
    });

    expect(calls).toHaveLength(1);
    const transfer = calls[0].transfer ?? [];
    expect(transfer).toHaveLength(3);
    expect(transfer).toContain(ids.buffer);
    expect(transfer).toContain(starts.buffer);
    expect(transfer).toContain(lengths.buffer);
    expect(transfer).not.toContain(empty.buffer);
    expect(transfer).not.toContain(parent.buffer);
    expect(transfer).not.toContain(shared.buffer);

    // Transferred owned buffers detached on sender; skipped views remained intact.
    expect(ids.byteLength).toBe(0);
    expect(starts.byteLength).toBe(0);
    expect(lengths.byteLength).toBe(0);
    expect(parent.byteLength).toBe(32);
    expect(shared.byteLength).toBe(12);

    const clonedEvent = expectRecord(calls[0].cloned.event);
    expect(Array.from(clonedEvent.ids as Uint32Array)).toEqual([1, 2, 3]);
    expect(Array.from(clonedEvent.partial as Uint32Array)).toEqual([30, 40, 50]);
    expect(Array.from(clonedEvent.shared as Uint32Array)).toEqual([7, 8, 9]);
  });

  it('WorkerPrepass.finalize transfers styles-final payload typed-array buffers zero-copy', () => {
    const calls: PostedTransfer[] = [];
    vi.stubGlobal('self', {
      postMessage: (message: unknown, transfer?: Transferable[]) => {
        const msg = expectRecord(message);
        const cloned = expectRecord(structuredClone(msg, transfer ? { transfer } : undefined));
        calls.push({ msg, transfer, cloned });
      },
    });

    const payload = {
      styleIds: Uint32Array.of(10, 20),
      styleColors: Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255),
      styleFinishes: Float32Array.of(0.1, 0.2, 0.3, 0.4),
      voidKeys: Uint32Array.of(10),
      voidCounts: Uint32Array.of(1),
      voidValues: Uint32Array.of(99),
      materialElementIds: Uint32Array.of(20),
      materialColorCounts: Uint32Array.of(1),
      materialColors: Uint8Array.of(10, 20, 30, 255),
    };
    const expectedBuffers = Object.values(payload).map((arr) => arr.buffer);
    const fakeApi = {
      finalizePrepassStyles: () => payload,
      setPrepassGeometryFinishes: vi.fn(),
    };

    const prepass = new WorkerPrepass();
    prepass.finalize(fakeApi, {
      type: 'finalize-styles',
      sharedBuffer: new SharedArrayBuffer(16),
      orphanIds: new Uint32Array(0),
      orphanColors: new Float32Array(0),
      geomIds: Uint32Array.of(10),
      geomColors: Float32Array.of(1, 0, 0, 1),
      geomFinishes: Float32Array.of(0.1, 0.2),
      colourMapSpans: new Uint32Array(0),
      materialDefSpans: new Uint32Array(0),
      relMaterialSpans: new Uint32Array(0),
      voidSpans: new Uint32Array(0),
      fillsSpans: new Uint32Array(0),
      aggregateSpans: new Uint32Array(0),
      definesByTypeSpans: new Uint32Array(0),
      planeAngleToRadians: 1,
    });

    expect(calls).toHaveLength(1);
    const transfer = calls[0].transfer ?? [];
    for (const buf of expectedBuffers) {
      expect(transfer).toContain(buf);
      expect(buf.byteLength).toBe(0);
    }
    expect(transfer).toHaveLength(expectedBuffers.length);
    const clonedPayload = expectRecord(calls[0].cloned.payload);
    expect(Array.from(clonedPayload.styleIds as Uint32Array)).toEqual([10, 20]);
    expect(Array.from(clonedPayload.voidValues as Uint32Array)).toEqual([99]);
  });

  it('ShardedPrepass.maybeDispatchFinalize transfers all 7 non-empty support span buffers on finalize-styles', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const w0 = new TransferWorker();
    const w1 = new TransferWorker();
    const workers: Worker[] = [w0, w1];
    const sab = new SharedArrayBuffer(64);
    const timers = new PhaseBoundTimers();
    const sharded = new ShardedPrepass({
      workers,
      sourceSessionId: 'sess-1',
      fileSizeMB: 8,
      fromFile: false,
      trace: NOOP_LOAD_TRACE,
      gateTracker: new GateTracker(),
      phaseBoundTimers: timers,
      poolSpan: () => -1,
      elapsed: () => 0,
      sharedBuffer: () => sab,
      meta: () => ({ planeAngleToRadians: 1 }),
      replaceWorker: vi.fn(),
      noteFailure: vi.fn(),
      startSerialPrepass: vi.fn(),
      onStitched: vi.fn(),
      replayEmptyStyles: vi.fn(),
    });

    // Classes: 4=styled, 5=colourMap, 6=materialDef, 7=relMaterial, 8=voids, 9=fills, 10=aggregates, 12=definesByType
    sharded.fanOutStyleSlices(sab, {
      ids: Uint32Array.of(1, 2, 3, 4, 5, 6, 7, 8),
      starts: Uint32Array.of(0, 8, 16, 24, 32, 40, 48, 56),
      lengths: Uint32Array.of(8, 8, 8, 8, 8, 8, 8, 8),
      classes: Uint8Array.of(4, 5, 6, 7, 8, 9, 10, 12),
      oversizedIdCount: 0,
      malformedRecordCount: 0,
    });

    // Complete all 4 style slices (2 per worker).
    for (let i = 0; i < 4; i++) {
      sharded.onStyleSlice({
        sliceIndex: i,
        orphanIds: Uint32Array.of(100 + i),
        orphanColors: Float32Array.of(1, 0, 0, 1),
        geomIds: Uint32Array.of(200 + i),
        geomColors: Float32Array.of(0, 1, 0, 1),
        geomFinishes: Float32Array.of(0.2, 0.8),
      }, i % 2);
    }

    timers.clearAll();
    const finalizeCall = w0.posted.find((p) => p.msg.type === 'finalize-styles');
    expect(finalizeCall).toBeDefined();
    const msg = finalizeCall!.msg;
    const cloned = finalizeCall!.cloned;
    const transfer = finalizeCall!.transfer ?? [];
    for (const key of [
      'orphanIds', 'orphanColors', 'geomIds', 'geomColors', 'geomFinishes',
      'colourMapSpans', 'materialDefSpans', 'relMaterialSpans', 'voidSpans',
      'fillsSpans', 'aggregateSpans', 'definesByTypeSpans',
    ]) {
      const sent = msg[key] as ArrayBufferView;
      const received = cloned[key] as ArrayBufferView;
      expect(received.byteLength).toBeGreaterThan(0);
      expect(sent.byteLength).toBe(0);
      expect(transfer).toContain(sent.buffer);
    }
    expect(transfer).not.toContain(sab);
  });

  it('createPoolSetup().columns broadcasts and replays mappedInstanceCounts.buffer safely across multiple workers with real transfer detachment', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const w0 = new TransferWorker();
    const w1 = new TransferWorker();
    const replacement = new TransferWorker();
    const workers: Worker[] = [w0, w1];
    const setupLog = new PoolSetupBroadcast(workers, false);
    const gateTracker = new GateTracker();
    const timers = new PhaseBoundTimers();
    const dispatch = createPoolDispatch({
      workers,
      ledger: new WorkerJobLedger(workers.length, 0, false),
      hungJobTimeoutMs: 0,
      setupLog,
      sparse: null,
      coordinator: new CoordinateHandler(),
      sourceSessionId: 'sess-cols',
      source: () => undefined,
      eventQueue: [],
      wake: () => {},
      gateTracker,
      fail: vi.fn(),
      terminateWorkerQuietly: vi.fn(),
    });
    const shardPrepass = new ShardedPrepass({
      workers,
      sourceSessionId: 'sess-cols',
      fileSizeMB: 1,
      fromFile: false,
      trace: NOOP_LOAD_TRACE,
      gateTracker,
      phaseBoundTimers: timers,
      poolSpan: () => -1,
      elapsed: () => 0,
      sharedBuffer: () => null,
      meta: () => null,
      replaceWorker: vi.fn(),
      noteFailure: vi.fn(),
      startSerialPrepass: vi.fn(),
      onStitched: vi.fn(),
      replayEmptyStyles: vi.fn(),
    });
    const setup = createPoolSetup({
      dispatch,
      setupLog,
      sparse: null,
      shared: true,
      globalPlan: true,
      trace: NOOP_LOAD_TRACE,
      elapsed: () => 0,
      shardPrepass,
      shareIndex: vi.fn(),
    });

    const sourceCounts = Uint32Array.of(5, 6);
    setup.columns({
      referencedRepmaps: Uint32Array.of(1),
      instantiatedTypeIds: Uint32Array.of(2),
      mappedInstancePlan: Uint32Array.of(3, 4),
      mappedInstanceCounts: sourceCounts,
      mliElementIds: Uint32Array.of(7),
      mliAxis: Uint32Array.of(1),
      mliLayerCounts: Uint32Array.of(1),
      mliDirectionSense: Float64Array.of(1),
      mliOffset: Float64Array.of(0),
      mliLayerMaterialIds: Uint32Array.of(8),
      mliLayerThicknesses: Float64Array.of(0.2),
    });
    // Replay onto a replacement worker must also succeed without detached buffers.
    setupLog.replayTo(replacement);
    timers.clearAll();

    expect(warnSpy).not.toHaveBeenCalled();
    expect(Array.from(sourceCounts)).toEqual([5, 6]);

    const transferredBuffers = new Set<ArrayBufferLike>();
    for (const worker of [w0, w1, replacement]) {
      expect(worker.posted).toHaveLength(1);
      const { msg, transfer, cloned } = worker.posted[0];
      const sentCounts = msg.mappedInstanceCounts as Uint32Array;
      const receivedCounts = cloned.mappedInstanceCounts as Uint32Array;
      expect(sentCounts).toBeInstanceOf(Uint32Array);
      expect(receivedCounts).toBeInstanceOf(Uint32Array);
      expect(transfer ?? []).toContain(sentCounts.buffer);
      // Sender's per-worker slice was genuinely detached by structuredClone transfer.
      expect(sentCounts.byteLength).toBe(0);
      expect(Array.from(receivedCounts)).toEqual([5, 6]);
      transferredBuffers.add(sentCounts.buffer);
    }
    expect(transferredBuffers.size).toBe(3);
  });
});
