/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { RelationshipType } from '@ifc-lite/data';
import { prepareColumnarEntities } from './columnar-entity-preparation.js';
import { IfcParser } from './ifc-parser.js';
import { reportedRecords } from './record-width.js';

describe('columnar type categorization (#3985, #4208)', () => {
  it('reads each used dictionary slot once for rows that need no EntityRef, across yields', async () => {
    const count = 4096;
    const reads: number[] = [];
    const typeStrings = new Proxy(['IfcWall', 'IfcCartesianPoint', 'IFCPROPERTYSET', 'IFCCARTESIANPOINT'], {
      get(target, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads.push(Number(key));
        return Reflect.get(target, key);
      },
    });
    const prepared = await prepareColumnarEntities({
      expressIds: Uint32Array.from({ length: count }, (_, i) => i + 1),
      byteOffsets: new Uint32Array(count),
      byteLengths: new Uint32Array(count),
      typeIndices: Uint16Array.from({ length: count }, (_, i) => [3, 2, 1, 3][i % 4]),
      typeStrings,
    }, false, async () => {});
    expect(reads).toEqual([3, 2, 1]);
    expect(prepared.dropCensus.totalScanned).toBe(count);
    expect(prepared.dropCensus.totalSkipped).toBe(3072);
    expect(prepared.propertySetIds.size).toBe(1024);
    expect([...prepared.byType.keys()]).toEqual(['IFCCARTESIANPOINT', 'IFCPROPERTYSET']);
    expect(prepared.byType.get('IFCCARTESIANPOINT')?.slice(-3)).toEqual([4093, 4095, 4096]);
  });

  it('groups only the last row of each id by uppercase key and preserves its spelling (#15456)', async () => {
    const refs = ['IfcWall', 'IfcQuantityLength', 'IFCWALL', 'ifcquantitylength', 'IfcWall'].map((type, i) => ({
      type, expressId: [1, 2, 3, 4, 3][i], byteOffset: i * 20, byteLength: 20, lineNumber: i + 1,
    }));
    const prepared = await prepareColumnarEntities(refs, true, async () => {});
    expect(prepared.geometryRefs).toEqual([refs[0], refs[4]]);
    expect([...prepared.byType]).toEqual([['IFCWALL', [1, 3]]]);
    expect(prepared.dropCensus.byClass.map(row => [row.type, row.scanned, row.retained])).toEqual([
      ['IFCQUANTITYLENGTH', 2, 2], ['IFCWALL', 2, 2],
    ]);
    const primary = await prepared.buildPrimaryIndex();
    expect(primary.get(3)?.byteOffset).toBe(80);
    // Export still needs all physical offsets to report the discarded record.
    expect([...primary.values()].map(ref => ref.byteOffset)).toEqual([0, 40, 80]);
    const deferred = await prepared.buildDeferredIndex();
    expect([...deferred!.keys()]).toEqual([2, 4]);
  });

  it('checks width per row and keeps refused containers addressable (#14546)', async () => {
    const lines = [
      "#1=IFCPROPERTYSET('a',$,'Good',$,(#4));",
      "#2=IFCPROPERTYSET('b',$,'Wide',$,(#4)" + ',$'.repeat(260) + ');',
      "#3=IFCPROPERTYSET('c',$,'Also good',$,(#4));",
    ];
    const bytes = new TextEncoder().encode(lines.join('\n'));
    const offsets = Uint32Array.of(0, lines[0].length + 1, lines[0].length + lines[1].length + 2);
    const prepared = await prepareColumnarEntities({
      expressIds: Uint32Array.of(1, 2, 3), byteOffsets: offsets,
      byteLengths: Uint32Array.from(lines, line => line.length),
      typeIndices: new Uint16Array(3), typeStrings: ['IFCPROPERTYSET'],
    }, true, async () => {}, true, bytes);
    expect([...reportedRecords(bytes)]).toEqual([offsets[1]]);
    expect([...prepared.propertySetIds]).toEqual([1, 2, 3]);
    expect(prepared.dropCensus.byClass).toMatchObject([{ scanned: 3, retained: 3 }]);
    expect(prepared.byType.get('IFCPROPERTYSET')).toEqual([1, 2, 3]);
  });
});

const records = [
  "#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,$,$);",
  "#2=IFCBUILDING('0000000000000000000002',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);",
  "#3=IFCBUILDINGSTOREY('0000000000000000000003',$,'Level',$,$,$,$,$,.ELEMENT.,3.);",
  "#4=IFCRELAGGREGATES('0000000000000000000004',$,$,$,#1,(#2));",
  "#5=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#2,(#3));",
  "#6=IFCWALL('0000000000000000000006',$,'Wall A',$,$,$,$,$,$);",
  "#7=IFCWALL('0000000000000000000007',$,'Wall B',$,$,$,$,$,$);",
  "#8=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000008',$,$,$,(#7,#6),#3);",
  "#9=IFCPROPERTYSINGLEVALUE('Rating',$,IFCLABEL('REI60'),$);",
  "#10=IFCPROPERTYSET('0000000000000000000010',$,'Pset_Wall',$,(#9));",
  "#11=IFCQUANTITYLENGTH('Length',$,$,4.5,$);",
  "#12=IFCELEMENTQUANTITY('0000000000000000000012',$,'Qto_Wall',$,$,(#11));",
  "#13=IFCRELDEFINESBYPROPERTIES('0000000000000000000013',$,$,$,(#7,#6),#10);",
  "#14=IFCRELDEFINESBYPROPERTIES('0000000000000000000014',$,$,$,(#6),#12);",
];
const step = [
  'ISO-10303-21;', 'HEADER;', "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  ...records, 'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

describe.each([false, true])('pre-pass with lazyIndexes=%s', lazyIndexes => {
  it.each([false, true])('preserves metadata and hierarchy with deferred atoms=%s', async defer => {
    // One slot per record in reverse order, including duplicate type names and an unused slot.
    const types = records.map(line => line.slice(line.indexOf('=') + 1, line.indexOf('(')));
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, {
      lazyIndexes, deferPropertyAtomIndex: defer,
      preScannedEntityIndex: {
        ids: Uint32Array.from(records, (_, i) => i + 1),
        starts: Uint32Array.from(records, line => step.indexOf(line)),
        lengths: Uint32Array.from(records, line => line.length),
        typeIndices: Uint16Array.from(records, (_, i) => records.length - i),
        typeStrings: ['IFCSLAB', ...types.slice().reverse()],
        oversizedIdCount: 0, malformedRecordCount: 0,
      },
    });
    const expected = new Map<string, number[]>();
    for (const [i, type] of types.entries()) {
      if (defer && (i + 1 === 9 || i + 1 === 11)) continue;
      expected.set(type, [...(expected.get(type) ?? []), i + 1]);
    }
    expect([...store.entityIndex.byType]).toEqual([...expected]);
    expect([...(store.deferredEntityIndex?.keys() ?? [])]).toEqual(defer ? [9, 11] : []);
    expect(store.dropCensus?.byClass).toHaveLength(new Set(types).size);
    expect(store.dropCensus?.totalScanned).toBe(records.length);
    expect(store.entities.getName(6)).toBe('Wall A');
    expect(store.entities.getGlobalId(7)).toBe('0000000000000000000007');
    expect(store.spatialHierarchy?.getStoreyElements(3)).toEqual([7, 6]);
    expect(store.spatialHierarchy?.elementToStorey.get(6)).toBe(3);
    expect(store.relationships.getRelated(6, RelationshipType.DefinesByProperties, 'inverse')).toEqual([10, 12]);
    expect(store.getProperties(7)).toMatchObject([{ name: 'Pset_Wall', properties: [{ name: 'Rating', value: 'REI60' }] }]);
    expect(store.getQuantities(6)).toMatchObject([{ name: 'Qto_Wall', quantities: [{ name: 'Length', value: 4.5 }] }]);
  });
});
