/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as parserIndex from '../src/index.js';
import { IfcParser } from '../src/index.js';
import type { IfcDataStore } from '../src/columnar-parser.js';
import { compactEntityIndexToColumns } from '../src/compact-entity-index-transport.js';
import { CompactEntityIndex } from '../src/compact-entity-index.js';
import * as publication from '../src/worker-index-publication.js';
import { WorkerIndexPublisher, WorkerIndexReceiver } from '../src/worker-index-publication.js';
import { toTransport } from '../src/data-store-transport.js';
import { contiguousSourceBytes } from '../src/source-bytes.js';
import { WorkerParser } from '../src/worker-parser.js';

function source(name = 'Wall-A'): ArrayBuffer {
  return new TextEncoder().encode('ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n'
    + `#1=IFCWALL('0YvCT2_$X3_xJG3rzD8L_8',$,'${name}',$,$,$,$,$,$);\n`
    + "#2=IFCPROPERTYSINGLEVALUE('Example',$,IFCLABEL('present'),$);\n"
    + "#3=IFCPROPERTYSET('0YvCT2_$X3_xJG3rzD8L_9',$,'Pset_Example',$,(#2));\n"
    + "#4=IFCRELDEFINESBYPROPERTIES('0YvCT2_$X3_xJG3rzD8L_A',$,$,$,(#1),#3);\n"
    + 'ENDSEC;\nEND-ISO-10303-21;\n').buffer as ArrayBuffer;
}

describe('immutable worker index publication (#3985)', () => {
  let store: IfcDataStore;
  beforeAll(async () => { store = await new IfcParser().parseColumnar(source(), { disableWorkerScan: true }); });

  it('preserves every generic number and byType insertion/list order', () => {
    const numbers = [0, -0, 0xffffffff, 0x100000000, -1, 1.5, NaN, Infinity, -Infinity];
    const generic = { ...store, entityIndex: { ...store.entityIndex, byType: new Map([
      ['ARBITRARY', numbers], ['SECOND', [3, 1, 3]],
    ]) } };
    const envelope = new WorkerIndexPublisher(true).serialize(generic, true);
    const hydrated = new WorkerIndexReceiver().hydrate(structuredClone(envelope.payload), store.source);
    const actual = hydrated.entityIndex.byType.get('ARBITRARY')!;
    expect(actual.length).toBe(numbers.length);
    numbers.forEach((value, i) => expect(Object.is(actual[i], value)).toBe(true));
    expect([...hydrated.entityIndex.byType.keys()]).toEqual(['ARBITRARY', 'SECOND']);
    expect(hydrated.entityIndex.byType.get('SECOND')).toEqual([3, 1, 3]);
    expect(toTransport(generic).payload.entityIndex.byType[0][1]).toEqual(numbers);
  });

  it('keeps legacy requests/envelopes complete and never references an unpublished index', () => {
    for (const enabled of [false, true]) {
      const envelope = new WorkerIndexPublisher(enabled).serialize(store, true);
      const receiver = new WorkerIndexReceiver();
      const rebuilt = receiver.hydrate(structuredClone(envelope.payload), store.source);
      expect(rebuilt.getEntity(1)).toEqual(store.getEntity(1));
      expect(rebuilt.getProperties(1)).toEqual(store.getProperties(1));
    }
  });

  it('publishes a full index when the canonical primary index is replaced', () => {
    const publisher = new WorkerIndexPublisher(true);
    publisher.publishedPartial(store);
    const columns = compactEntityIndexToColumns(store.entityIndex.byId as CompactEntityIndex);
    const replaced = { ...store, entityIndex: { ...store.entityIndex, byId: new CompactEntityIndex(
      columns.expressIds.slice(), columns.byteOffsets.slice(), columns.byteLengths.slice(),
      columns.typeIndices.slice(), [...columns.typeStrings],
    ) } };
    const final = publisher.serialize(replaced, true);
    const rebuilt = new WorkerIndexReceiver().hydrate(structuredClone(final.payload), store.source);
    expect(rebuilt.getEntity(1)).toEqual(store.getEntity(1));
  });

  it('marks only the spatial-ready store as pending relationships, through the worker hand-off too (#9192)', async () => {
    for (const enabled of [false, true]) {
      let early: IfcDataStore | undefined;
      const full = await new IfcParser().parseColumnar(source(), { disableWorkerScan: true, onSpatialReady: value => { early = value; } });
      expect(early?.relationshipsPending).toBe(true);
      expect(full.relationshipsPending).toBeUndefined();
      const publisher = new WorkerIndexPublisher(enabled);
      const receiver = new WorkerIndexReceiver();
      const partialPayload = structuredClone(publisher.serialize(early!, false).payload);
      receiver.capturePartial(partialPayload);
      publisher.publishedPartial(early!);
      expect(receiver.hydrate(partialPayload, early!.source).relationshipsPending).toBe(true);
      const completed = receiver.hydrate(structuredClone(publisher.serialize(full, true).payload), full.source);
      expect(completed.relationshipsPending).toBeUndefined();
      expect('relationshipsPending' in completed).toBe(false);
    }
  });

  it('keeps overlapping model IDs and source accessors isolated across receiver sessions', async () => {
    const other = await new IfcParser().parseColumnar(source('Wall-B'), { disableWorkerScan: true });
    const results = [store, other].map(model => {
      const publisher = new WorkerIndexPublisher(true);
      const receiver = new WorkerIndexReceiver();
      receiver.capturePartial(structuredClone(publisher.serialize(model, false).payload));
      publisher.publishedPartial(model);
      return receiver.hydrate(structuredClone(publisher.serialize(model, true).payload), model.source);
    });
    expect(results[0].getEntity(1)).toEqual(store.getEntity(1));
    expect(results[1].getEntity(1)).toEqual(other.getEntity(1));
    expect(results[0].getEntity(1)).not.toEqual(results[1].getEntity(1));
    expect(results[0].source).not.toBe(results[1].source);
  });

  it('retains complete deferred property/reference access through real transfers', async () => {
    const input = source();
    const publisher = new WorkerIndexPublisher(true);
    const receiver = new WorkerIndexReceiver();
    const sourceBytes = contiguousSourceBytes(new Uint8Array(input));
    let partial: IfcDataStore | undefined;
    const parsed = await new IfcParser().parseColumnar(input, {
      disableWorkerScan: true, deferPropertyAtomIndex: true,
      onSpatialReady: early => {
        const envelope = publisher.serialize(early, false);
        const payload = structuredClone(envelope.payload, { transfer: envelope.transfers });
        receiver.capturePartial(payload);
        partial = receiver.hydrate(payload, sourceBytes);
        publisher.publishedPartial(early);
      },
    });
    const expectedProperties = parsed.getProperties(1);
    expect(expectedProperties.length).toBeGreaterThan(0);
    const workerColumns = compactEntityIndexToColumns(parsed.entityIndex.byId as CompactEntityIndex);
    expect(workerColumns.expressIds.byteLength).toBeGreaterThan(0);
    const envelope = publisher.serialize(parsed, true);
    const finalPayload = structuredClone(envelope.payload, { transfer: envelope.transfers });
    // The final message references main's earlier seed; the original worker
    // backing is disposed by the SAME transfer even though absent from payload.
    for (const column of [workerColumns.expressIds, workerColumns.byteOffsets,
      workerColumns.byteLengths, workerColumns.typeIndices]) expect(column.byteLength).toBe(0);
    const final = receiver.hydrate(finalPayload, sourceBytes);
    expect(final.deferredEntityIndex?.get(2)).toBeDefined();
    expect(final.entityIndex.byId.get(2)).toBeUndefined();
    expect(final.getProperties(1)).toEqual(expectedProperties);
    expect(final.getEntity(3)).toBeDefined();
    expect(partial!.entityIndex.byId.get(1)).toEqual(final.entityIndex.byId.get(1));
    expect(final.source).toBe(partial!.source);
    expect(final.entityIndex.byId).not.toBe(partial!.entityIndex.byId);
  });

  it('publishes columns-by-type-v1 with lazy byType and packed CSR on-demand maps from pre-scanned columns', async () => {
    const input = source();
    const text = new TextDecoder().decode(input);
    const ids: number[] = [];
    const starts: number[] = [];
    const lengths: number[] = [];
    const typeStrings = ['IFCWALL', 'IFCPROPERTYSINGLEVALUE', 'IFCPROPERTYSET', 'IFCRELDEFINESBYPROPERTIES'];
    const typeIndices: number[] = [];
    for (const m of text.matchAll(/^#(\d+)=([A-Z0-9_]+)\([^;\n]*;/gm)) {
      ids.push(Number(m[1]));
      starts.push(m.index!);
      lengths.push(m[0].length);
      typeIndices.push(typeStrings.indexOf(m[2]));
    }
    const colStore = await new IfcParser().parseColumnar(input, {
      disableWorkerScan: true,
      lazyIndexes: true,
      preScannedEntityIndex: {
        ids: Uint32Array.from(ids),
        starts: Uint32Array.from(starts),
        lengths: Uint32Array.from(lengths),
        typeIndices: Uint16Array.from(typeIndices),
        typeStrings,
        oversizedIdCount: 0,
        malformedRecordCount: 0,
      },
    });
    const publisher = new WorkerIndexPublisher('columns-by-type-v1');
    const receiver = new WorkerIndexReceiver();
    const envelope = publisher.serialize(colStore, true);
    expect('format' in envelope.payload.entityIndex && envelope.payload.entityIndex.format).toBe('columns-by-type-v1');
    expect(envelope.payload.packedOnDemand?.property?.keys.length).toBeGreaterThan(0);
    const payload = structuredClone(envelope.payload, { transfer: envelope.transfers });
    const hydrated = receiver.hydrate(payload, colStore.source);
    expect(hydrated.entityIndex.byType.has('IFCWALL')).toBe(true);
    expect(hydrated.entityIndex.byType.get('IFCWALL')).toEqual([1]);
    expect(hydrated.onDemandPropertyMap?.has(1)).toBe(true);
    expect(hydrated.onDemandPropertyMap?.get(1)).toEqual([3]);
    expect(hydrated.getProperties(1)).toEqual(store.getProperties(1));
  });

  it('keeps packed-index-v1 wire format free of packedOnDemand and retains legacy onDemand arrays', () => {
    const publisher = new WorkerIndexPublisher('packed-index-v1');
    const envelope = publisher.serialize(store, true);
    expect('format' in envelope.payload.entityIndex && envelope.payload.entityIndex.format).toBe('packed-index-v1');
    expect(envelope.payload.packedOnDemand).toBeUndefined();
    expect(envelope.payload.onDemandPropertyMap.length).toBeGreaterThan(0);
    const hydrated = new WorkerIndexReceiver().hydrate(structuredClone(envelope.payload), store.source);
    expect(hydrated.getProperties(1)).toEqual(store.getProperties(1));
  });

  it('supports two-phase partial -> published-index-v1 -> complete on columns-by-type-v1 with deferred atoms', async () => {
    const input = source();
    const text = new TextDecoder().decode(input);
    const ids: number[] = [];
    const starts: number[] = [];
    const lengths: number[] = [];
    const typeStrings = ['IFCWALL', 'IFCPROPERTYSINGLEVALUE', 'IFCPROPERTYSET', 'IFCRELDEFINESBYPROPERTIES'];
    const typeIndices: number[] = [];
    for (const m of text.matchAll(/^#(\d+)=([A-Z0-9_]+)\([^;\n]*;/gm)) {
      ids.push(Number(m[1]));
      starts.push(m.index!);
      lengths.push(m[0].length);
      typeIndices.push(typeStrings.indexOf(m[2]));
    }
    const publisher = new WorkerIndexPublisher('columns-by-type-v1');
    const receiver = new WorkerIndexReceiver();
    const sourceBytes = contiguousSourceBytes(new Uint8Array(input));
    let partial: IfcDataStore | undefined;
    const parsed = await new IfcParser().parseColumnar(input, {
      disableWorkerScan: true,
      lazyIndexes: true,
      deferPropertyAtomIndex: true,
      preScannedEntityIndex: {
        ids: Uint32Array.from(ids),
        starts: Uint32Array.from(starts),
        lengths: Uint32Array.from(lengths),
        typeIndices: Uint16Array.from(typeIndices),
        typeStrings,
        oversizedIdCount: 0,
        malformedRecordCount: 0,
      },
      onSpatialReady: early => {
        const envelope = publisher.serialize(early, false);
        expect('format' in envelope.payload.entityIndex && envelope.payload.entityIndex.format).toBe('columns-by-type-v1');
        const payload = structuredClone(envelope.payload, { transfer: envelope.transfers });
        receiver.capturePartial(payload);
        partial = receiver.hydrate(payload, sourceBytes);
        publisher.publishedPartial(early);
      },
    });
    const finalEnv = publisher.serialize(parsed, true);
    expect('format' in finalEnv.payload.entityIndex && finalEnv.payload.entityIndex.format).toBe('published-index-v1');
    expect(finalEnv.payload.packedOnDemand?.property?.keys.length).toBeGreaterThan(0);
    const finalPayload = structuredClone(finalEnv.payload, { transfer: finalEnv.transfers });
    const final = receiver.hydrate(finalPayload, sourceBytes);

    // Mutate early hydrated store and verify complete isolation from final store.
    partial!.entityIndex.byType.set('IFCWALL', [999]);
    expect(final.entityIndex.byType.get('IFCWALL')).toEqual([1]);
    expect(final.deferredEntityIndex?.has(2)).toBe(true);
    expect(final.entityIndex.byId.has(2)).toBe(false);
    expect(final.getProperties(1)).toEqual(store.getProperties(1));
  });

  it('rejects columns-by-type-v1 payloads with mismatched byId column lengths or out-of-range typeIndices', () => {
    const envelope = new WorkerIndexPublisher('columns-by-type-v1').serialize(store, true);
    const badPayload = structuredClone(envelope.payload);
    const cols = compactEntityIndexToColumns(store.entityIndex.byId as CompactEntityIndex);
    badPayload.entityIndex = {
      format: 'columns-by-type-v1',
      byId: { ...cols, byteOffsets: new Uint32Array(0) },
      names: ['IFCWALL'],
    };
    expect(() => new WorkerIndexReceiver().hydrate(badPayload, store.source)).toThrow(/column lengths/);

    const badTypeIdx = structuredClone(envelope.payload);
    const oobTypeIndices = cols.typeIndices.slice();
    oobTypeIndices[0] = cols.typeStrings.length;
    badTypeIdx.entityIndex = {
      format: 'columns-by-type-v1',
      byId: { ...cols, typeIndices: oobTypeIndices },
      names: ['IFCWALL'],
    };
    expect(() => new WorkerIndexReceiver().hydrate(badTypeIdx, store.source)).toThrow(/typeIndices out of range/);
  });

  it('materializes cold LazyByTypeMap in a single pass for toTransport and publishedPartial fallback, and checks pristineness once per serialize', () => {
    expect(parserIndex.LazyByTypeMap).toBeDefined();
    const LazyByTypeCtor = parserIndex.LazyByTypeMap;
    const cols = compactEntityIndexToColumns(store.entityIndex.byId as CompactEntityIndex);
    const lazy = new LazyByTypeCtor(cols);
    let materializeAllCalls = 0;
    const origMaterializeAll = lazy.materializeAll.bind(lazy);
    lazy.materializeAll = () => { materializeAllCalls++; origMaterializeAll(); };

    const lazyStore: IfcDataStore = {
      ...store,
      entityIndex: { ...store.entityIndex, byType: lazy },
    };
    const transport = toTransport(lazyStore);
    expect(materializeAllCalls).toBe(1);
    expect(transport.payload.entityIndex.byType.length).toBeGreaterThan(0);

    // Mutated LazyByTypeMap passed directly to publishedPartial calls materializeAll() once.
    const lazyFallback = new LazyByTypeCtor(cols);
    lazyFallback.set('EXTRA_TYPE', [999]);
    let fallbackMatCalls = 0;
    const origFallbackMat = lazyFallback.materializeAll.bind(lazyFallback);
    lazyFallback.materializeAll = () => { fallbackMatCalls++; origFallbackMat(); };
    new WorkerIndexPublisher('columns-by-type-v1').publishedPartial({
      ...store,
      entityIndex: { ...store.entityIndex, byType: lazyFallback },
    });
    expect(fallbackMatCalls).toBe(1);

    // serialize() checks isPristineColumnsView at most once per call (no duplicate check inside packIndex).
    const lazyOnce = new LazyByTypeCtor(cols);
    let pristineChecks = 0;
    const desc = Object.getOwnPropertyDescriptor(LazyByTypeCtor.prototype, 'isPristineColumnsView')!;
    Object.defineProperty(lazyOnce, 'isPristineColumnsView', {
      get() {
        pristineChecks++;
        return desc.get!.call(this);
      },
    });
    const env = new WorkerIndexPublisher('columns-by-type-v1').serialize({
      ...store,
      entityIndex: { ...store.entityIndex, byType: lazyOnce },
    }, true);
    expect('format' in env.payload.entityIndex && env.payload.entityIndex.format).toBe('columns-by-type-v1');
    expect(pristineChecks).toBe(1);
  });

  it('does not drop in-place edits on materialized LazyByTypeMap or LazyPackedIdListMap during publish', async () => {
    const input = source();
    const text = new TextDecoder().decode(input);
    const ids: number[] = [];
    const starts: number[] = [];
    const lengths: number[] = [];
    const typeStrings = ['IFCWALL', 'IFCPROPERTYSINGLEVALUE', 'IFCPROPERTYSET', 'IFCRELDEFINESBYPROPERTIES'];
    const typeIndices: number[] = [];
    for (const m of text.matchAll(/^#(\d+)=([A-Z0-9_]+)\([^;\n]*;/gm)) {
      ids.push(Number(m[1]));
      starts.push(m.index!);
      lengths.push(m[0].length);
      typeIndices.push(typeStrings.indexOf(m[2]));
    }
    const colStore = await new IfcParser().parseColumnar(input, {
      disableWorkerScan: true,
      lazyIndexes: true,
      preScannedEntityIndex: {
        ids: Uint32Array.from(ids),
        starts: Uint32Array.from(starts),
        lengths: Uint32Array.from(lengths),
        typeIndices: Uint16Array.from(typeIndices),
        typeStrings,
        oversizedIdCount: 0,
        malformedRecordCount: 0,
      },
    });
    const firstEnv = new WorkerIndexPublisher('columns-by-type-v1').serialize(colStore, true);
    const hydrated = new WorkerIndexReceiver().hydrate(structuredClone(firstEnv.payload), colStore.source);
    // Mutate cached arrays in place on both lazy map types.
    hydrated.entityIndex.byType.get('IFCWALL')!.push(777);
    hydrated.onDemandPropertyMap!.get(1)!.push(888);

    const repubEnv = new WorkerIndexPublisher('columns-by-type-v1').serialize(hydrated, true);
    expect('format' in repubEnv.payload.entityIndex && repubEnv.payload.entityIndex.format).toBe('packed-index-v1');
    const repub = new WorkerIndexReceiver().hydrate(structuredClone(repubEnv.payload), colStore.source);
    expect(repub.entityIndex.byType.get('IFCWALL')).toEqual([1, 777]);
    expect(repub.onDemandPropertyMap?.get(1)).toEqual([3, 888]);
  });

  it('preserves unsorted on-demand map insertion order across worker transport and omits order when sorted', async () => {
    const input = source();
    const parsed = await new IfcParser().parseColumnar(input, { disableWorkerScan: true });
    const unsortedProps = new Map<number, number[]>([[30, [100]], [10, [200]], [20, [300]]]);
    const sortedQty = new Map<number, number[]>([[10, [1]], [20, [2]]]);
    const storeWithUnsorted: IfcDataStore = {
      ...parsed,
      onDemandPropertyMap: unsortedProps,
      onDemandQuantityMap: sortedQty,
    };

    const env = new WorkerIndexPublisher('columns-by-type-v1').serialize(storeWithUnsorted, true);
    expect(env.payload.packedOnDemand?.property?.order).toBeDefined();
    expect(env.payload.packedOnDemand?.quantity?.order).toBeUndefined();
    // Inspect full ordered entries on a separate clone so `hydrated` stays completely unmaterialized before republication
    const firstInspect = new WorkerIndexReceiver().hydrate(structuredClone(env.payload), parsed.source);
    expect([...firstInspect.onDemandPropertyMap!.entries()]).toEqual([[30, [100]], [10, [200]], [20, [300]]]);
    expect([...firstInspect.onDemandQuantityMap!.entries()]).toEqual([[10, [1]], [20, [2]]]);
    const hydrated = new WorkerIndexReceiver().hydrate(structuredClone(env.payload, { transfer: env.transfers }), parsed.source);
    expect([...hydrated.onDemandPropertyMap!.keys()]).toEqual([30, 10, 20]);
    expect([...hydrated.onDemandQuantityMap!.keys()]).toEqual([10, 20]);

    // Pristine re-publication retains exact unsorted insertion order without materializing entries
    const env2 = new WorkerIndexPublisher('columns-by-type-v1').serialize(hydrated, true);
    expect(publication.LazyPackedIdListMap).toBeDefined();
    expect(hydrated.onDemandPropertyMap).toBeInstanceOf(publication.LazyPackedIdListMap);
    expect(hydrated.onDemandQuantityMap).toBeInstanceOf(publication.LazyPackedIdListMap);
    expect((hydrated.onDemandPropertyMap as { materializedCount?: number }).materializedCount).toBe(0);
    expect((hydrated.onDemandQuantityMap as { materializedCount?: number }).materializedCount).toBe(0);
    const hydrated2 = new WorkerIndexReceiver().hydrate(structuredClone(env2.payload, { transfer: env2.transfers }), parsed.source);
    expect([...hydrated2.onDemandPropertyMap!.entries()]).toEqual([[30, [100]], [10, [200]], [20, [300]]]);
    expect([...hydrated2.onDemandQuantityMap!.entries()]).toEqual([[10, [1]], [20, [2]]]);
  });

  it('forwards pre-interned typeIndices and typeStrings on both live and queued WorkerParser.setEntityIndex paths', () => {
    interface PostedMessage { type?: string; typeIndices?: Uint16Array; typeStrings?: string[] }
    const instances: Array<{ posted: PostedMessage[]; terminate(): void }> = [];
    class StubWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      posted: PostedMessage[] = [];
      constructor() { instances.push(this); }
      postMessage(msg: PostedMessage) { this.posted.push(msg); }
      terminate() {}
    }
    const g = globalThis as { Worker?: unknown };
    const savedWorker = g.Worker;
    const ids = new Uint32Array([1, 2]);
    const starts = new Uint32Array([0, 10]);
    const lengths = new Uint32Array([8, 8]);
    const typeIndices = new Uint16Array([0, 1]);
    const typeStrings = ['IFCWALL', 'IFCSLAB'];
    const entityIndexMsg = (w: { posted: PostedMessage[] }) => w.posted.find(m => m.type === 'set-entity-index')!;

    g.Worker = StubWorker;
    try {
      // Live path
      const liveParser = new WorkerParser({ workerUrl: 'stub://parser.worker' });
      liveParser.parseColumnar(new SharedArrayBuffer(64), {}).catch(() => {});
      const liveWorker = instances.at(-1)!;
      liveParser.setEntityIndex(ids, starts, lengths, 0, 0, typeIndices, typeStrings);
      expect(Array.from(entityIndexMsg(liveWorker).typeIndices ?? [])).toEqual([0, 1]);
      expect(entityIndexMsg(liveWorker).typeStrings).toEqual(['IFCWALL', 'IFCSLAB']);
      liveParser.terminate();

      // Queued path (arrives before worker exists)
      const beforeQueued = instances.length;
      const queuedParser = new WorkerParser({ workerUrl: 'stub://parser.worker' });
      queuedParser.setEntityIndex(ids, starts, lengths, 0, 0, typeIndices, typeStrings);
      expect(instances.length).toBe(beforeQueued);
      queuedParser.parseColumnar(new SharedArrayBuffer(64), {}).catch(() => {});
      const queuedWorker = instances.at(-1)!;
      expect(Array.from(entityIndexMsg(queuedWorker).typeIndices ?? [])).toEqual([0, 1]);
      expect(entityIndexMsg(queuedWorker).typeStrings).toEqual(['IFCWALL', 'IFCSLAB']);
      queuedParser.terminate();
    } finally {
      g.Worker = savedWorker;
    }
  });
});

// Archicad Haus contains real IfcRelDefinesByProperties and property atoms;
// IfcOpenHouse has no property associations and cannot exercise this contract.
// Looked up only under the repository (`tests/models`, fetched by `pnpm fixtures`):
// a path on one developer's disk would decide the outcome by whose machine runs it.
const fixtureCandidate = resolve(__dirname, '../../../tests/models/ara3d/AC20-FZK-Haus.ifc');
const fixture = existsSync(fixtureCandidate) ? fixtureCandidate : undefined;
if (!fixture) console.warn('skip: immutable transport real IFC fixture missing — run pnpm fixtures');
it.skipIf(!fixture)('retains real-model properties, all references and byType lists (#3985)', async () => {
  const input = Uint8Array.from(readFileSync(fixture!)).buffer;
  const publisher = new WorkerIndexPublisher(true);
  const receiver = new WorkerIndexReceiver();
  const parsed = await new IfcParser().parseColumnar(input, {
    disableWorkerScan: true, deferPropertyAtomIndex: true,
    onSpatialReady: early => {
      receiver.capturePartial(structuredClone(publisher.serialize(early, false).payload));
      publisher.publishedPartial(early);
    },
  });
  const rebuilt = receiver.hydrate(structuredClone(publisher.serialize(parsed, true).payload), parsed.source);
  expect([...rebuilt.entityIndex.byType]).toEqual([...parsed.entityIndex.byType]);
  for (const id of parsed.entityIndex.byId.keys()) expect(rebuilt.getEntity(id)).toEqual(parsed.getEntity(id));
  const propertyIds = [...parsed.onDemandPropertyMap!.keys()];
  expect(propertyIds.length).toBeGreaterThan(0);
  let propertySetCount = 0;
  for (const id of propertyIds) {
    const expected = parsed.getProperties(id);
    propertySetCount += expected.length;
    expect(rebuilt.getProperties(id)).toEqual(expected);
  }
  expect(propertySetCount).toBeGreaterThan(0);
  expect(rebuilt.deferredEntityIndex?.size).toBeGreaterThan(0);
}, 120_000);
