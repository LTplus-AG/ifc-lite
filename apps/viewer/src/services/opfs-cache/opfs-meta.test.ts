/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EntityTableBuilder,
  IfcTypeEnum,
  PropertyTableBuilder,
  QuantityTableBuilder,
  RelationshipGraphBuilder,
  RelationshipType,
  StringTable,
  type SpatialHierarchy,
} from '@ifc-lite/data';
import {
  attachDataStoreAccessors,
  CompactEntityIndexBuilder,
  contiguousSourceBytes,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { createEmptyFlatSymbolic, type FlatSymbolic } from '../../lib/overlay-parse/symbolic-flat.js';
import { decodeOpfsMeta, encodeOpfsMeta } from './opfs-meta-codec.js';
import { createCsrByTypeMap } from './opfs-entity-index-codec.js';
import { createLazyUtf8StringTable } from './opfs-meta-helpers.js';

function makeTestStore(): IfcDataStore {
  const strings = new StringTable();
  const eb = new EntityTableBuilder(4, strings);
  eb.add(1, 'IFCPROJECT', '0Proj00000000000000001', 'Project Alpha', '', '', false, false);
  eb.add(10, 'IFCBUILDINGSTOREY', '0Stor00000000000000010', 'EG Straße 日本語', '', '', false, false);
  eb.add(100, 'IFCWALL', '0Wall00000000000000100', 'Wall-01', 'Outer wall', 'Standard', true, false);
  const entities = eb.build();

  const rb = new RelationshipGraphBuilder();
  rb.addEdge(1, 10, RelationshipType.Aggregates, 50);
  rb.addEdge(10, 100, RelationshipType.ContainsElements, 51);
  const relationships = rb.build();

  const properties = new PropertyTableBuilder(strings).build();
  const quantities = new QuantityTableBuilder(strings).build();

  const sourceBytes = new TextEncoder().encode('#1=IFCPROJECT();#10=IFCBUILDINGSTOREY();#100=IFCWALL();');
  const source = contiguousSourceBytes(sourceBytes, 'test-content-key');
  const byId = new Map([
    [1, { expressId: 1, type: 'IFCPROJECT', byteOffset: 0, byteLength: 16, lineNumber: 1 }],
    [10, { expressId: 10, type: 'IFCBUILDINGSTOREY', byteOffset: 16, byteLength: 24, lineNumber: 2 }],
    [100, { expressId: 100, type: 'IFCWALL', byteOffset: 40, byteLength: 14, lineNumber: 37 }],
  ]);
  const byType = new Map<string, number[]>([
    ['IFCPROJECT', [1]],
    ['IFCBUILDINGSTOREY', [10]],
    ['IFCWALL', [100]],
  ]);

  const spatialHierarchy: SpatialHierarchy = {
    project: {
      expressId: 1,
      type: IfcTypeEnum.IfcProject,
      name: 'Project Alpha',
      children: [{
        expressId: 10,
        type: IfcTypeEnum.IfcBuildingStorey,
        name: 'EG Straße 日本語',
        elevation: 3.25,
        children: [],
        elements: [100],
      }],
      elements: [],
    },
    byStorey: new Map([[10, [100]]]),
    byBuilding: new Map(),
    bySite: new Map(),
    bySpace: new Map(),
    storeyElevations: new Map([[10, 3.25]]),
    storeyHeights: new Map([[10, 3.0]]),
    elementToStorey: new Map([[100, 10]]),
    getStoreyElements: (id: number) => (id === 10 ? [100] : []),
    getStoreyByElevation: () => 10,
    getContainingSpace: () => null,
    getPath: () => [],
  };

  return attachDataStoreAccessors({
    fileSize: sourceBytes.byteLength,
    schemaVersion: 'IFC4',
    entityCount: 3,
    parseTime: 1,
    source,
    entityIndex: { byId, byType },
    strings,
    entities,
    properties,
    quantities,
    relationships,
    spatialHierarchy,
    lengthUnitScale: 0.001,
    sourceHeader: {
      description: ['ViewDefinition [CoordinationView]'],
      implementationLevel: '2;1',
      name: 'sample.ifc',
      timeStamp: '2026-01-01T00:00:00',
      originatingSystem: 'TestCAD',
      schemaIdentifiers: ['IFC4'],
    },
    deferredEntityIndex: new Map([[999, { expressId: 999, type: 'IFCPROPERTYSINGLEVALUE', byteOffset: 0, byteLength: 8, lineNumber: 37 }]]),
    georeferencing: {
      hasGeoreference: true,
      mapConversion: { id: 9, sourceCRS: 8, targetCRS: 7, eastings: 2683000, northings: 1248000, orthogonalHeight: 408 },
      projectedCRS: { id: 7, name: 'EPSG:2056', mapUnitScale: 1 },
    },
  });
}

describe('OPFS meta.bin, lazy strings, and CSR entity index codecs', () => {
  it('round-trips meta.bin with LazyUtf8StringTable, byType CSR, SpatialHierarchy, georef, and FlatSymbolic', () => {
    const store = makeTestStore();
    const symbolic: FlatSymbolic = {
      ...createEmptyFlatSymbolic(),
      typeNames: ['IfcGridAxis'],
      textContent: ['A-1'],
      textAlignment: ['center'],
      polyPoints: new Float32Array([0, 0, 10, 0]),
      polyStart: new Uint32Array([0, 2]),
      polyOwner: new Uint32Array([10]),
      polyWorldY: new Float32Array([0]),
      polyFlags: new Uint8Array([1]),
      polyType: new Uint16Array([0]),
    };
    const metaBuf = encodeOpfsMeta(
      store,
      {
        totalVertices: 120,
        totalTriangles: 40,
        meshCount: 1,
        maxExpressId: 100,
        coordinateInfo: {
          originShift: { x: 0, y: 0, z: 0 },
          originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
          shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
          hasLargeCoordinates: false,
        },
      },
      { meshedExpressIds: new Uint32Array([100]), symbolicFlat: symbolic },
    );

    const decoded = decodeOpfsMeta(metaBuf, store.source, () => {}, true);
    assert.ok(decoded);
    assert.equal(decoded.dataStore.entityCount, 3);
    assert.equal(decoded.dataStore.entities.getName(10), 'EG Straße 日本語');
    assert.equal(decoded.dataStore.entities.getName(100), 'Wall-01');
    assert.equal(decoded.dataStore.lengthUnitScale, 0.001);
    assert.equal(decoded.dataStore.sourceHeader?.originatingSystem, 'TestCAD');
    assert.equal(decoded.dataStore.deferredEntityIndex?.get(999)?.type, 'IFCPROPERTYSINGLEVALUE');
    assert.equal(decoded.dataStore.deferredEntityIndex?.get(999)?.lineNumber, 37);
    assert.equal(decoded.dataStore.georeferencing?.projectedCRS?.name, 'EPSG:2056');
    assert.deepEqual(decoded.dataStore.entityIndex.byType.get('IFCWALL'), [100]);
    assert.equal(decoded.dataStore.entityIndex.byId.size, 3);
    assert.equal(decoded.dataStore.entityIndex.byId.get(100)?.lineNumber, 37);
    assert.equal(decoded.dataStore.spatialHierarchy?.storeyElevations.get(10), 3.25);
    assert.deepEqual(decoded.dataStore.spatialHierarchy?.byStorey.get(10), [100]);
    assert.deepEqual([...(decoded.meshedExpressIds ?? [])], [100]);
    assert.ok(decoded.symbolicFlat);
    assert.deepEqual([...decoded.symbolicFlat.polyPoints], [0, 0, 10, 0]);
    assert.deepEqual(decoded.symbolicFlat.textContent, ['A-1']);
  });

  it('decodes ASCII and multi-byte UTF-8 identically in createLazyUtf8StringTable', () => {
    const strings = ['', 'ASCII_Wall_01', 'Geschoss_ÜÖÄ', '建築モデル'];
    const enc = new TextEncoder();
    const parts = strings.map((s) => enc.encode(s));
    const offsets = new Uint32Array(strings.length + 1);
    let total = 0;
    for (let i = 0; i < parts.length; i++) { offsets[i] = total; total += parts[i].byteLength; }
    offsets[parts.length] = total;
    const bytes = new Uint8Array(total);
    for (let i = 0; i < parts.length; i++) bytes.set(parts[i], offsets[i]);

    const table = createLazyUtf8StringTable(offsets, bytes);
    for (let i = 0; i < strings.length; i++) {
      assert.equal(table.get(i), strings[i]);
      assert.equal(table.indexOf(strings[i]), i);
    }
  });

  it('slices CSR byType map lazily in O(1) per type without mutating underlying columns', () => {
    const map = createCsrByTypeMap(
      ['IFCWALL', 'IFCSLAB'],
      new Uint32Array([0, 2, 3]),
      new Uint32Array([10, 20, 30]),
    );
    assert.equal(map.size, 2);
    assert.equal(map.has('IFCWALL'), true);
    assert.equal(map.has('IFCDOOR'), false);
    assert.deepEqual(map.get('IFCSLAB'), [30]);
    assert.deepEqual([...map.keys()], ['IFCWALL', 'IFCSLAB']);
    assert.deepEqual([...map.values()], [[10, 20], [30]]);
    assert.deepEqual(map.set('IFCDOOR', [40]).get('IFCSLAB'), [30]);
    map.forEach((_ids, _key, selfMap) => selfMap.clear());
    assert.equal(map.size, 0);
    assert.equal(map.has('IFCWALL'), false);
    assert.equal(map.get('IFCWALL'), undefined);
  });

  it('normalizes mixed-case CompactEntityIndex typeStrings to uppercase like the Map path', () => {
    const store = makeTestStore();
    const b = new CompactEntityIndexBuilder(2);
    b.add(10, 'IfcWall', 0, 12);
    b.add(20, 'IFCWALL', 12, 12);
    store.entityIndex = { byId: b.build(), byType: new Map([['IFCWALL', [10, 20]]]) };
    const buf = encodeOpfsMeta(store, { totalVertices: 0, totalTriangles: 0, meshCount: 0, maxExpressId: 20, coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, hasLargeCoordinates: false } });
    const dec = decodeOpfsMeta(buf, store.source, () => {}, true)!;
    assert.equal(dec.dataStore.entityIndex.byId.get(10)?.type, 'IFCWALL');
    assert.deepEqual(dec.dataStore.entityIndex.byType.get('IFCWALL'), [10, 20]);
  });
});
