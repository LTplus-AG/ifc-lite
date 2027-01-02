/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The streaming pre-pass reports the model's offset early, at its 50th element. When the rest of the file
 * then turns out to hold a second project, it reports a corrected offset after the scan and before the first
 * job (#14634). The pool must mesh in that one, and publish it.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CoordinateHandler } from './coordinate-handler.js';
import { processParallel } from './geometry-parallel.js';
import type { StreamingGeometryEvent } from './index.js';

interface Posted { type?: string; [key: string]: unknown }

const EARLY = [500_000_000, 500_012_000, 0], CORRECTED = [500_020, 500_012, 0], TOO_LATE = [1, 2, 3];
const metaEvent = (offset: number[]) => ({ type: 'meta', unitScale: 1, rtcOffset: new Float64Array(offset), needsShift: true });
const none = () => new Uint32Array(0);

let originalWorker: unknown;
let poolReceived: Posted[];

beforeEach(() => {
  originalWorker = (globalThis as Record<string, unknown>).Worker;
  poolReceived = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  (globalThis as Record<string, unknown>).Worker = originalWorker;
  vi.restoreAllMocks();
});

class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  terminate(): void {}

  private reply(data: unknown): void {
    this.onmessage?.({ data });
  }

  postMessage(message: Posted): void {
    if (message.type === 'prepass-streaming') {
      queueMicrotask(() => {
        const jobs = new Uint32Array([11, 0, 42]);
        const styles = { styleIds: none(), styleColors: new Uint8Array(0), voidKeys: none(), voidCounts: none(), voidValues: none() };
        for (const event of [
          metaEvent(EARLY), metaEvent(CORRECTED),
          { type: 'entity-index', ids: new Uint32Array([11]), starts: new Uint32Array([0]), lengths: new Uint32Array([42]) },
          { type: 'styles', ...styles }, { type: 'jobs', jobs }, metaEvent(TOO_LATE), { type: 'complete', totalJobs: 1 },
        ]) this.reply({ type: 'prepass-stream', event });
      });
      return;
    }
    poolReceived.push(message);
    if (message.type === 'stream-chunk') {
      queueMicrotask(() => {
        this.reply({ type: 'batch', meshes: [{
          expressId: 11, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1],
        }] });
        this.reply({ type: 'slice-done', seq: message.seq });
      });
    } else if (message.type === 'stream-end') {
      queueMicrotask(() => this.reply({ type: 'complete', totalMeshes: 1 }));
    }
  }
}

it('meshes and publishes the corrected offset when the pre-pass corrects itself before the first job (#14634)', async () => {
  (globalThis as Record<string, unknown>).Worker = FakeWorker;
  const events: StreamingGeometryEvent[] = [];
  const drain = (async () => {
    for await (const event of processParallel(new Uint8Array(64), new CoordinateHandler(), undefined, undefined, { workerCountOverride: 1 })) events.push(event);
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([drain, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('the load never finished')), 2_000); })])
    .finally(() => clearTimeout(timer));

  const [x, y, z] = CORRECTED;
  const starts = poolReceived.filter((message) => message.type === 'stream-start');
  expect(starts.at(-1)).toMatchObject({ rtcX: x, rtcY: y, rtcZ: z, needsShift: true });
  const order = poolReceived.map((message) => message.type);
  expect(order.lastIndexOf('stream-start'), 'the workers start over before the first job').toBeLessThan(order.indexOf('stream-chunk'));

  const announced = events.filter((event) => event.type === 'rtcOffset');
  expect(announced.at(-1)).toMatchObject({ rtcOffset: { x, y, z }, hasRtc: true });
  const batch = events.find((event) => event.type === 'batch');
  expect(events.lastIndexOf(announced.at(-1)!), 'announced before the first mesh').toBeLessThan(events.indexOf(batch!));
  const complete = events.find((event) => event.type === 'complete');
  expect(complete?.type === 'complete' && complete.coordinateInfo.wasmRtcFrame).toEqual({ x, y, z, needsShift: true });
});
