/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * When the main-thread stream may hold its file in wasm across yields (#13914).
 *
 * A held file occupies heap between calls that used to be free, so a stream
 * holds only when no other stream does and the ungrown wasm32 heap (4 GiB, the
 * linked `--max-memory`) still has room for four copies of the file. Otherwise
 * it copies per call from the start, as before. Holding shows as one
 * `setSourceBytes` before the pre-pass; copying as `buildPrePassOnce`.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { processStreamingBytes } from './geometry-wasm-streaming.js';
import { CoordinateHandler } from './coordinate-handler.js';
import type { IfcLiteBridge } from './ifc-lite-bridge.js';

const HEAP_MAX = 4 * 1024 ** 3;
const HEADROOM_FACTOR = 4;
const MODEL = new Uint8Array(1024);

const HOLDING_CALLS = [
  'setSourceBytes', 'buildPrePassOnceFromSource', 'processGeometryBatchFromSource',
  'contentGeneration', 'sourceToken', 'releaseSourceBytes', 'hasSourceBytes',
] as const;

const prePass = {
  jobs: new Uint32Array([11, 0, 2, 12, 2, 4]), totalJobs: 2, unitScale: 1, rtcOffset: new Float64Array(3),
  needsShift: false, voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array(),
  styleIds: new Uint32Array(), styleColors: new Uint8Array(),
};

/** An IfcAPI with every held-source call, its heap grown to `grown` bytes. */
function fakeApi({ grown = 0, overrides = {} as Record<string, unknown> } = {}) {
  const calls: string[] = [];
  let held = false;
  let token = 0;
  const record = <T>(name: string, result: () => T) => () => { calls.push(name); return result(); };
  const empty = () => ({ length: 0, get: () => undefined, free() {} });
  const api: Record<string, unknown> = {
    getMemory: () => ({ buffer: { byteLength: grown } }),
    getPipelineDiagnostics: () => undefined,
    buildPrePassOnce: record('buildPrePassOnce', () => prePass),
    buildPrePassOnceFromSource: record('buildPrePassOnceFromSource', () => prePass),
    processGeometryBatch: record('processGeometryBatch', empty),
    processGeometryBatchFromSource: record('processGeometryBatchFromSource', empty),
    setSourceBytes: record('setSourceBytes', () => { held = true; token += 1; }),
    clearPrePassCache: () => { held = false; token += 1; },
    contentGeneration: () => 0,
    sourceToken: () => token,
    releaseSourceBytes: (owned: number) => { if (owned === token) { held = false; token += 1; } },
    hasSourceBytes: () => held,
    ...overrides,
  };
  return { calls, bridge: { getApi: () => api } as unknown as IfcLiteBridge, held: () => held };
}

const stream = (bridge: IfcLiteBridge) => processStreamingBytes(bridge, new CoordinateHandler(), false, MODEL, 1);

async function drain(bridge: IfcLiteBridge) {
  for await (const _event of stream(bridge)) { /* run to completion */ }
}

const held = async (fake: ReturnType<typeof fakeApi>) => {
  await drain(fake.bridge);
  return fake.calls[0] === 'setSourceBytes';
};

// A stream a test leaves suspended would keep holding into the next test; the next stream hands its file back.
afterEach(async () => { await drain(fakeApi({ overrides: { getMemory: undefined } }).bridge); });

describe('a stream holds its file only with room to spare (#13914)', () => {
  it('holds while the ungrown heap could take four copies of the file, and copies per call past that', async () => {
    const limit = HEAP_MAX - HEADROOM_FACTOR * MODEL.byteLength;

    expect(await held(fakeApi())).toBe(true);
    expect(await held(fakeApi({ grown: limit }))).toBe(true);
    expect(await held(fakeApi({ grown: limit + 1 }))).toBe(false);
  });

  it.each([
    ['getMemory is missing', { getMemory: undefined }],
    ['getMemory has no buffer', { getMemory: () => undefined }],
  ])('copies per call when %s: the heap cannot be measured', async (_name, overrides) => {
    expect(await held(fakeApi({ overrides }))).toBe(false);
  });

  it.each(HOLDING_CALLS)('copies per call on a wasm build without %s', async (name) => {
    const fake = fakeApi({ overrides: { [name]: undefined } });

    expect(await held(fake)).toBe(false);
    expect(fake.calls.filter((call) => call.endsWith('FromSource'))).toEqual([]);
  });

  it('leaves a file someone else installed alone', async () => {
    expect(await held(fakeApi({ overrides: { hasSourceBytes: () => true } }))).toBe(false);
  });
});

describe('one held file per wasm heap (#13914)', () => {
  it('a later stream releases a suspended holder, then copies per call itself', async () => {
    const older = fakeApi();
    const generator = stream(older.bridge);
    await generator.next(); // suspended at model-open, after its pre-pass
    expect(older.held()).toBe(true);

    const newer = fakeApi();
    expect(await held(newer)).toBe(false);
    expect(older.held()).toBe(false);
    expect(await held(fakeApi())).toBe(true); // nobody holds any more
    await generator.return(undefined);
  });

  it('a holder whose IfcAPI was freed does not stop the next stream', async () => {
    const freed = fakeApi({ overrides: { releaseSourceBytes: () => { throw new Error('null pointer passed to rust'); } } });
    const generator = stream(freed.bridge);
    await generator.next();

    expect(await held(fakeApi())).toBe(false);
    expect(await held(fakeApi())).toBe(true);
  });
});
