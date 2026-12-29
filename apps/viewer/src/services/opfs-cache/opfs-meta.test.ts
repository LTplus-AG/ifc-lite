/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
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
  IfcParser,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { exportModelIfcx } from '../../lib/export/model-ifcx-export.js';
import type { FlatSymbolic } from '../../lib/overlay-parse/symbolic-flat.js';
import { decodeOpfsMeta, encodeOpfsMeta, type OpfsGeometrySummary } from './opfs-meta-codec.js';
import {
  META_MAGIC,
  OPFS_SNAPSHOT_FORMAT_VERSION,
  PayloadPacker,
  packFramedSection,
  unpackFramedSection,
} from './opfs-format.js';
import { restoreInstancedEvidence } from './opfs-analysis-evidence.js';
import { createCsrByTypeMap } from './opfs-entity-index-codec.js';
import { createLazyUtf8StringTable } from './opfs-meta-helpers.js';

function makeTestStore(): IfcDataStore {
  const strings = new StringTable();
  const eb = new EntityTableBuilder(4, strings);
  eb.add(1, 'IFCPROJECT', '0Proj00000000000000001', 'Project Alpha', '', '', false, false);
  eb.add(10, 'IFCBUILDINGSTOREY', '0Stor00000000000000010', 'EG Straße 日本語', '', '', false, false);
  eb.add(100, 'IFCWALL', '0Wall00000000000000100', '\uFEFFWall-01', 'Outer wall', 'Standard', true, false);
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

const emptyGeometry: OpfsGeometrySummary = {
  totalVertices: 0,
  totalTriangles: 0,
  meshCount: 0,
  maxExpressId: 0,
  coordinateInfo: {
    originShift: { x: 0, y: 0, z: 0 },
    originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
    shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
    hasLargeCoordinates: false,
  },
};

describe('OPFS meta.bin, lazy strings, and CSR entity index codecs', () => {
  it('round-trips one enclosing AABB for disjoint flat pieces of the same entity (#12980)', () => {
    const store = makeTestStore();
    const piece: MeshData = {
      expressId: 100,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array(9),
      indices: new Uint32Array([0, 1, 2]),
      color: [1, 1, 1, 1],
    };
    const meshes: MeshData[] = [
      { ...piece, geometryAabb: { min: [1, 20, -9], max: [2, 24, -5] } },
      { ...piece, geometryAabb: { min: [8, -4, 0], max: [9, -3, 4] } },
      {
        ...piece,
        origin: [15, 0, 0],
        compact: {
          origin: [5, 0, 0], row: 0,
          payload: {
            bounds: Float64Array.of(5, 0, 0, 6, 1, 0),
            records: new Uint8Array(36), indices: Uint16Array.of(0, 1, 2),
            table: Uint32Array.of(0, 0, 3, 0, 3, 10, 3), windows: new Float64Array(3), cells: new Int32Array(3),
          },
        },
        get positions(): Float32Array { return assert.fail('compact placement bounds should not decode vertices'); },
      },
    ];
    const buffer = encodeOpfsMeta(store, { ...emptyGeometry, meshCount: meshes.length, maxExpressId: 100 },
      { analysis: { meshes, instanced: {} } });
    const decoded = decodeOpfsMeta(buffer, store.source, () => {}, true);
    assert.ok(decoded?.analysis);
    const rows = [...decoded.analysis.flat];
    assert.deepEqual(rows.map(row => row.expressId), [100]);
    assert.deepEqual(rows[0].geometryAabb, { min: [1, -4, -9], max: [9, 24, 4] });
    assert.deepEqual(rows[0].placementAabb, { min: [1, -4, -9], max: [16, 24, 4] });
    assert.deepEqual(meshes[0].geometryAabb, { min: [1, 20, -9], max: [2, 24, -5] });
  });

  it('round-trips meta.bin with LazyUtf8StringTable, byType CSR, SpatialHierarchy, georef, and FlatSymbolic', () => {
    const store = makeTestStore();
    const symbolic: FlatSymbolic = {
      typeNames: ['IfcGridAxis', 'IfcAnnotation'],
      polyPoints: new Float32Array([0, 0, 10, 0]),
      polyStart: new Uint32Array([0, 2]),
      polyOwner: new Uint32Array([10]),
      polyWorldY: new Float32Array([0]),
      polyFlags: new Uint8Array([0]),
      polyType: new Uint16Array([0]),
      circleCenterX: new Float32Array([12.25]),
      circleCenterY: new Float32Array([9.5]),
      circleRadius: new Float32Array([2.75]),
      circleStartAngle: new Float32Array([0]),
      circleEndAngle: new Float32Array([2 * Math.PI]),
      circleOwner: new Uint32Array([100]),
      circleWorldY: new Float32Array([3.25]),
      circleFlags: new Uint8Array([1]),
      circleType: new Uint16Array([1]),
      textContent: ['A-1'],
      textAlignment: ['center'],
      textX: new Float32Array([3.5]),
      textY: new Float32Array([6.75]),
      textDirX: new Float32Array([0.6]),
      textDirY: new Float32Array([0.8]),
      textHeight: new Float32Array([0.5]),
      textTargetPx: new Float32Array([24]),
      textColor: new Float32Array([0.25, 0.5, 0.75, 1]),
      textOwner: new Uint32Array([10]),
      textWorldY: new Float32Array([1.25]),
      textType: new Uint16Array([0]),
      fillPoints: new Float32Array([0, 0, 8, 0, 8, 8, 0, 8, 2, 2, 2, 4, 4, 2]),
      fillPointStart: new Uint32Array([0, 14]),
      fillHoles: new Uint32Array([4]),
      fillHoleStart: new Uint32Array([0, 1]),
      fillColor: new Float32Array([0.125, 0.625, 0.875, 1]),
      fillHatch: new Float32Array([0.5, 0.75, 1.5, 0.125]),
      fillOwner: new Uint32Array([100]),
      fillGeometryItem: new Uint32Array([200]),
      fillWorldY: new Float32Array([4.5]),
      fillFlags: new Uint8Array([5]),
      fillBackground: new Float32Array([0.75, 0.25, 0.5, 1]),
      fillType: new Uint16Array([1]),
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
      { meshedExpressIds: new Uint32Array([100]), symbolicFlat: symbolic, symbolicFlatComplete: true },
    );

    const decoded = decodeOpfsMeta(metaBuf, store.source, () => {}, true);
    assert.ok(decoded);
    assert.equal(decoded.dataStore.entityCount, 3);
    assert.equal(decoded.dataStore.entities.getName(10), 'EG Straße 日本語');
    assert.equal(decoded.dataStore.entities.getName(100), '\uFEFFWall-01');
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
    assert.deepEqual(decoded.symbolicFlat, symbolic);
    assert.equal(decoded.symbolicFlatComplete, true);

    // #12771 / #12979: preserve a hatch background when present and accept older sections without it.
    const legacy = { ...symbolic, fillFlags: new Uint8Array([1]) };
    delete legacy.fillBackground;
    const roundTripSymbolic = (symbolicFlat: FlatSymbolic) =>
      decodeOpfsMeta(encodeOpfsMeta(store, emptyGeometry, { symbolicFlat }), store.source, () => {}, true);
    const decodedLegacy = roundTripSymbolic(legacy);
    assert.deepEqual(decodedLegacy?.symbolicFlat, legacy);
    assert.equal(decodedLegacy?.symbolicFlatComplete, undefined);
    assert.equal(roundTripSymbolic({ ...symbolic, fillBackground: new Float32Array(3) }), null);
  });

  it('preserves ASCII, UTF-8, and literal leading U+FEFF in snapshot strings (#12978)', () => {
    const strings = ['', 'ASCII_Wall_01', 'Geschoss_ÜÖÄ', '建築モデル', 'Wall', '\uFEFFWall', '\uFEFF'];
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

  it('materializes only requested CSR byType buckets before value iteration (#12978)', () => {
    const typeEntityIds = new Uint32Array([10, 20, 30]);
    const map = createCsrByTypeMap(['IFCWALL', 'IFCSLAB'], new Uint32Array([0, 2, 3]), typeEntityIds);
    assert.equal(map.size, 2);
    assert.equal(map.has('IFCWALL'), true);
    assert.equal(map.has('IFCDOOR'), false);
    const slabIds = map.get('IFCSLAB');
    assert.deepEqual(slabIds, [30]);
    assert.deepEqual([...map.keys()], ['IFCWALL', 'IFCSLAB']);

    // The first wall lookup must still read the backing array after the slab lookup.
    typeEntityIds[0] = 11;
    assert.deepEqual(map.get('IFCWALL'), [11, 20]);
    assert.strictEqual(map.get('IFCSLAB'), slabIds);
    assert.deepEqual([...map.values()], [[11, 20], [30]]);
    assert.deepEqual(map.set('IFCDOOR', [40]).get('IFCSLAB'), [30]);
    map.forEach((_ids, _key, selfMap) => selfMap.clear());
    assert.equal(map.size, 0);
    assert.equal(map.has('IFCWALL'), false);
    assert.equal(map.get('IFCWALL'), undefined);
    assert.deepEqual(typeEntityIds, new Uint32Array([11, 20, 30]));
  });

  it('rejects malformed entity ID refs in valid metadata frames (#12978)', () => {
    const store = makeTestStore();
    const buffer = encodeOpfsMeta(store, emptyGeometry);
    const section = unpackFramedSection<{
      payloadBytes: number;
      entityIndex: Record<string, unknown>;
      deferredEntityIndex: Record<string, unknown>;
    }>(buffer, META_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION);
    assert.ok(section);

    const payload = new PayloadPacker();
    payload.place(new Uint8Array(buffer, section.payloadStart, section.payloadBytes));
    for (const key of ['entityIndex', 'deferredEntityIndex'] as const) {
      for (const ids of [undefined, null, [0, -4]]) {
        const invalid = packFramedSection(META_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, {
          ...section.table,
          [key]: { ...section.table[key], ids },
        }, payload);
        assert.equal(decodeOpfsMeta(invalid, store.source, () => {}), null);
      }
    }
  });

  it('distinguishes an absent deferred index from a present empty index (#12978)', () => {
    const store = makeTestStore();
    for (const deferredIndex of [undefined, new Map()] satisfies IfcDataStore['deferredEntityIndex'][]) {
      store.deferredEntityIndex = deferredIndex;
      const decoded = decodeOpfsMeta(encodeOpfsMeta(store, emptyGeometry), store.source, () => {});
      assert.ok(decoded);
      assert.equal(Object.hasOwn(decoded.dataStore, 'deferredEntityIndex'), deferredIndex !== undefined);
      assert.equal(decoded.dataStore.deferredEntityIndex?.size, deferredIndex?.size);
    }
  });

  it('normalizes mixed-case CompactEntityIndex typeStrings to uppercase like the Map path', () => {
    const store = makeTestStore();
    const b = new CompactEntityIndexBuilder(2);
    b.add(10, 'IfcWall', 0, 12);
    b.add(20, 'IFCWALL', 12, 12);
    store.entityIndex = { byId: b.build(), byType: new Map([['IFCWALL', [10, 20]]]) };
    const buf = encodeOpfsMeta(store, { ...emptyGeometry, maxExpressId: 20 });
    const dec = decodeOpfsMeta(buf, store.source, () => {}, true)!;
    assert.equal(dec.dataStore.entityIndex.byId.get(10)?.type, 'IFCWALL');
    assert.deepEqual(dec.dataStore.entityIndex.byType.get('IFCWALL'), [10, 20]);
  });

  it('restores each per-occurrence evidence map only when it is first read (#12980)', () => {
    const store = makeTestStore();
    const box = { min: [1, 2, 3] as [number, number, number], max: [4, 5, 6] as [number, number, number] };
    const instanced = { instancedGeometryHashes: new Map([[7, 11n]]), instancedGeometryAabbs: new Map([[7, box], [9, box]]) };
    const decoded = decodeOpfsMeta(encodeOpfsMeta(store, emptyGeometry, { analysis: { meshes: [], instanced } }), store.source, () => {});
    assert.ok(decoded?.analysis);
    const restored = restoreInstancedEvidence(decoded.analysis.instanced);
    assert.equal(typeof Object.getOwnPropertyDescriptor(restored, 'instancedGeometryAabbs')?.get, 'function', 'a reopen allocates no box per occurrence up front');
    assert.deepEqual(restored.instancedGeometryAabbs, instanced.instancedGeometryAabbs);
    assert.equal(restored.instancedGeometryAabbs, restored.instancedGeometryAabbs, 'one map, not one per read');
    assert.deepEqual({ ...restored }, { ...instanced, instancedGeometryVolumes: undefined }, 'a copied result carries the maps');
    const moved = new Map([[7, box]]);
    const shared = Object.defineProperties({} as typeof restored, Object.getOwnPropertyDescriptors(restored));
    restored.instancedGeometryAabbs = moved; // placement edits replace the map
    assert.equal(restored.instancedGeometryAabbs, moved);
    assert.deepEqual(shared.instancedGeometryAabbs, instanced.instancedGeometryAabbs, 'a snapshot of the result keeps its own');
  });

  it('reopens IFC5 and IFC5_DEV STEP snapshots with sourceKind step so full and changes-only IFCX export preserve Description and Tag (#15115)', async () => {
    for (const schemaToken of ['IFC5', 'IFC5_DEV'] as const) {
      const step = [
        'ISO-10303-21;',
        'HEADER;',
        "FILE_DESCRIPTION((''),'2;1');",
        "FILE_NAME('reopen.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
        `FILE_SCHEMA(('${schemaToken}'));`,
        'ENDSEC;',
        'DATA;',
        "#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,$,$);",
        "#10=IFCBUILDINGSTOREY('0000000000000000000010',$,'Level 1',$,$,$,$,'Ground Floor',.ELEMENT.,0.);",
        "#11=IFCRELAGGREGATES('0000000000000000000011',$,$,$,#1,(#10));",
        "#20=IFCWALL('0000000000000000000020',$,'Wall 1','An external wall','WallTypeA',$,$,'W-01',.STANDARD.);",
        "#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000021',$,$,$,(#20),#10);",
        'ENDSEC;',
        'END-ISO-10303-21;',
      ].join('\n');
      const parsed = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, { disableWorkerScan: true });
      const decoded = decodeOpfsMeta(encodeOpfsMeta(parsed, { ...emptyGeometry, maxExpressId: 21 }), parsed.source, () => {}, true);
      assert.ok(decoded, `expected decoded snapshot for ${schemaToken}`);
      assert.equal(decoded.dataStore.schemaVersion, 'IFC5');
      assert.equal(decoded.dataStore.sourceKind, 'step', `reopened ${schemaToken} STEP snapshot must carry sourceKind step`);

      const full = await exportModelIfcx({
        modelId: 'm1',
        dataStore: decoded.dataStore,
        geometryResult: null,
        idOffset: 0,
        models: new Map(),
        options: { includeGeometry: false, onlyKnownProperties: false },
      });
      const fullNodes = (JSON.parse(full.content) as { data: Array<{ path: string; attributes?: Record<string, unknown> }> }).data;
      const wall = fullNodes.find((node) => node.path === '0000000000000000000020')?.attributes;
      assert.equal(wall?.['bsi::ifc::prop::Description'], 'An external wall');
      assert.equal(wall?.['bsi::ifc::prop::ObjectType'], 'WallTypeA');
      assert.equal(wall?.['bsi::ifc::prop::Tag'], 'W-01');
      assert.equal(fullNodes.find((node) => node.path === '0000000000000000000010')?.attributes?.['bsi::ifc::prop::LongName'], 'Ground Floor');

      const view = new MutablePropertyView(decoded.dataStore.properties ?? null, 'm1');
      view.setAttribute(20, 'Description', 'Reopened description');
      view.setAttribute(20, 'Tag', 'W-99');
      const delta = await exportModelIfcx({
        modelId: 'm1',
        dataStore: decoded.dataStore,
        geometryResult: null,
        mutationView: view,
        idOffset: 0,
        models: new Map(),
        options: { includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([20]) },
      });
      const editedWall = (JSON.parse(delta.content) as { data: Array<{ path: string; attributes?: Record<string, unknown> }> }).data
        .find((node) => node.path === '0000000000000000000020')?.attributes;
      assert.equal(editedWall?.['bsi::ifc::prop::Description'], 'Reopened description');
      assert.equal(editedWall?.['bsi::ifc::prop::Tag'], 'W-99');
    }
  });
});
