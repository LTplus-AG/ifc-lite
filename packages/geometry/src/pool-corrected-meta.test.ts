/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: a file whose projects use different units sends a second `meta` once
 * the whole file is read. The early one read every project in the first one's
 * units, so its origin can be a thousand times too far out.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeometryProcessor, type StreamingGeometryEvent } from './index.js';
import type { GeometryWorkerRequest } from './geometry-worker-protocol.js';

type Meta = { type: 'meta'; unitScale: number; planeAngleToRadians: number; needsShift: boolean; rtcOffset: Float64Array; unitRefused?: boolean };
const meta = (x: number, extra: Partial<Meta> = {}): Meta => (
  { type: 'meta', unitScale: 1, planeAngleToRadians: 1, needsShift: x !== 0, rtcOffset: Float64Array.of(x, 0, 0), ...extra });

let metas: Meta[] = [];
/** Sent between the styles and the jobs, as the engine does for a mixed file. */
let projectUnits: object | null = null;
let withJob = true;
const workers: PoolWorker[] = [];

class PoolWorker extends EventTarget implements Worker {
  onmessage: Worker['onmessage'] = null;
  onmessageerror: Worker['onmessageerror'] = null;
  onerror: Worker['onerror'] = null;
  terminate = vi.fn();
  received: GeometryWorkerRequest[] = [];
  constructor(readonly role: 'geometry' | 'prepass') { super(); workers.push(this); }

  postMessage(message: GeometryWorkerRequest, options?: Transferable[] | StructuredSerializeOptions) {
    const data = structuredClone(message, Array.isArray(options) ? { transfer: options } : options);
    this.received.push(data);
    const reply = (value: unknown) => this.onmessage?.(new MessageEvent('message', { data: value }));
    if (data.type === 'prepass-streaming') {
      queueMicrotask(() => {
        const emit = (event: object) => reply({ type: 'prepass-stream', event });
        for (const event of metas) emit(event);
        emit({ type: 'entity-index', ids: Uint32Array.of(1), starts: Uint32Array.of(0), lengths: Uint32Array.of(13) });
        emit({ type: 'styles', styleIds: new Uint32Array(), styleColors: new Uint8Array(),
          voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array() });
        if (projectUnits) emit({ type: 'project-units', ...projectUnits });
        if (withJob) emit({ type: 'jobs', jobs: Uint32Array.of(1, 0, 13) });
        emit({ type: 'complete', totalJobs: withJob ? 1 : 0 });
      });
    }
    if (data.type === 'stream-end') queueMicrotask(() => reply({ type: 'complete', totalMeshes: 0 }));
  }
}

async function load(sent: Meta[]) {
  metas = sent;
  const processor = new GeometryProcessor({ workerFactory: role => new PoolWorker(role), workerWasm: Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0) });
  const events: StreamingGeometryEvent[] = [];
  try {
    const source = new TextEncoder().encode('#1=IFCWALL();');
    for await (const event of processor.processAdaptive(source, { sizeThreshold: 0, workerCountOverride: 1 })) events.push(event);
  } finally {
    processor.dispose();
  }
  const received = workers.find(worker => worker.role === 'geometry')!.received;
  const starts = received.filter(message => message.type === 'stream-start');
  return { events, received, starts };
}

beforeEach(() => {
  workers.length = 0;
  projectUnits = null;
  withJob = true;
  vi.stubGlobal('SharedArrayBuffer', undefined);
  vi.stubGlobal('Worker', undefined);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 4 });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('a corrected pre-pass meta (#14634)', () => {
  it('starts the workers again in the corrected frame before any job', async () => {
    const { events, received, starts } = await load([meta(5_000_000), meta(5_000)]);
    expect(starts.map(start => start.rtcX)).toEqual([5_000_000, 5_000]);
    expect(received.every(message => message.type !== 'stream-start' || message.sharedBuffer !== undefined)).toBe(true);
    const types = received.map(message => message.type);
    expect(types.lastIndexOf('stream-start')).toBeLessThan(types.indexOf('stream-chunk'));
    expect(types.lastIndexOf('stream-start')).toBeLessThan(types.indexOf('set-styles'));

    const complete = events.at(-1);
    if (complete?.type !== 'complete') throw new Error(`the load ended with ${complete?.type}`);
    expect(complete.coordinateInfo.wasmRtcOffset).toEqual({ x: 5_000, y: 0, z: 0 });
    const offsets = events.flatMap(event => event.type === 'rtcOffset' ? [event.rtcOffset.x] : []);
    expect(offsets.at(-1)).toBe(5_000);
  });

  it('can take a shift back', async () => {
    const { events, starts } = await load([meta(5_000_000), meta(0)]);
    expect(starts.map(start => [start.rtcX, start.needsShift])).toEqual([[5_000_000, true], [0, false]]);
    const complete = events.at(-1);
    expect(complete?.type === 'complete' && complete.coordinateInfo.wasmRtcOffset).toBeUndefined();
  });

  it('tells every geometry worker the units of the other projects before its first job', async () => {
    projectUnits = { ids: Uint32Array.of(1), groups: Uint32Array.of(0), unitScales: Float64Array.of(0.001), planeAngles: Float64Array.of(1) };
    const { received } = await load([meta(0)]);
    const types = received.map(message => message.type);
    expect(received.find(message => message.type === 'set-project-units')).toEqual({ type: 'set-project-units', ...projectUnits });
    expect(types.indexOf('set-entity-index')).toBeLessThan(types.indexOf('set-project-units'));
    expect(types.indexOf('set-project-units')).toBeLessThan(types.indexOf('stream-chunk'));

    projectUnits = null;
    workers.length = 0;
    expect((await load([meta(0)])).received.map(message => message.type)).not.toContain('set-project-units');
  });

  it('says once that the objects of a later project are refused', async () => {
    const table = { ids: Uint32Array.of(1), groups: Uint32Array.of(0), planeAngles: Float64Array.of(1) };
    const refusals = async (scale: number) => {
      projectUnits = { ...table, unitScales: Float64Array.of(scale) };
      workers.length = 0;
      return (await load([meta(0)])).events.filter(event => event.type === 'unitRefused');
    };
    expect(await refusals(NaN)).toEqual([{ type: 'unitRefused', laterProjects: true }]);
    expect(await refusals(0.001)).toEqual([]);
  });

  it('starts once when the meta comes once or unchanged', async () => {
    expect((await load([meta(5_000)])).starts).toHaveLength(1);
    workers.length = 0;
    expect((await load([meta(5_000), meta(5_000)])).starts).toHaveLength(1);
  });

  it('reports a refused length unit once', async () => {
    const refused = { unitScale: NaN, unitRefused: true };
    const { events, starts } = await load([meta(5_000_000, refused), meta(0, refused)]);
    expect(starts).toHaveLength(2);
    expect(events.filter(event => event.type === 'unitRefused')).toHaveLength(1);
  });

  it('reports the length unit of the final meta, with and without jobs', async () => {
    const refused = { unitScale: NaN, unitRefused: true };
    const reports = async (sent: Meta[]) => {
      workers.length = 0;
      return (await load(sent)).events.filter(event => event.type === 'unitRefused').length;
    };
    for (withJob of [true, false]) {
      expect(await reports([meta(0, refused), meta(0)]), `taken back, jobs: ${withJob}`).toBe(0);
      expect(await reports([meta(0), meta(0, refused)]), `found later, jobs: ${withJob}`).toBe(1);
      expect(await reports([meta(0, refused)]), `one meta, jobs: ${withJob}`).toBe(1);
    }
  });
});
