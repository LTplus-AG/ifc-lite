/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { RelationshipGraphBuilder, RelationshipType } from '@ifc-lite/data';
import { IfcParser } from './index.js';
import { indexPropertyRelationships } from './index-property-relationships.js';
import { newSelectionRelationshipIndex } from './selection-relationship-index.js';
import { directDefinedSetIds } from './defined-set-order.js';
import type { EntityRef } from './types.js';

const encoder = new TextEncoder();
const noYield = async () => {};
const guid = (id: number) => String(id).padStart(22, '0');

class CountingSet extends Set<number> {
  hasCalls = 0;
  override has(value: number): boolean {
    this.hasCalls++;
    return super.has(value);
  }
}

function buildRelBytes(lines: Array<{ expressId: number; text: string }>): {
  bytes: Uint8Array;
  refs: EntityRef[];
} {
  const chunks: Uint8Array[] = [];
  const refs: EntityRef[] = [];
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const { expressId, text } = lines[i];
    const encoded = encoder.encode(`${text}\n`);
    refs.push({
      expressId,
      type: 'IFCRELDEFINESBYPROPERTIES',
      byteOffset: offset,
      byteLength: encoded.byteLength - 1,
      lineNumber: i + 1,
    });
    chunks.push(encoded);
    offset += encoded.byteLength;
  }
  const bytes = new Uint8Array(offset);
  let pos = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return { bytes, refs };
}

async function measureDedupOps<T>(
  run: () => Promise<T> | T,
  ignoredSets: readonly object[] = [],
): Promise<{
  result: T;
  includesCalls: number;
  includesScanned: number;
  setHasCalls: number;
  setAddCalls: number;
}> {
  const originalIncludes = Array.prototype.includes;
  const originalSetHas = Set.prototype.has;
  const originalSetAdd = Set.prototype.add;
  let includesCalls = 0;
  let includesScanned = 0;
  let setHasCalls = 0;
  let setAddCalls = 0;
  const isIgnoredSet = (target: object): boolean => {
    for (let i = 0; i < ignoredSets.length; i++) {
      if (ignoredSets[i] === target) return true;
    }
    return false;
  };
  try {
    Array.prototype.includes = function (
      this: unknown[],
      searchElement: unknown,
      fromIndex?: number,
    ): boolean {
      includesCalls++;
      includesScanned += this.length;
      return originalIncludes.call(this, searchElement, fromIndex);
    };
    Set.prototype.has = function (
      this: Set<unknown>,
      value: unknown,
    ): boolean {
      if (!isIgnoredSet(this)) setHasCalls++;
      return originalSetHas.call(this, value);
    };
    Set.prototype.add = function (
      this: Set<unknown>,
      value: unknown,
    ) {
      if (!isIgnoredSet(this)) setAddCalls++;
      return originalSetAdd.call(this, value);
    };
    const result = await run();
    return { result, includesCalls, includesScanned, setHasCalls, setAddCalls };
  } finally {
    Array.prototype.includes = originalIncludes;
    Set.prototype.has = originalSetHas;
    Set.prototype.add = originalSetAdd;
  }
}

describe('property relationship indexing and direct set lookup (#15259)', () => {
  it('deduplicates large property and quantity set lists via Set promotion without quadratic includes scans', async () => {
    const count = 128;
    const psetIds = Array.from({ length: count }, (_, i) => 1001 + i);
    const qsetIds = Array.from({ length: count }, (_, i) => 2001 + i);
    const lines: Array<{ expressId: number; text: string }> = [];
    let relId = 5000;
    for (let i = 0; i < count; i++) {
      const pId = psetIds[i];
      lines.push({
        expressId: ++relId,
        text: `#${relId}=IFCRELDEFINESBYPROPERTIES('${guid(relId)}',$,$,$,(#10),#${pId});`,
      });
      if (i === 4 || i === 64 || i === count - 1) {
        lines.push({
          expressId: ++relId,
          text: `#${relId}=IFCRELDEFINESBYPROPERTIES('${guid(relId)}',$,$,$,(#10),#${psetIds[0]});`,
        });
        lines.push({
          expressId: ++relId,
          text: `#${relId}=IFCRELDEFINESBYPROPERTIES('${guid(relId)}',$,$,$,(#10),#${pId});`,
        });
      }
      const qId = qsetIds[i];
      lines.push({
        expressId: ++relId,
        text: `#${relId}=IFCRELDEFINESBYPROPERTIES('${guid(relId)}',$,$,$,(#10),#${qId});`,
      });
      if (i === 4 || i === 64 || i === count - 1) {
        lines.push({
          expressId: ++relId,
          text: `#${relId}=IFCRELDEFINESBYPROPERTIES('${guid(relId)}',$,$,$,(#10),#${qsetIds[0]});`,
        });
        lines.push({
          expressId: ++relId,
          text: `#${relId}=IFCRELDEFINESBYPROPERTIES('${guid(relId)}',$,$,$,(#10),#${qId});`,
        });
      }
    }

    const { bytes, refs } = buildRelBytes(lines);
    const propertySetIds = new Set(psetIds);
    const quantitySetIds = new Set(qsetIds);
    const typeIds = new Set<number>();
    const graph = new RelationshipGraphBuilder();
    const index = newSelectionRelationshipIndex();
    const { result, includesCalls, includesScanned, setHasCalls, setAddCalls } =
      await measureDedupOps(
        () =>
          indexPropertyRelationships(
            bytes,
            refs,
            { propertySetIds, quantitySetIds },
            graph,
            typeIds,
            index,
            noYield,
          ),
        [propertySetIds, quantitySetIds, typeIds],
      );

    const linearLimit = 8;
    const postPromotionDupsPerKind = 4; // 2 duplicates at i = 64 and 2 at i = count - 1
    expect(result.onDemandPropertyMap.get(10)).toEqual(psetIds);
    expect(result.onDemandQuantityMap.get(10)).toEqual(qsetIds);
    expect(index.typeRows).toBe(refs.length);
    expect(index.unverifiedTypeRows).toEqual([]);
    expect(index.missing).toEqual([]);
    expect(includesCalls).toBe(0);
    expect(includesScanned).toBe(0);
    expect(setHasCalls).toBe((count - linearLimit + postPromotionDupsPerKind) * 2);
    expect(setAddCalls).toBe(count * 2);

    // At or below 8 targets, stay on the linear path with no Set promotion.
    const smallIds = psetIds.slice(0, linearLimit);
    const smallLines: Array<{ expressId: number; text: string }> = [];
    let smallRelId = 9000;
    for (let i = 0; i < smallIds.length; i++) {
      smallLines.push({
        expressId: ++smallRelId,
        text: `#${smallRelId}=IFCRELDEFINESBYPROPERTIES('${guid(smallRelId)}',$,$,$,(#11),#${smallIds[i]});`,
      });
      if (i === 3) {
        smallLines.push({
          expressId: ++smallRelId,
          text: `#${smallRelId}=IFCRELDEFINESBYPROPERTIES('${guid(smallRelId)}',$,$,$,(#11),#${smallIds[0]});`,
        });
      }
    }
    const small = buildRelBytes(smallLines);
    const smallPsets = new Set(smallIds);
    const smallQsets = new Set<number>();
    const smallTypes = new Set<number>();
    const smallMeasured = await measureDedupOps(
      () =>
        indexPropertyRelationships(
          small.bytes,
          small.refs,
          { propertySetIds: smallPsets, quantitySetIds: smallQsets },
          new RelationshipGraphBuilder(),
          smallTypes,
          newSelectionRelationshipIndex(),
          noYield,
        ),
      [smallPsets, smallQsets, smallTypes],
    );
    expect(smallMeasured.result.onDemandPropertyMap.get(11)).toEqual(smallIds);
    expect(smallMeasured.includesCalls).toBe(0);
    expect(smallMeasured.includesScanned).toBe(0);
    expect(smallMeasured.setHasCalls).toBe(0);
    expect(smallMeasured.setAddCalls).toBe(0);
  });

  it('skips type-definition scans when typeIds is empty and avoids per-row Set allocations for occurrence rows', async () => {
    const rowCount = 64;
    const multiMemberLines = Array.from({ length: rowCount }, (_, i) => {
      const id = 6001 + i;
      return {
        expressId: id,
        text: `#${id}=IFCRELDEFINESBYPROPERTIES('${guid(id)}',$,$,$,(#10,#11),#1001);`,
      };
    });
    const multi = buildRelBytes(multiMemberLines);
    const emptyTypes = new CountingSet();
    await indexPropertyRelationships(
      multi.bytes,
      multi.refs,
      { propertySetIds: new Set([1001]), quantitySetIds: new Set<number>() },
      new RelationshipGraphBuilder(),
      emptyTypes,
      newSelectionRelationshipIndex(),
      noYield,
    );
    expect(emptyTypes.hasCalls).toBe(0);

    const singleMemberLines = Array.from({ length: rowCount }, (_, i) => {
      const id = 7001 + i;
      const member = 100 + i;
      return {
        expressId: id,
        text: `#${id}=IFCRELDEFINESBYPROPERTIES('${guid(id)}',$,$,$,(#${member}),#1001);`,
      };
    });
    const single = buildRelBytes(singleMemberLines);
    const singlePsets = new Set([1001]);
    const singleQsets = new Set<number>();
    const singleGraph = new RelationshipGraphBuilder();
    const unmatchedTypes = new CountingSet([9999]);
    const index = newSelectionRelationshipIndex();
    const setAddSpy = vi.spyOn(Set.prototype, 'add');
    let setAdds = 0;
    try {
      setAddSpy.mockClear();
      const out = await indexPropertyRelationships(
        single.bytes,
        single.refs,
        { propertySetIds: singlePsets, quantitySetIds: singleQsets },
        singleGraph,
        unmatchedTypes,
        index,
        noYield,
      );
      setAdds = setAddSpy.mock.calls.length;
      expect(out.onDemandPropertyMap.size).toBe(rowCount);
    } finally {
      setAddSpy.mockRestore();
    }
    expect(setAdds).toBe(0);
    expect(unmatchedTypes.hasCalls).toBe(rowCount);
    expect(index.typeDefinitions.size).toBe(0);
  });

  it('checks single-target property and quantity set membership once per relation row', async () => {
    const count = 32;
    const psetIds = Array.from({ length: count }, (_, i) => 1001 + i);
    const qsetIds = Array.from({ length: count }, (_, i) => 2001 + i);
    const lines: Array<{ expressId: number; text: string }> = [];
    for (let i = 0; i < count; i++) {
      const pRel = 8001 + i;
      lines.push({
        expressId: pRel,
        text: `#${pRel}=IFCRELDEFINESBYPROPERTIES('${guid(pRel)}',$,$,$,(#10),#${psetIds[i]});`,
      });
      const qRel = 8501 + i;
      lines.push({
        expressId: qRel,
        text: `#${qRel}=IFCRELDEFINESBYPROPERTIES('${guid(qRel)}',$,$,$,(#10),#${qsetIds[i]});`,
      });
    }
    const { bytes, refs } = buildRelBytes(lines);
    const propertySetIds = new CountingSet(psetIds);
    const quantitySetIds = new CountingSet(qsetIds);
    const { onDemandPropertyMap, onDemandQuantityMap } = await indexPropertyRelationships(
      bytes,
      refs,
      { propertySetIds, quantitySetIds },
      new RelationshipGraphBuilder(),
      new Set<number>(),
      newSelectionRelationshipIndex(),
      noYield,
    );

    expect(onDemandPropertyMap.get(10)).toEqual(psetIds);
    expect(onDemandQuantityMap.get(10)).toEqual(qsetIds);
    expect(propertySetIds.hasCalls).toBe(count * 2);
    expect(quantitySetIds.hasCalls).toBe(count);
  });

  it('directDefinedSetIds deduplicates large target lists via Set promotion without array includes scans', async () => {
    const psetCount = 128;
    const qsetCount = 16;
    const psetIds = Array.from({ length: psetCount }, (_, i) => 1001 + i);
    const qsetIds = Array.from({ length: qsetCount }, (_, i) => 2001 + i);
    const rows: string[] = [
      `#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);`,
      `#10=IFCWALL('${guid(10)}',$,'Wall',$,$,$,$,$,.NOTDEFINED.);`,
    ];
    for (const id of psetIds) {
      rows.push(`#${id}=IFCPROPERTYSET('${guid(id)}',$,'P${id}',$,());`);
    }
    for (const id of qsetIds) {
      rows.push(`#${id}=IFCELEMENTQUANTITY('${guid(id)}',$,'Q${id}',$,$,());`);
    }
    let relId = 5000;
    for (const id of psetIds) {
      rows.push(`#${++relId}=IFCRELDEFINESBYPROPERTIES('${guid(relId)}',$,$,$,(#10),#${id});`);
    }
    for (const id of qsetIds) {
      rows.push(`#${++relId}=IFCRELDEFINESBYPROPERTIES('${guid(relId)}',$,$,$,(#10),#${id});`);
    }
    const step = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
${rows.join('\n')}
ENDSEC;END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(encoder.encode(step).buffer, {
      disableWorkerScan: true,
    });

    const linearLimit = 8;
    const measured = await measureDedupOps(() => directDefinedSetIds(store, 10, 'IFCPROPERTYSET'));
    expect(measured.result).toEqual(psetIds);
    expect(measured.includesCalls).toBe(0);
    expect(measured.includesScanned).toBe(0);
    expect(measured.setHasCalls).toBe(psetCount - linearLimit);
    expect(measured.setAddCalls).toBe(psetCount);

    const dupTargets = [
      1001, 1002, 1001, 2001, 1003, 1004, 1005, 1006,
      1007, 1008, 1005, 1009, 1001, 1009, 1010, 2002, 2001,
    ];
    const wrappedStore = {
      ...store,
      relationships: {
        ...store.relationships,
        inverse: {
          ...store.relationships.inverse,
          getTargets: () => dupTargets,
        },
      },
    };
    const dedupPsets = await measureDedupOps(() => directDefinedSetIds(wrappedStore, 10, 'IFCPROPERTYSET'));
    expect(dedupPsets.result).toEqual([1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1010]);
    expect(dedupPsets.includesCalls).toBe(0);
    expect(dedupPsets.setHasCalls).toBe(5);
    expect(dedupPsets.setAddCalls).toBe(10);
    const dedupQsets = await measureDedupOps(() => directDefinedSetIds(wrappedStore, 10, 'IFCELEMENTQUANTITY'));
    expect(dedupQsets.result).toEqual([2001, 2002]);
    expect(dedupQsets.includesCalls).toBe(0);
    expect(dedupQsets.setHasCalls).toBe(0);
    expect(dedupQsets.setAddCalls).toBe(0);
  });

  it('preserves file order, typeDefinitions deduplication, multi-target sets, and unverified rows', async () => {
    const lines = [
      {
        expressId: 501,
        text: `#501=IFCRELDEFINESBYPROPERTIES('${guid(501)}',$,$,$,(#20,#20),#1001);`,
      },
      {
        expressId: 502,
        text: `#502=IFCRELDEFINESBYPROPERTIES('${guid(502)}',$,$,$,(#20,#30,#20,#40,#30),(#1001,#2001,#9999));`,
      },
      {
        expressId: 503,
        text: `#503=IFCRELDEFINESBYPROPERTIES('${guid(503)}',$,$,$,(#10),'bad');`,
      },
      {
        expressId: 504,
        text: `#504=IFCRELDEFINESBYPROPERTIES('${guid(504)}',$,$,$,(#20),#1002);`,
      },
    ];
    const { bytes, refs } = buildRelBytes(lines);
    const shuffledRefs = [refs[3], refs[1], refs[2], refs[0]];
    const containers: EntityRef[] = [
      { expressId: 1001, type: 'IfcPropertySet', byteOffset: 0, byteLength: 1, lineNumber: 1 },
      { expressId: 1002, type: 'IFCPROPERTYSET', byteOffset: 1, byteLength: 1, lineNumber: 2 },
      { expressId: 2001, type: 'IfcElementQuantity', byteOffset: 2, byteLength: 1, lineNumber: 3 },
    ];
    const graphBuilder = new RelationshipGraphBuilder();
    const index = newSelectionRelationshipIndex();
    const { onDemandPropertyMap, onDemandQuantityMap } = await indexPropertyRelationships(
      bytes,
      shuffledRefs,
      containers,
      graphBuilder,
      new Set([20, 30, 40]),
      index,
      noYield,
    );

    expect(onDemandPropertyMap.get(20)).toEqual([1001, 1002]);
    expect(onDemandPropertyMap.get(30)).toEqual([1001]);
    expect(onDemandQuantityMap.get(20)).toEqual([2001]);
    expect(onDemandQuantityMap.get(40)).toEqual([2001]);
    expect([...index.typeDefinitions.keys()]).toEqual([20, 30, 40]);
    expect(index.typeDefinitions.get(20)).toEqual([501, 502, 504]);
    expect(index.typeDefinitions.get(30)).toEqual([502]);
    expect(index.typeDefinitions.get(40)).toEqual([502]);
    expect(index.unverifiedTypeRows).toEqual([502, 503]);
    expect(index.missing).toEqual([503]);
    const graph = graphBuilder.build();
    expect(graph.forward.getTargets(9999, RelationshipType.DefinesByProperties)).toEqual([20, 30, 40]);

    // Overlapping id present in both propertySetIds and quantitySetIds goes to property map only.
    const overlap = buildRelBytes([
      { expressId: 601, text: `#601=IFCRELDEFINESBYPROPERTIES('${guid(601)}',$,$,$,(#10),#1001);` },
    ]);
    const overlapOut = await indexPropertyRelationships(
      overlap.bytes,
      overlap.refs,
      { propertySetIds: new Set([1001]), quantitySetIds: new Set([1001]) },
      new RelationshipGraphBuilder(),
      new Set<number>(),
      newSelectionRelationshipIndex(),
      noYield,
    );
    expect(overlapOut.onDemandPropertyMap.get(10)).toEqual([1001]);
    expect(overlapOut.onDemandQuantityMap.get(10)).toBeUndefined();
  });
});
