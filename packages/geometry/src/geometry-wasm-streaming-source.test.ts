/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The main-thread streaming path hands wasm the source file once (#13914).
 *
 * `processStreamingBytes` used to pass the whole file to `processGeometryBatch`
 * on every batch, and wasm-bindgen copies a `data` argument into the wasm heap
 * on each call, so a ~30-batch load copied the file ~30 times. It now installs
 * the file once with `setSourceBytes` and meshes every batch with
 * `processGeometryBatchFromSource`. The `finally` that already ran
 * `clearPrePassCache` drops the held copy with the rest of the load state, on
 * every way out: completion, an empty model, a throw, and a consumer that
 * stops reading.
 */

import { describe, expect, it, vi } from 'vitest';
import { processStreamingBytes } from './geometry-wasm-streaming.js';
import { CoordinateHandler } from './coordinate-handler.js';
import type { IfcLiteBridge } from './ifc-lite-bridge.js';
import type { StreamingGeometryEvent } from './geometry-processor-events.js';

const BUFFER = new Uint8Array([73, 83, 79, 45, 49, 48]);
const JOBS = new Uint32Array([11, 0, 2, 12, 2, 4, 13, 4, 6]);

function prePass(totalJobs = 3) {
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

/** A collection with one GPU-parametric item, so every batch yields an event. */
function collection() {
  const blob = new Uint8Array(12);
  new DataView(blob.buffer).setUint32(8, 1, true);
  return { length: 0, get: () => undefined, free: vi.fn(), takeGpuParametric: () => blob };
}

/** The IfcAPI surface the streaming path touches, recording the call order. */
function fakeApi(options: { sourceHeld?: boolean; totalJobs?: number; failOnBatch?: number } = {}) {
  const { sourceHeld = true, totalJobs = 3, failOnBatch } = options;
  const calls: string[] = [];
  let batches = 0;
  let diagnostics: { omittedTypeRecords?: number } | undefined;
  const batch = (name: string) => vi.fn((..._args: unknown[]) => {
    calls.push(name);
    batches += 1;
    if (batches === failOnBatch) throw new Error('batch failed');
    return collection();
  });
  const api: Record<string, unknown> = {
    buildPrePassOnce: vi.fn(() => {
      calls.push('buildPrePassOnce');
      diagnostics = { omittedTypeRecords: 2 };
      return prePass(totalJobs);
    }),
    getPipelineDiagnostics: () => diagnostics,
    processGeometryBatch: batch('processGeometryBatch'),
    clearPrePassCache: vi.fn(() => { calls.push('clearPrePassCache'); }),
  };
  if (sourceHeld) {
    // Like the Rust setter, installing a source resets the diagnostics report.
    api.setSourceBytes = vi.fn(() => { calls.push('setSourceBytes'); diagnostics = undefined; });
    api.processGeometryBatchFromSource = batch('processGeometryBatchFromSource');
  }
  const bridge = { getApi: () => api } as unknown as IfcLiteBridge;
  return { api, bridge, calls };
}

function stream(bridge: IfcLiteBridge) {
  // A batch size of 1 job gives one batch per job: three for the default pre-pass.
  return processStreamingBytes(bridge, new CoordinateHandler(), false, BUFFER, 1);
}

async function drain(generator: AsyncGenerator<StreamingGeometryEvent>): Promise<StreamingGeometryEvent[]> {
  const events: StreamingGeometryEvent[] = [];
  for await (const event of generator) events.push(event);
  return events;
}

describe('processStreamingBytes hands wasm the source once (#13914)', () => {
  it('installs the source once and meshes every batch from it', async () => {
    const { api, bridge, calls } = fakeApi();

    const events = await drain(stream(bridge));

    expect(calls).toEqual([
      'buildPrePassOnce',
      'setSourceBytes',
      'processGeometryBatchFromSource',
      'processGeometryBatchFromSource',
      'processGeometryBatchFromSource',
      'clearPrePassCache',
    ]);
    expect(api.setSourceBytes).toHaveBeenCalledWith(BUFFER);
    expect(api.processGeometryBatch).not.toHaveBeenCalled();
    // Each batch gets its own job slice; nothing else in the call changes.
    const fromSource = api.processGeometryBatchFromSource as ReturnType<typeof vi.fn>;
    expect(fromSource.mock.calls.map((args) => Array.from(args[0] as Uint32Array))).toEqual([
      [11, 0, 2], [12, 2, 4], [13, 4, 6],
    ]);
    expect(events.filter((event) => event.type === 'batch')).toHaveLength(3);
  });

  it('passes the batch the same arguments as the per-call copy, minus the source', async () => {
    const held = fakeApi();
    const copied = fakeApi({ sourceHeld: false });

    await drain(stream(held.bridge));
    await drain(stream(copied.bridge));

    const fromSource = (held.api.processGeometryBatchFromSource as ReturnType<typeof vi.fn>).mock.calls;
    const perCall = (copied.api.processGeometryBatch as ReturnType<typeof vi.fn>).mock.calls;
    expect(perCall.map((args) => args[0])).toEqual([BUFFER, BUFFER, BUFFER]);
    expect(fromSource).toEqual(perCall.map((args) => args.slice(1)));
  });

  it('keeps the per-call copy on a wasm build without the source setter', async () => {
    const { bridge, calls } = fakeApi({ sourceHeld: false });

    await drain(stream(bridge));

    expect(calls).toEqual([
      'buildPrePassOnce',
      'processGeometryBatch',
      'processGeometryBatch',
      'processGeometryBatch',
      'clearPrePassCache',
    ]);
  });

  it('reads the omitted type records before the source install resets them', async () => {
    const { bridge } = fakeApi();

    const events = await drain(stream(bridge));

    const complete = events.find((event) => event.type === 'complete');
    expect(complete).toMatchObject({ omittedTypeRecords: 2 });
  });

  it('installs nothing for a model with no geometry jobs, and still clears', async () => {
    const { api, bridge, calls } = fakeApi({ totalJobs: 0 });

    const events = await drain(stream(bridge));

    expect(api.setSourceBytes).not.toHaveBeenCalled();
    expect(calls).toEqual(['buildPrePassOnce', 'clearPrePassCache']);
    expect(events.at(-1)?.type).toBe('complete');
  });

  it('drops the held source when a batch throws', async () => {
    const { bridge, calls } = fakeApi({ failOnBatch: 2 });

    await expect(drain(stream(bridge))).rejects.toThrow('batch failed');

    expect(calls).toEqual([
      'buildPrePassOnce',
      'setSourceBytes',
      'processGeometryBatchFromSource',
      'processGeometryBatchFromSource',
      'clearPrePassCache',
    ]);
  });

  it('drops the held source when the consumer stops reading', async () => {
    const { bridge, calls } = fakeApi();
    const generator = stream(bridge);

    for await (const event of generator) {
      if (event.type === 'batch') break; // calls generator.return()
    }

    expect(calls).toEqual([
      'buildPrePassOnce',
      'setSourceBytes',
      'processGeometryBatchFromSource',
      'clearPrePassCache',
    ]);
    expect(await generator.next()).toEqual({ done: true, value: undefined });
  });
});
