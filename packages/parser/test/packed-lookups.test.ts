/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '../src/index.js';
import type { IfcDataStore } from '../src/columnar-parser.js';
import { defineOnFirstRead, packIdPairs, unpackIdPairs } from '../src/packed-id-pairs.js';
import { WorkerIndexPublisher, WorkerIndexReceiver } from '../src/worker-index-publication.js';
import type { WorkerStorePayload } from '../src/worker-index-types.js';

const ON_DEMAND = ['onDemandPropertyMap', 'onDemandQuantityMap', 'onDemandMaterialMap'] as const;

/** Two storeys, listed so that no lookup is filled in ascending id order. */
function source(): ArrayBuffer {
  const id = (n: number) => `'0YvCT2_$X3_xJG3rzD8L${String(n).padStart(2, '0')}'`;
  return new TextEncoder().encode(['ISO-10303-21;', 'HEADER;', 'ENDSEC;', 'DATA;',
    `#1=IFCPROJECT(${id(1)},$,'Project',$,$,$,$,$,$);`,
    `#2=IFCSITE(${id(2)},$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
    `#3=IFCBUILDING(${id(3)},$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);`,
    `#4=IFCBUILDINGSTOREY(${id(4)},$,'Level 0',$,$,$,$,$,.ELEMENT.,0.);`,
    `#5=IFCBUILDINGSTOREY(${id(5)},$,'Level 1',$,$,$,$,$,.ELEMENT.,3.);`,
    `#6=IFCRELAGGREGATES(${id(6)},$,$,$,#1,(#2));`,
    `#7=IFCRELAGGREGATES(${id(7)},$,$,$,#2,(#3));`,
    `#8=IFCRELAGGREGATES(${id(8)},$,$,$,#3,(#5,#4));`,
    `#9=IFCWALL(${id(9)},$,'Wall',$,$,$,$,$,$);`,
    `#10=IFCWALL(${id(10)},$,'Upper wall',$,$,$,$,$,$);`,
    `#11=IFCRELCONTAINEDINSPATIALSTRUCTURE(${id(11)},$,$,$,(#10),#5);`,
    `#12=IFCRELCONTAINEDINSPATIALSTRUCTURE(${id(12)},$,$,$,(#9),#4);`,
    "#13=IFCPROPERTYSINGLEVALUE('Example',$,IFCLABEL('present'),$);",
    `#14=IFCPROPERTYSET(${id(14)},$,'Pset_Example',$,(#13));`,
    `#15=IFCRELDEFINESBYPROPERTIES(${id(15)},$,$,$,(#10,#9),#14);`,
    "#16=IFCQUANTITYLENGTH('Length',$,$,4.);",
    `#17=IFCELEMENTQUANTITY(${id(17)},$,'Qto_Example',$,$,(#16));`,
    `#18=IFCRELDEFINESBYPROPERTIES(${id(18)},$,$,$,(#10),#17);`,
    "#19=IFCMATERIAL('Concrete');",
    `#20=IFCRELASSOCIATESMATERIAL(${id(20)},$,$,$,(#10,#9),#19);`,
    'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n')).buffer as ArrayBuffer;
}

/** Hand both stores across a cloned, transferring worker boundary, as `parser.worker.ts` does. */
async function handoff(packLookups: boolean, change?: (full: IfcDataStore) => IfcDataStore) {
  const publisher = new WorkerIndexPublisher('packed-index-v1', packLookups);
  const receiver = new WorkerIndexReceiver();
  const payloads: WorkerStorePayload[] = [];
  let partial: IfcDataStore | undefined;
  const send = (store: IfcDataStore, final: boolean): IfcDataStore => {
    const { payload, transfers } = publisher.serialize(store, final);
    const received = structuredClone(payload, { transfer: transfers });
    payloads.push(received);
    if (!final) { receiver.capturePartial(received); publisher.publishedPartial(store); }
    return receiver.hydrate(received, store.source);
  };
  const full = await new IfcParser().parseColumnar(source(), {
    disableWorkerScan: true, onSpatialReady: (early) => { partial = send(early, false); },
  });
  return { partial: partial!, complete: send(change ? change(full) : full, true), payloads };
}

/** Everything a consumer can read from the lookups the packed transport replaces. */
function readable(store: IfcDataStore) {
  const { forward, inverse } = store.relationships;
  const hierarchy = store.spatialHierarchy!;
  const ids = Array.from({ length: 22 }, (_, i) => i);
  return {
    onDemand: ON_DEMAND.map((name) => [name, [...(store[name] ?? [])]]),
    properties: ids.map((id) => store.getProperties(id)),
    quantities: ids.map((id) => store.getQuantities(id)),
    edges: [forward, inverse].map((half) => ({
      offsets: [...half.offsets], counts: [...half.counts], edges: ids.map((id) => half.getEdges(id)),
    })),
    elementToStorey: [...hierarchy.elementToStorey],
    elementToContainer: [...hierarchy.elementToContainer!],
    paths: ids.map((id) => hierarchy.getPath(id).map((node) => node.expressId)),
  };
}

describe('packed lookups on the parser worker transport', () => {
  it('hydrates both publications to what the map and pair-array transport gives', async () => {
    const packed = await handoff(true);
    const plain = await handoff(false);
    const reference = await new IfcParser().parseColumnar(source(), { disableWorkerScan: true });
    expect(readable(packed.partial)).toEqual(readable(plain.partial));
    expect(readable(packed.complete)).toEqual(readable(plain.complete));
    expect(readable(packed.complete)).toEqual(readable(reference));
    for (const name of ON_DEMAND) expect(packed.complete[name]?.constructor, name).toBe(Map);
    expect(packed.complete.spatialHierarchy!.elementToStorey.constructor).toBe(Map);
    expect(packed.complete.onDemandPropertyMap!.size).toBe(2);
    expect(packed.complete.onDemandQuantityMap!.size).toBe(1);
  });

  it('leaves no per-element entry for structured clone to rebuild', async () => {
    const { payloads } = await handoff(true);
    expect(payloads).toHaveLength(2);
    for (const payload of payloads) {
      const { relationships: { forward, inverse }, spatialHierarchy } = payload;
      expect(forward.offsets.size + forward.counts.size + inverse.offsets.size + inverse.counts.size).toBe(0);
      expect(spatialHierarchy!.elementToStorey).toEqual([]);
      expect(spatialHierarchy!.elementToContainer).toBeUndefined();
      for (const name of ON_DEMAND) expect(payload[name], name).toEqual([]);
    }
    expect(payloads[1].packedOnDemand?.property?.keys).toHaveLength(2);
  });

  it('keeps the complete store independent of edits to the partial one', async () => {
    const { partial, complete } = await handoff(true);
    partial.spatialHierarchy!.elementToStorey.set(9, 5);
    partial.spatialHierarchy!.elementToContainer!.delete(10);
    expect(complete.spatialHierarchy!.elementToStorey.get(9)).toBe(4);
    expect(complete.spatialHierarchy!.elementToContainer!.get(10)).toBe(5);
  });

  it('sends the pairs themselves when a lookup holds a value no u32 column can', async () => {
    const { complete, payloads } = await handoff(true, (full) => {
      const elementToStorey = new Map(full.spatialHierarchy!.elementToStorey).set(-3, 4);
      const onDemandPropertyMap = new Map(full.onDemandPropertyMap).set(9, [14, -1]);
      return { ...full, onDemandPropertyMap, spatialHierarchy: { ...full.spatialHierarchy!, elementToStorey } };
    });
    expect(payloads[1].spatialHierarchy!.packedElementToStorey).toBeUndefined();
    expect(payloads[1].packedOnDemand).toBeUndefined();
    expect(complete.spatialHierarchy!.elementToStorey.get(-3)).toBe(4);
    expect(complete.onDemandPropertyMap!.get(9)).toEqual([14, -1]);
    expect(complete.onDemandQuantityMap!.size).toBe(1);
  });
});

describe('packed id pairs', () => {
  it('keeps insertion order and the u32 bounds', () => {
    const map = new Map([[9, 1], [0, 0xffff_ffff], [0xffff_ffff, 0]]);
    expect([...unpackIdPairs(packIdPairs(map)!)]).toEqual([...map]);
    for (const [key, value] of [[1.5, 1], [1, -1], [0x1_0000_0000, 1], [1, NaN], [1, -0]]) {
      expect(packIdPairs(new Map([[key, value]]))).toBeUndefined();
    }
    expect(() => unpackIdPairs({ keys: new Uint32Array(2), values: new Uint32Array(1) })).toThrow('Invalid packed id pair columns');
  });

  it('defines a property that is built once, and copied, cloned and assigned like any other', () => {
    let builds = 0;
    const make = () => {
      const target: { ids: number[] } = { ids: [] };
      defineOnFirstRead(target, 'ids', () => { builds += 1; return [1, 2]; });
      return target;
    };
    const target = make();
    expect(Object.keys(target)).toEqual(['ids']);
    expect(builds).toBe(0);
    expect(target.ids).toBe(target.ids);
    expect(builds).toBe(1);
    expect(structuredClone(make())).toEqual({ ids: [1, 2] });
    expect({ ...make() }).toEqual({ ids: [1, 2] });
    const assigned = make();
    builds = 0;
    assigned.ids = [7];
    expect(assigned.ids).toEqual([7]);
    expect(builds).toBe(0);
  });
});
