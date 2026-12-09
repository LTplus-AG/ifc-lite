/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `lazyIndexes` is an opt-in: without it, a load must produce exactly what it
 * did before the lazy index shapes existed (plain `Map`s everywhere), and with
 * it the lazy shapes must hold the same contents.
 *
 * Drives the real path end to end in-process: `WorkerParser` (with a stub
 * `Worker` that structured-clones every message, transfers included, as a
 * browser does) -> `parser.worker.ts` (imported with a `self` polyfill, as the
 * #3790 handoff tests do) -> the pre-pass `set-entity-index` handoff with
 * whole-SharedArrayBuffer columns, the viewer's path for every SAB worker load
 * of 2 MB or more -> the main-thread receiver.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IfcParser } from './ifc-parser.js';
import type { IfcDataStore } from './columnar-parser.js';
import { CompactEntityIndex } from './compact-entity-index.js';
import { compactEntityIndexToColumns } from './compact-entity-index-transport.js';
import { scanIfcEntities } from './entity-scanner.js';
import { LazyByTypeMap } from './lazy-by-type-map.js';
import { LazyPackedIdListMap } from './packed-id-list-map.js';
import { WorkerParser } from './worker-parser.js';

const fixtureCandidate = resolve(__dirname, '../../../tests/models/ara3d/AC20-FZK-Haus.ifc');
const fixture = existsSync(fixtureCandidate) ? fixtureCandidate : undefined;
if (!fixture) console.warn('skip: lazyIndexes equivalence needs tests/models/ara3d/AC20-FZK-Haus.ifc — run pnpm fixtures');

const WORKER_IMPORT_HOOK_TIMEOUT_MS = 30_000;
const ON_DEMAND_MAPS = [
  'onDemandPropertyMap', 'onDemandQuantityMap', 'onDemandClassificationMap',
  'onDemandMaterialMap', 'onDemandDocumentMap',
] as const;

let importCounter = 0;
let originalSelf: unknown;
let originalPostMessage: unknown;
let originalWorker: unknown;
/** The stub `Worker` the current `WorkerParser` request talks to. */
let activeStub: StubWorker | null = null;

class StubWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  constructor() { activeStub = this; }
  postMessage(message: unknown): void {
    const data = structuredClone(message);
    queueMicrotask(() => {
      const target = globalThis as unknown as { onmessage: ((event: MessageEvent) => void) | null };
      target.onmessage?.({ data } as MessageEvent);
    });
  }
  terminate(): void {}
}

beforeEach(async () => {
  const g = globalThis as Record<string, unknown>;
  originalSelf = g.self;
  originalPostMessage = g.postMessage;
  originalWorker = g.Worker;
  g.self = globalThis;
  // Worker -> host: clone with the transfer list, so a SharedArrayBuffer in it
  // throws DataCloneError here exactly as it would in a browser.
  g.postMessage = (message: unknown, transfer?: Transferable[]) => {
    const data = structuredClone(message, { transfer: transfer ?? [] });
    const stub = activeStub;
    queueMicrotask(() => stub?.onmessage?.({ data } as MessageEvent));
  };
  g.Worker = StubWorker;
  importCounter += 1;
  await import('./parser.worker.js?lazy-equivalence=' + importCounter);
}, WORKER_IMPORT_HOOK_TIMEOUT_MS);

afterEach(() => {
  const g = globalThis as Record<string, unknown>;
  for (const [key, value] of [['self', originalSelf], ['postMessage', originalPostMessage], ['Worker', originalWorker]] as const) {
    if (value === undefined) delete g[key]; else g[key] = value;
  }
  delete g.onmessage;
  activeStub = null;
});

function sharedU32(values: ArrayLike<number>): Uint32Array {
  const out = new Uint32Array(new SharedArrayBuffer(values.length * 4));
  out.set(values);
  return out;
}

/** The pre-pass columns, as whole-SharedArrayBuffer views like the geometry pre-pass hands over. */
async function prePassColumns(bytes: Uint8Array) {
  const { entityRefs } = await scanIfcEntities(bytes.slice().buffer, { disableWorkerScan: true });
  return {
    ids: sharedU32(entityRefs.map(ref => ref.expressId)),
    starts: sharedU32(entityRefs.map(ref => ref.byteOffset)),
    lengths: sharedU32(entityRefs.map(ref => ref.byteLength)),
  };
}

/** Parse through WorkerParser + parser.worker with the pre-pass index handoff. */
async function parseThroughWorker(bytes: Uint8Array, lazyIndexes: boolean | undefined): Promise<IfcDataStore> {
  const source = new SharedArrayBuffer(bytes.byteLength);
  new Uint8Array(source).set(bytes);
  const { ids, starts, lengths } = await prePassColumns(bytes);
  const parser = new WorkerParser({ workerUrl: 'stub://parser.worker' });
  const parsed = parser.parseColumnar(source, {
    waitForEntityIndex: true,
    ...(lazyIndexes === undefined ? {} : { lazyIndexes }),
  });
  parser.setEntityIndex(ids, starts, lengths, 0, 0);
  return parsed;
}

function expectPlainMaps(store: IfcDataStore): void {
  expect(store.entityIndex.byType.constructor).toBe(Map);
  for (const name of ON_DEMAND_MAPS) {
    const map = store[name];
    if (map !== undefined) expect(map.constructor, name).toBe(Map);
  }
}

describe.skipIf(!fixture)('lazyIndexes opt-in on a real model (AC20-FZK-Haus)', () => {
  it('leaves the default load on plain Maps and gives the opt-in the same contents', async () => {
    const bytes = Uint8Array.from(readFileSync(fixture!));

    const ordinary = await new IfcParser().parseColumnar(bytes.slice().buffer, { disableWorkerScan: true });
    expectPlainMaps(ordinary);
    // In-process pre-pass columns (the parser worker's own input shape).
    const inProcess = await new IfcParser().parseColumnar(bytes.slice().buffer, {
      disableWorkerScan: true, preScannedEntityIndex: await prePassColumns(bytes),
    });
    expectPlainMaps(inProcess);
    expect([...inProcess.entityIndex.byType]).toEqual([...ordinary.entityIndex.byType]);

    const flagOff = await parseThroughWorker(bytes, undefined);
    const flagFalse = await parseThroughWorker(bytes, false);
    for (const store of [flagOff, flagFalse]) {
      expectPlainMaps(store);
      // Owned copies, never the borrowed pre-pass SharedArrayBuffers.
      const byId = compactEntityIndexToColumns(store.entityIndex.byId as CompactEntityIndex);
      expect(byId.expressIds.buffer).toBeInstanceOf(ArrayBuffer);
      expect([...store.entityIndex.byType]).toEqual([...ordinary.entityIndex.byType]);
    }
    expect(flagOff.onDemandPropertyMap?.size).toBeGreaterThan(0);
    expect(flagOff.onDemandQuantityMap?.size).toBeGreaterThan(0);
    expect(flagOff.onDemandMaterialMap?.size).toBeGreaterThan(0);

    const optIn = await parseThroughWorker(bytes, true);
    expect(optIn.entityIndex.byType).toBeInstanceOf(LazyByTypeMap);
    expect(optIn.onDemandPropertyMap).toBeInstanceOf(LazyPackedIdListMap);

    expect(optIn.entityIndex.byType.size).toBe(flagOff.entityIndex.byType.size);
    expect([...optIn.entityIndex.byType.keys()]).toEqual([...flagOff.entityIndex.byType.keys()]);
    for (const key of flagOff.entityIndex.byType.keys()) {
      expect(optIn.entityIndex.byType.get(key), key).toEqual(flagOff.entityIndex.byType.get(key));
    }
    expect([...optIn.entityIndex.byType]).toEqual([...flagOff.entityIndex.byType]);
    for (const name of ON_DEMAND_MAPS) {
      const expected = flagOff[name];
      const actual = optIn[name];
      expect(actual?.size ?? 0, name).toBe(expected?.size ?? 0);
      expect([...(actual?.keys() ?? [])], name).toEqual([...(expected?.keys() ?? [])]);
      expect([...(actual ?? [])], name).toEqual([...(expected ?? [])]);
    }
  }, 120_000);
});
