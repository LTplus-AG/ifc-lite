/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { RelationshipType } from '@ifc-lite/data';
import { IfcParser } from './index.js';
import { prepareColumnarEntities } from './columnar-entity-preparation.js';
import { ColumnarParser, extractPropertiesOnDemand, type IfcDataStore } from './columnar-parser.js';
import { buildEntityRefsFromIndex, buildEntityColumnsFromIndex } from './entity-refs-from-index.js';
import { scanColumnarEntities, type PreScannedEntityIndex } from './entity-scanner.js';

const records = [
  "#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,$,$);",
  "#30=IFCSPACE('0000000000000000000030',$,'Room',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);",
  "#40=IFCPROPERTYSET('0000000000000000000040',$,'Pset_Room',$,(#41));",
  "#41=IFCPROPERTYSINGLEVALUE('Area',$,IFCAREAMEASURE(12.5),$);",
  "#50=IFCRELDEFINESBYPROPERTIES('0000000000000000000050',$,$,$,(#30),#40);",
  '#7=\fIfcCartesianPoint((1.,2.,3.));',
  '#7=IFCCARTESIANPOINT((4.,5.,6.));',
  '#9=IFCDIRECTION((0.,0.,1.));',
];
const text = [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('columns.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;', 'DATA;', ...records, 'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');
const bytes = new TextEncoder().encode(text);

function columns(sorted: boolean): PreScannedEntityIndex {
  const rows = records.map(record => ({
    id: Number(record.slice(1, record.indexOf('='))),
    start: text.indexOf(record), length: record.length,
  }));
  if (sorted) rows.sort((a, b) => a.id - b.id);
  return {
    ids: Uint32Array.from(rows.map(row => row.id)),
    starts: Uint32Array.from(rows.map(row => row.start)),
    lengths: Uint32Array.from(rows.map(row => row.length)),
    oversizedIdCount: 0, malformedRecordCount: 0,
  };
}

function indexEntries(store: IfcDataStore) {
  return [...store.entityIndex.byId.entries()];
}

describe('issue #3985 pre-scanned column preparation', () => {
  it.each([false, true])('preserves all helper spans and stable duplicate rows, sorted=%s', async sorted => {
    const supplied = columns(sorted);
    const refs = buildEntityRefsFromIndex(bytes, supplied.ids, supplied.starts, supplied.lengths);
    const expected = await new ColumnarParser().parseLite(bytes.buffer, refs);
    const store = await new IfcParser().parseColumnar(bytes.buffer, { preScannedEntityIndex: supplied });
    expect(indexEntries(store)).toEqual(indexEntries(expected));
    expect([...store.entityIndex.byType]).toEqual([...expected.entityIndex.byType]);
    expect(store.entityIndex.byType.get('IFCCARTESIANPOINT')).toEqual([7, 7]);
    expect(store.entityIndex.byId.get(7)).toEqual(expected.entityIndex.byId.get(7));
    expect(indexEntries(store).filter(([id]) => id === 7).map(([, ref]) =>
      new TextDecoder().decode(bytes.subarray(ref.byteOffset, ref.byteOffset + ref.byteLength)),
    )).toEqual(records.slice(5, 7));
    expect(store.entityIndex.byId.get(9)?.type).toBe('IFCDIRECTION');
    // Ownership invariant: a producer releasing/reusing its columns must not
    // rewrite a published store or corrupt future reference lookups.
    supplied.ids.fill(0); supplied.starts.fill(0); supplied.lengths.fill(0);
    store.entityIndex.byId.get(30);
    expect(indexEntries(store)).toEqual(indexEntries(expected));
  });

  it.each([false, true])('keeps property values and reference access with deferred atoms=%s', async defer => {
    let partial: IfcDataStore | undefined;
    const store = await new IfcParser().parseColumnar(bytes.buffer, {
      preScannedEntityIndex: columns(false), deferPropertyAtomIndex: defer,
      onSpatialReady: value => { partial = value; },
    });
    expect(partial).toBeDefined();
    expect(partial!.entityIndex.byId.has(41)).toBe(!defer);
    expect(store.entityIndex.byId.has(41)).toBe(!defer);
    expect(store.deferredEntityIndex?.has(41) ?? false).toBe(defer);
    expect(store.entityIndex.byType.has('IFCPROPERTYSINGLEVALUE')).toBe(!defer);
    expect(store.entityIndex.byId.get(40)?.type).toBe('IFCPROPERTYSET');
    expect(extractPropertiesOnDemand(store, 30)).toMatchObject([
      { name: 'Pset_Room', properties: [{ name: 'Area', value: 12.5 }] },
    ]);
    expect(store.onDemandPropertyMap?.get(30)).toEqual([40]);
  });

  it('lists the sets of an element in file order from either index (#14624)', async () => {
    // Relation #90 stands before #80. A pre-pass index sorted by number must not swap their sets.
    const lines = [
      records[0], records[1], records[2],
      "#42=IFCPROPERTYSET('0000000000000000000042',$,'Pset_Other',$,(#41));",
      records[3],
      "#90=IFCRELDEFINESBYPROPERTIES('0000000000000000000090',$,$,$,(#30),#42);",
      "#80=IFCRELDEFINESBYPROPERTIES('0000000000000000000080',$,$,$,(#30),#40);",
    ];
    const model = text.replace(records.join('\n'), () => lines.join('\n'));
    const rows = lines.map(line => ({ id: Number(line.slice(1, line.indexOf('='))), start: model.indexOf(line), length: line.length }));
    const buffer = new TextEncoder().encode(model).buffer;
    const scanned = await new IfcParser().parseColumnar(buffer, { disableWorkerScan: true });
    expect(scanned.onDemandPropertyMap?.get(30)).toEqual([42, 40]);
    rows.sort((a, b) => a.id - b.id);
    const store = await new IfcParser().parseColumnar(buffer, {
      preScannedEntityIndex: {
        ids: Uint32Array.from(rows.map(row => row.id)),
        starts: Uint32Array.from(rows.map(row => row.start)),
        lengths: Uint32Array.from(rows.map(row => row.length)),
        oversizedIdCount: 0, malformedRecordCount: 0,
      },
    });
    expect(store.onDemandPropertyMap?.get(30)).toEqual([42, 40]);
    expect(store.relationships.getRelated(30, RelationshipType.DefinesByProperties, 'inverse')).toEqual([42, 40]);
  });

  it('rejects both truncated columns and out-of-bounds record spans', async () => {
    for (const invalid of [
      { ...columns(true), starts: new Uint32Array(0) },
      { ...columns(true), lengths: new Uint32Array(0) },
    ]) {
      await expect(new IfcParser().parseColumnar(bytes.buffer, {
        preScannedEntityIndex: invalid,
      })).rejects.toThrow(/column-length mismatch/);
    }
    const outside = columns(true);
    outside.starts[0] = bytes.length + 1;
    await expect(new IfcParser().parseColumnar(bytes.buffer, {
      preScannedEntityIndex: outside,
    })).rejects.toThrow(/out-of-bounds span/);
    const overrun = columns(true);
    overrun.lengths[0] = bytes.length;
    await expect(new IfcParser().parseColumnar(bytes.buffer, {
      preScannedEntityIndex: overrun,
    })).rejects.toThrow(/out-of-bounds span/);
  });

  it('reports refused and malformed records from the same scanner state machine', async () => {
    const diagnostics: string[] = [];
    const result = await scanColumnarEntities(bytes.buffer, {
      preScannedEntityIndex: { ...columns(true), oversizedIdCount: 2, malformedRecordCount: 1 },
      onDiagnostic: message => diagnostics.push(message),
    });
    expect(result.oversizedIdCount).toBe(2);
    expect(result.malformedRecordCount).toBe(1);
    expect(diagnostics.some(message => message.includes('skipped 2 record(s)'))).toBe(true);
    expect(diagnostics.some(message => message.includes('dropped a record'))).toBe(true);
    const unknown: string[] = [];
    await scanColumnarEntities(bytes.buffer, {
      preScannedEntityIndex: { ...columns(true), oversizedIdCount: undefined },
      onDiagnostic: message => unknown.push(message),
    });
    expect(unknown.some(message => message.includes('not proof that none were skipped'))).toBe(true);
  });

  it('does not lose a recognized type after 65536 distinct file-supplied names', async () => {
    // Scan-time categorization must see the original name. The existing compact
    // index narrows type IDs later; narrowing before categorization would drop
    // this wall from the entity table entirely (#3985).
    const sourceRecords = Array.from({ length: 0x10000 }, (_, i) => `#${i + 1}=TYPE${i}($);`);
    sourceRecords.push("#65537=IFCWALL('0000000000000000065537',$,'Wall',$,$,$,$,$,$);");
    const source = new TextEncoder().encode(sourceRecords.join('\n'));
    const starts = new Uint32Array(sourceRecords.length);
    const lengths = Uint32Array.from(sourceRecords.map(record => record.length));
    for (let i = 1; i < starts.length; i++) starts[i] = starts[i - 1] + lengths[i - 1] + 1;
    const ids = Uint32Array.from({ length: starts.length }, (_, i) => i + 1);
    const scanned = buildEntityColumnsFromIndex(source, ids, starts, lengths);
    const prepared = await prepareColumnarEntities(scanned, false, async () => {});
    expect(prepared.geometryRefs.map(ref => [ref.expressId, ref.type])).toEqual([[65537, 'IFCWALL']]);
    expect(prepared.byType.get('IFCWALL')).toEqual([65537]);
  }, 30_000); // 65536-name fixture: ~5 s on a loaded CI runner, past vitest's 5 s default

  it('retains empty pre-pass fallback and complete tokenizer reference access', async () => {
    const store = await new IfcParser().parseColumnar(bytes.buffer, {
      preScannedEntityIndex: { ids: new Uint32Array(), starts: new Uint32Array(), lengths: new Uint32Array() },
      disableWorkerScan: true,
    });
    expect(store.entityIndex.byId.has(9)).toBe(true);
    expect(extractPropertiesOnDemand(store, 30)[0].properties[0].value).toBe(12.5);
  });

  it('canonicalizes, validates, sorts, and zero-copy reuses SAB preScannedTypes in buildEntityColumnsFromIndex', () => {
    const unsorted = columns(false);
    const rawTypes = [
      'IfcProject', 'IfcSpace', 'IfcPropertySet', 'IfcPropertySingleValue',
      'IfcRelDefinesByProperties', 'IfcCartesianPoint', 'IFCCARTESIANPOINT', 'IfcDirection',
    ];
    const typeStrings = ['IfcProject', 'IfcSpace', 'IfcPropertySet', 'IfcPropertySingleValue', 'IfcRelDefinesByProperties', 'IfcCartesianPoint', 'IfcDirection'];
    const typeIndices = Uint16Array.from(rawTypes.map((t) => typeStrings.findIndex((s) => s.toUpperCase() === t.toUpperCase())));

    const out = buildEntityColumnsFromIndex(bytes, unsorted.ids, unsorted.starts, unsorted.lengths, {
      typeIndices,
      typeStrings,
    });
    expect(out.typeStrings).toEqual(typeStrings.map((s) => s.toUpperCase()));
    expect(Array.from(out.expressIds)).toEqual([1, 7, 7, 9, 30, 40, 41, 50]);
    const expectedRows = [
      { id: 1, type: 'IFCPROJECT', record: records[0] },
      { id: 7, type: 'IFCCARTESIANPOINT', record: records[5] },
      { id: 7, type: 'IFCCARTESIANPOINT', record: records[6] },
      { id: 9, type: 'IFCDIRECTION', record: records[7] },
      { id: 30, type: 'IFCSPACE', record: records[1] },
      { id: 40, type: 'IFCPROPERTYSET', record: records[2] },
      { id: 41, type: 'IFCPROPERTYSINGLEVALUE', record: records[3] },
      { id: 50, type: 'IFCRELDEFINESBYPROPERTIES', record: records[4] },
    ];
    for (let i = 0; i < expectedRows.length; i++) {
      expect(out.expressIds[i]).toBe(expectedRows[i].id);
      expect(out.typeStrings[out.typeIndices[i]]).toBe(expectedRows[i].type);
      const decoded = new TextDecoder().decode(
        bytes.subarray(out.byteOffsets[i], out.byteOffsets[i] + out.byteLengths[i]),
      );
      expect(decoded).toBe(expectedRows[i].record);
    }

    // Empty columns with preScannedTypes return empty typeStrings (no phantom keys)
    const emptyOut = buildEntityColumnsFromIndex(bytes, new Uint32Array(0), new Uint32Array(0), new Uint32Array(0), {
      typeIndices: new Uint16Array(0),
      typeStrings: ['IfcWall'],
    });
    expect(emptyOut.typeStrings).toEqual([]);

    // Length mismatch, empty typeStrings for non-empty index, and OOB type index fail fast
    expect(() => buildEntityColumnsFromIndex(bytes, unsorted.ids, unsorted.starts, unsorted.lengths, {
      typeIndices: new Uint16Array(1),
      typeStrings,
    })).toThrow(/type-index column-length mismatch/);
    expect(() => buildEntityColumnsFromIndex(bytes, unsorted.ids, unsorted.starts, unsorted.lengths, {
      typeIndices,
      typeStrings: [],
    })).toThrow(/typeStrings is empty/);
    const badTypeIndices = typeIndices.slice();
    badTypeIndices[2] = typeStrings.length;
    expect(() => buildEntityColumnsFromIndex(bytes, unsorted.ids, unsorted.starts, unsorted.lengths, {
      typeIndices: badTypeIndices,
      typeStrings,
    })).toThrow(/out-of-bounds type index/);

    // Sorted whole-buffer SAB inputs are borrowed zero-copy only under the lazyIndexes opt-in
    const sorted = columns(true);
    const n = sorted.ids.length;
    const sabIds = new Uint32Array(new SharedArrayBuffer(n * 4));
    const sabStarts = new Uint32Array(new SharedArrayBuffer(n * 4));
    const sabLengths = new Uint32Array(new SharedArrayBuffer(n * 4));
    const sabTypeIndices = new Uint16Array(new SharedArrayBuffer(n * 2));
    sabIds.set(sorted.ids);
    sabStarts.set(sorted.starts);
    sabLengths.set(sorted.lengths);
    const ownedOut = buildEntityColumnsFromIndex(bytes, sabIds, sabStarts, sabLengths, {
      typeIndices: sabTypeIndices,
      typeStrings: ['IfcWall'],
    });
    for (const column of [ownedOut.expressIds, ownedOut.byteOffsets, ownedOut.byteLengths, ownedOut.typeIndices]) {
      expect(column.buffer).toBeInstanceOf(ArrayBuffer);
    }
    expect(Array.from(ownedOut.expressIds)).toEqual(Array.from(sabIds));
    const sabOut = buildEntityColumnsFromIndex(bytes, sabIds, sabStarts, sabLengths, {
      typeIndices: sabTypeIndices,
      typeStrings: ['IfcWall'],
    }, true);
    expect(sabOut.expressIds.buffer).toBe(sabIds.buffer);
    expect(sabOut.byteOffsets.buffer).toBe(sabStarts.buffer);
    expect(sabOut.byteLengths.buffer).toBe(sabLengths.buffer);
    expect(sabOut.typeIndices.buffer).toBe(sabTypeIndices.buffer);
    expect(sabOut.typeStrings).toEqual(['IFCWALL']);
  });
});
