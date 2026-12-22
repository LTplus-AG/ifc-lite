/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Per-load session setup (#14144): source fallback and batch sizing. */

import { describe, expect, it } from 'vitest';
import { DEFAULT_BATCH_SIZING } from './batch-sizing.js';
import { startSession } from './worker-mesh-session.js';
import type { GeometryWorkerStreamStartMessage } from './geometry-worker-protocol.js';

function streamStart(overrides: Partial<GeometryWorkerStreamStartMessage> = {}): GeometryWorkerStreamStartMessage {
  return {
    type: 'stream-start', unitScale: 1, rtcX: 0, rtcY: 0, rtcZ: 0, needsShift: false,
    voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array(),
    styleIds: new Uint32Array(), styleColors: new Uint8Array(),
    ...overrides,
  };
}

describe('startSession (#14144)', () => {
  it('meshes from the set-source-buffer fallback when stream-start carries no buffer', () => {
    const fallback = new SharedArrayBuffer(16);
    const session = startSession(streamStart(), fallback);
    expect(session.sharedBuffer).toBe(fallback);
    expect(session.localBytes.buffer).toBe(fallback);
    expect(session.localBytes.byteLength).toBe(16);
  });

  it('prefers the buffer stream-start carries over the fallback', () => {
    const own = new ArrayBuffer(4);
    const session = startSession(streamStart({ sharedBuffer: own }), new SharedArrayBuffer(16));
    expect(session.sharedBuffer).toBe(own);
    expect(session.localBytes.byteLength).toBe(4);
  });

  it('applies a batch sizing override and starts adaptive sizing at its maximum', () => {
    const session = startSession(streamStart({ batchSizing: { minJobs: 8, maxJobs: 32 } }), null);
    expect(session.batchSizing.minJobs).toBe(8);
    expect(session.batchSizing.maxJobs).toBe(32);
    expect(session.adaptiveBatchJobs).toBe(32);
  });

  it('starts adaptive sizing at the default maximum, not the minimum', () => {
    const session = startSession(streamStart(), null);
    expect(session.adaptiveBatchJobs).toBe(DEFAULT_BATCH_SIZING.maxJobs);
    expect(session.adaptiveBatchJobs).toBeGreaterThan(DEFAULT_BATCH_SIZING.minJobs);
  });
});
