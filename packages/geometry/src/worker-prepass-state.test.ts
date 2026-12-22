/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * State transitions of the per-worker pre-pass source (#14144). Each case pins
 * one transition that a reused worker depends on: a later load must never mesh
 * from the previous load's installed bytes, and the copy retries must neither
 * replay a refusal nor lose the finishes stash.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IfcAPI } from '@ifc-lite/wasm';
import { WorkerPrepass } from './worker-prepass.js';
import type {
  GeometryWorkerFinalizeStylesMessage,
  GeometryWorkerPrePassShardedMessage,
  GeometryWorkerScanShardMessage,
} from './geometry-worker-protocol.js';

const wasm = vi.hoisted(() => {
  const installs = vi.fn<(bytes: Uint8Array) => void>();
  const shardedPrepass = vi.fn<() => void>();
  const stashFinishes = vi.fn<(ids: Uint32Array, finishes: Float32Array) => void>();
  const finalize = vi.fn<(bytes: Uint8Array, ...rest: unknown[]) => object>(() => ({}));
  const finalizeFromSource = vi.fn<(...args: unknown[]) => object>(() => ({}));
  const emptyShard = () => ({
    ids: new Uint32Array(), starts: new Uint32Array(), lengths: new Uint32Array(), classes: new Uint8Array(), handoff: 0,
  });
  class MockIfcAPI {
    setSourceBytes(bytes: Uint8Array) { installs(bytes); }
    scanEntityIndexShardFromSource() { return emptyShard(); }
    scanEntityIndexShard() { return emptyShard(); }
    buildPrePassStreamingSharded() { shardedPrepass(); }
    setPrepassGeometryFinishes(ids: Uint32Array, finishes: Float32Array) { stashFinishes(ids, finishes); }
    finalizePrepassStyles(bytes: Uint8Array, ...rest: unknown[]) { return finalize(bytes, ...rest); }
    finalizePrepassStylesFromSource(...args: unknown[]) { return finalizeFromSource(...args); }
  }
  return { installs, shardedPrepass, stashFinishes, finalize, finalizeFromSource, MockIfcAPI };
});

vi.mock('@ifc-lite/wasm', () => ({ IfcAPI: wasm.MockIfcAPI }));
vi.mock('./worker-post.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('./worker-post.js')>(),
  postWorkerMessage: vi.fn(),
}));

function scanMessage(sourceSessionId: string, byteLength = 8): GeometryWorkerScanShardMessage {
  return { type: 'scan-shard', sharedBuffer: new SharedArrayBuffer(byteLength), sourceSessionId, shardIndex: 0, rangeStart: 0, rangeEnd: byteLength };
}

beforeEach(() => {
  wasm.installs.mockClear();
  wasm.shardedPrepass.mockReset();
  wasm.stashFinishes.mockClear();
  wasm.finalize.mockReset();
  wasm.finalize.mockImplementation(() => ({}));
  wasm.finalizeFromSource.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('WorkerPrepass source state (#14144)', () => {
  it('drops the previous load\'s source when a reused worker starts a different load', () => {
    const prepass = new WorkerPrepass();
    const api = new IfcAPI();
    prepass.scan(api, scanMessage('first', 8));
    expect(prepass.applied).toBe(true);
    expect(wasm.installs).toHaveBeenCalledTimes(1);

    prepass.start('second');
    expect(prepass.applied).toBe(false);
    // Nothing to reinstall: the first file's bytes must be gone, not replayed.
    prepass.install(api);
    expect(wasm.installs).toHaveBeenCalledTimes(1);
    expect(prepass.applied).toBe(false);
  });

  it('keeps the installed source when the same load starts streaming', () => {
    const prepass = new WorkerPrepass();
    prepass.scan(new IfcAPI(), scanMessage('same'));
    prepass.start('same');
    expect(prepass.applied).toBe(true);
  });

  it('clear forgets both the installed flag and the bytes', () => {
    const prepass = new WorkerPrepass();
    const api = new IfcAPI();
    prepass.scan(api, scanMessage('load'));
    prepass.clear();
    expect(prepass.applied).toBe(false);
    prepass.invalidate();
    prepass.install(api);
    expect(wasm.installs).toHaveBeenCalledTimes(1);
  });

  it('invalidate keeps the bytes, or takes replacements, for the next install', () => {
    const prepass = new WorkerPrepass();
    const api = new IfcAPI();
    const original = Uint8Array.of(1, 2, 3);
    const replacement = Uint8Array.of(4, 5);
    prepass.install(api, original);
    prepass.install(api, original);
    expect(wasm.installs).toHaveBeenCalledTimes(1);

    prepass.invalidate();
    expect(prepass.applied).toBe(false);
    prepass.install(api);
    expect(wasm.installs).toHaveBeenLastCalledWith(original);

    prepass.invalidate(replacement);
    prepass.install(api);
    expect(wasm.installs).toHaveBeenLastCalledWith(replacement);
    expect(wasm.installs).toHaveBeenCalledTimes(3);
  });
});

describe('WorkerPrepass copy retries (#14144)', () => {
  it('rethrows a sharded column-length refusal without a copy retry', () => {
    wasm.shardedPrepass.mockImplementation(() => { throw new Error('index columns disagree in length'); });
    const message: GeometryWorkerPrePassShardedMessage = {
      type: 'prepass-streaming-sharded', sharedBuffer: new SharedArrayBuffer(8),
      indexIds: new Uint32Array(1), indexStarts: new Uint32Array(1), indexLengths: new Uint32Array(1), indexClasses: new Uint8Array(1),
    };
    expect(() => new WorkerPrepass().stream(new IfcAPI(), message)).toThrow(/columns disagree/);
    expect(wasm.shardedPrepass).toHaveBeenCalledTimes(1);
  });

  it('re-stashes finishes before the finalize copy retry consumes them', () => {
    // Refuse any SAB-backed view, so only a private copy can succeed.
    wasm.finalize.mockImplementation((bytes) => {
      if (bytes.buffer instanceof SharedArrayBuffer) throw new TypeError('shared view refused');
      return {};
    });
    const sharedBuffer = new SharedArrayBuffer(8);
    new Uint8Array(sharedBuffer).set([1, 2, 3, 4, 5, 6, 7, 8]);
    const geomIds = Uint32Array.of(7);
    const geomFinishes = Float32Array.of(0.5, 0.25);
    const message: GeometryWorkerFinalizeStylesMessage = {
      type: 'finalize-styles', sharedBuffer,
      orphanIds: new Uint32Array(), orphanColors: new Float32Array(), geomIds, geomColors: new Float32Array(4), geomFinishes,
      colourMapSpans: new Uint32Array(), materialDefSpans: new Uint32Array(), relMaterialSpans: new Uint32Array(),
      voidSpans: new Uint32Array(), fillsSpans: new Uint32Array(), aggregateSpans: new Uint32Array(), planeAngleToRadians: 1,
      definesByTypeSpans: new Uint32Array(),
    };
    new WorkerPrepass().finalize(new IfcAPI(), message);

    expect(wasm.finalize).toHaveBeenCalledTimes(2);
    const retried = wasm.finalize.mock.calls[1][0];
    expect(retried.buffer).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(retried)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(wasm.stashFinishes).toHaveBeenCalledTimes(2);
    expect(wasm.stashFinishes).toHaveBeenNthCalledWith(2, geomIds, geomFinishes);
    const [firstStash, secondStash] = wasm.stashFinishes.mock.invocationCallOrder;
    const [firstFinalize, secondFinalize] = wasm.finalize.mock.invocationCallOrder;
    expect(firstStash).toBeLessThan(firstFinalize);
    expect(firstFinalize).toBeLessThan(secondStash);
    expect(secondStash).toBeLessThan(secondFinalize);
  });
});

describe('WorkerPrepass finalize arguments (#14048)', () => {
  const definesByTypeSpans = Uint32Array.of(31, 400, 60);
  const message = (sharedBuffer: SharedArrayBuffer, sourceSessionId?: string): GeometryWorkerFinalizeStylesMessage => ({
    type: 'finalize-styles', sharedBuffer, sourceSessionId,
    orphanIds: new Uint32Array(), orphanColors: new Float32Array(), geomIds: new Uint32Array(), geomColors: new Float32Array(),
    colourMapSpans: new Uint32Array(), materialDefSpans: new Uint32Array(), relMaterialSpans: new Uint32Array(),
    voidSpans: new Uint32Array(), fillsSpans: new Uint32Array(), aggregateSpans: new Uint32Array(), planeAngleToRadians: 1,
    definesByTypeSpans,
  });

  it('passes the type relations as the last argument, on the shared view and on the copy retry', () => {
    wasm.finalize.mockImplementation((bytes) => {
      if (bytes.buffer instanceof SharedArrayBuffer) throw new TypeError('shared view refused');
      return {};
    });
    new WorkerPrepass().finalize(new IfcAPI(), message(new SharedArrayBuffer(8)));
    expect(wasm.finalize.mock.calls.map((args) => args.at(-1))).toEqual([definesByTypeSpans, definesByTypeSpans]);
  });

  it('passes the type relations as the last argument when the installed source is reused', () => {
    const prepass = new WorkerPrepass();
    const api = new IfcAPI();
    prepass.scan(api, scanMessage('load'));
    prepass.finalize(api, message(new SharedArrayBuffer(8), 'load'));
    expect(wasm.finalize).not.toHaveBeenCalled();
    expect(wasm.finalizeFromSource.mock.calls.map((args) => args.at(-1))).toEqual([definesByTypeSpans]);
  });
});
