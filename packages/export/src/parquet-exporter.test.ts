/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { ParquetExporter } from './parquet-exporter.js';
import { IfcParser, type EntityRef, type IfcDataStore } from '@ifc-lite/parser';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView as LiveMutablePropertyView } from '@ifc-lite/mutations';
import {
  StringTable,
  EntityTableBuilder,
  PropertyTableBuilder,
  RelationshipGraphBuilder,
  QuantityTableBuilder,
  PropertyValueType,
  RelationshipType,
  QuantityType,
  IfcTypeEnum,
} from '@ifc-lite/data';
import { tableFromIPC } from 'apache-arrow';
import { readParquet } from 'parquet-wasm';

// #2046: ParquetExporter walked `dataStore` tables directly (column-copy, no
// per-entity loop) and never accepted a `MutablePropertyView`, so it was
// blind to ALL overlay state, deletions included. StepExporter/Ifc5Exporter
// already resolve this via `getEffectiveEntityIndex(...).isDeleted()`
// (#2036, #2047). This file pins the deletion half only.

/** Decode a Parquet buffer back to plain row objects for assertions. */
function decodeParquet(bytes: Uint8Array): Record<string, unknown>[] {
  const readTable = readParquet(bytes);
  const ipc = readTable.intoIPCStream();
  const table = tableFromIPC(ipc);
  return table.toArray().map((row) => row.toJSON());
}

/**
 * `IfcDataStore.entityIndex.byId` is the read-only `EntityByIdIndex` surface
 * (a `Map` and the memory-optimised `CompactEntityIndex` both satisfy it), so
 * it has no `set`. These fixtures build a real `Map`, and some of them
 * populate it after the store is assembled — so keep the concrete `Map` type
 * on the fixture. Every `MockDataStore` is still an `IfcDataStore`.
 */
type MockDataStore = Omit<IfcDataStore, 'entityIndex'> & {
  entityIndex: { byId: Map<number, EntityRef>; byType: Map<string, number[]> };
};

function buildDataStore(): MockDataStore {
  const strings = new StringTable();

  // Two walls; Wall2 will be deleted via the overlay.
  const entityBuilder = new EntityTableBuilder(2, strings);
  entityBuilder.add(1, 'IFCWALL', 'wall-1-guid', 'Wall1', '', '');
  entityBuilder.add(2, 'IFCWALL', 'wall-2-guid', 'Wall2 (deleted)', '', '');

  const propertyBuilder = new PropertyTableBuilder(strings);
  propertyBuilder.add({
    entityId: 1,
    psetName: 'Pset_WallCommon',
    psetGlobalId: '',
    propName: 'IsExternal',
    value: true,
    propType: PropertyValueType.Boolean,
  });
  propertyBuilder.add({
    entityId: 2,
    psetName: 'Pset_WallCommon',
    psetGlobalId: '',
    propName: 'IsExternal',
    value: false,
    propType: PropertyValueType.Boolean,
  });

  const relBuilder = new RelationshipGraphBuilder();
  relBuilder.addEdge(10, 1, RelationshipType.ContainsElements, 100);
  relBuilder.addEdge(10, 2, RelationshipType.ContainsElements, 101);

  return {
    fileSize: 0,
    schemaVersion: 'IFC4',
    entityCount: 2,
    parseTime: 0,
    source: new Uint8Array(0),
    entityIndex: { byId: new Map<number, EntityRef>(), byType: new Map<string, number[]>() },
    strings,
    entities: entityBuilder.build(),
    properties: propertyBuilder.build(),
    quantities: new QuantityTableBuilder(strings).build(),
    relationships: relBuilder.build(),
  } as unknown as MockDataStore;
}

describe('ParquetExporter overlay deletions (#2046)', () => {
  it('omits an overlay-deleted entity from Entities.parquet', async () => {
    const dataStore = buildDataStore();
    const view = new LiveMutablePropertyView(null, 'm1');
    view.deleteEntity(2);

    const exporter = new ParquetExporter(dataStore, undefined, view);
    const bytes = await exporter.exportTable('entities');
    const rows = decodeParquet(bytes);

    const names = rows.map((r) => r.Name);
    expect(names).toContain('Wall1');
    expect(names).not.toContain('Wall2 (deleted)');
  });

  it('omits properties belonging to an overlay-deleted entity from Properties.parquet', async () => {
    const dataStore = buildDataStore();
    const view = new LiveMutablePropertyView(null, 'm1');
    view.deleteEntity(2);

    const exporter = new ParquetExporter(dataStore, undefined, view);
    const bytes = await exporter.exportTable('properties');
    const rows = decodeParquet(bytes);

    const entityIds = rows.map((r) => r.EntityId);
    expect(entityIds).toContain(1);
    expect(entityIds).not.toContain(2);
  });

  it('omits relationship edges touching an overlay-deleted entity from Relationships.parquet', async () => {
    const dataStore = buildDataStore();
    const view = new LiveMutablePropertyView(null, 'm1');
    view.deleteEntity(2);

    const exporter = new ParquetExporter(dataStore, undefined, view);
    const bytes = await exporter.exportTable('relationships');
    const rows = decodeParquet(bytes);

    const targetIds = rows.map((r) => r.TargetId);
    expect(targetIds).toContain(1);
    expect(targetIds).not.toContain(2);
  });

  it('reflects deletions made between two exports on the same instance', async () => {
    // The overlay index was memoised per instance and never invalidated, so a
    // second export replayed the first export's deletion set. `ParquetExporter`
    // has zero in-repo callers — every consumer is external, so "no caller does
    // that" is not a defence: construct once, export, edit, export again is an
    // ordinary external usage pattern and nothing in-repo constrains it.
    // (#2111 review)
    const dataStore = buildDataStore();
    const view = new LiveMutablePropertyView(null, 'm1');
    const exporter = new ParquetExporter(dataStore, undefined, view);

    // First export: nothing deleted yet, both walls present.
    const before = decodeParquet(await exporter.exportTable('entities')).map((r) => r.Name);
    expect(before).toContain('Wall1');
    expect(before).toContain('Wall2 (deleted)');

    // Delete through the SAME view the exporter holds, then export again.
    view.deleteEntity(2);
    const after = decodeParquet(await exporter.exportTable('entities')).map((r) => r.Name);

    expect(after).toContain('Wall1');
    expect(after).not.toContain('Wall2 (deleted)');
  });

  // Nothing in EXPRESS forbids two `IfcRelContainedInSpatialStructure`
  // instances from naming the same (storey, wall) pair (#3760). The graph
  // dedupes the edge to one, keeping the second `IfcRel*`'s express id on
  // `shadowedRelationshipIds` instead of dropping it — a real STEP record in
  // the source file. `writeRelationships` used to walk `edgeRelIds` alone,
  // so that shadowed `IfcRel*` never got its own `Relationships.parquet`
  // row (#3782 review).
  it('emits one Relationships.parquet row per shadowed IfcRel id, not just the survivor', async () => {
    const dataStore = buildDataStore();
    const relBuilder = new RelationshipGraphBuilder();
    relBuilder.addEdge(10, 1, RelationshipType.ContainsElements, 100);
    relBuilder.addEdge(10, 1, RelationshipType.ContainsElements, 102); // redundant IfcRel
    dataStore.relationships = relBuilder.build();

    const exporter = new ParquetExporter(dataStore);
    const bytes = await exporter.exportTable('relationships');
    const rows = decodeParquet(bytes);

    const relIdsFor10to1 = rows
      .filter((r) => r.SourceId === 10 && r.TargetId === 1)
      .map((r) => r.RelId)
      .sort();
    expect(relIdsFor10to1).toEqual([100, 102]);
  });

  // The row's `RelId` names an `IfcRel*` entity, and an `IfcRel*` record IS a
  // row in Entities.parquet (the columnar parser indexes it like any other
  // line). `writeRelationships` filtered only the two endpoints, so deleting
  // the relationship record itself left a `RelId` in Relationships.parquet
  // pointing at an entity no other table has. A deleted survivor must drop
  // its own row while a still-live shadowed `IfcRel*` keeps the connection —
  // the same rule `edgeSurvives` applies in the CLI/MCP `related()` path.
  it('drops a Relationships.parquet row whose own IfcRel entity is deleted, keeping a live shadowed one', async () => {
    const dataStore = buildDataStore();
    const relBuilder = new RelationshipGraphBuilder();
    relBuilder.addEdge(10, 1, RelationshipType.ContainsElements, 100);
    relBuilder.addEdge(10, 1, RelationshipType.ContainsElements, 102); // redundant IfcRel
    dataStore.relationships = relBuilder.build();

    const view = new LiveMutablePropertyView(null, 'm1');
    view.deleteEntity(100); // delete the surviving IfcRel record, not an endpoint

    const exporter = new ParquetExporter(dataStore, undefined, view);
    const rows = decodeParquet(await exporter.exportTable('relationships'));

    const relIds = rows.filter((r) => r.SourceId === 10 && r.TargetId === 1).map((r) => r.RelId);
    expect(relIds).toEqual([102]);
  });

  it('drops the edge entirely from Relationships.parquet once every IfcRel record naming it is deleted', async () => {
    const dataStore = buildDataStore();
    const relBuilder = new RelationshipGraphBuilder();
    relBuilder.addEdge(10, 1, RelationshipType.ContainsElements, 100);
    relBuilder.addEdge(10, 1, RelationshipType.ContainsElements, 102);
    dataStore.relationships = relBuilder.build();

    const view = new LiveMutablePropertyView(null, 'm1');
    view.deleteEntity(100);
    view.deleteEntity(102);

    const exporter = new ParquetExporter(dataStore, undefined, view);
    const rows = decodeParquet(await exporter.exportTable('relationships'));

    expect(rows.filter((r) => r.SourceId === 10 && r.TargetId === 1)).toEqual([]);
  });

  it('still exports everything when no mutation view is supplied (back-compat)', async () => {
    const dataStore = buildDataStore();
    const exporter = new ParquetExporter(dataStore);
    const bytes = await exporter.exportTable('entities');
    const rows = decodeParquet(bytes);

    const names = rows.map((r) => r.Name);
    expect(names).toContain('Wall1');
    expect(names).toContain('Wall2 (deleted)');
  });

  it('omits quantities belonging to an overlay-deleted entity from Quantities.parquet', async () => {
    // writeQuantities computes its own `keep` from `effective.isDeleted`, same
    // shape as writeProperties above, but nothing previously exercised it —
    // an entity-level filter with zero coverage on this table specifically.
    const dataStore = buildDataStore();
    const quantityBuilder = new QuantityTableBuilder(dataStore.strings);
    quantityBuilder.add({
      entityId: 1,
      qsetName: 'Qto_WallBaseQuantities',
      quantityName: 'NetSideArea',
      quantityType: QuantityType.Area,
      value: 10,
      formula: '',
    });
    quantityBuilder.add({
      entityId: 2,
      qsetName: 'Qto_WallBaseQuantities',
      quantityName: 'NetSideArea',
      quantityType: QuantityType.Area,
      value: 20,
      formula: '',
    });
    dataStore.quantities = quantityBuilder.build();

    const view = new LiveMutablePropertyView(null, 'm1');
    view.deleteEntity(2);

    const exporter = new ParquetExporter(dataStore, undefined, view);
    const rows = decodeParquet(await exporter.exportTable('quantities'));

    const entityIds = rows.map((r) => r.EntityId);
    expect(entityIds).toContain(1);
    expect(entityIds).not.toContain(2);
  });
});

describe('ParquetExporter effective entity rows (#5249)', () => {
  it('writes created entities after source rows with effective root fields and omits tombstones', async () => {
    const store = buildDataStore();
    const view = new LiveMutablePropertyView(null, 'm1');
    view.setExpressIdWatermark(2);
    view.deleteEntity(2);
    const wall = view.createEntity('IfcWall', ['new-wall-guid', null, 'Draft wall', 'Draft description', 'Partition']);
    view.setAttribute(wall.expressId, 'Name', 'Authored wall');
    view.setPositionalAttribute(wall.expressId, 3, 'Final description');
    view.setEntityType(wall.expressId, 'IfcDoor');
    const transient = view.createEntity('IfcWall', ['transient-guid', null, 'Transient']);
    view.deleteEntity(transient.expressId);
    const wallType = view.createEntity('IfcWallType', ['new-type-guid', null, 'Authored type']);

    const rows = decodeParquet(await new ParquetExporter(store, undefined, view).exportTable('entities'));

    expect(rows.map((row) => row.ExpressId)).toEqual([1, wall.expressId, wallType.expressId]);
    expect(rows.find((row) => row.ExpressId === wall.expressId)).toMatchObject({
      GlobalId: 'new-wall-guid', Name: 'Authored wall', Description: 'Final description',
      Type: 'IfcDoor', ObjectType: 'Partition', HasGeometry: false, IsType: false,
      ContainedInStorey: -1, DefinedByType: -1, GeometryIndex: -1,
    });
    expect(rows.find((row) => row.ExpressId === wallType.expressId)).toMatchObject({
      Type: 'IfcWallType', IsType: true,
    });
  });
});

function mesh(partial: Partial<MeshData> & { expressId: number }): MeshData {
  return {
    positions: new Float32Array(),
    normals: new Float32Array(),
    indices: new Uint32Array(),
    color: [1, 1, 1, 1],
    ...partial,
  } as MeshData;
}

function geometry(meshes: MeshData[]): GeometryResult {
  const totalVertices = meshes.reduce((n, m) => n + m.positions.length / 3, 0);
  const totalTriangles = meshes.reduce((n, m) => n + m.indices.length / 3, 0);
  return {
    meshes,
    totalVertices,
    totalTriangles,
    coordinateInfo: {
      originShift: [0, 0, 0],
      originalBounds: { min: [0, 0, 0], max: [0, 0, 0] },
      shiftedBounds: { min: [0, 0, 0], max: [0, 0, 0] },
      hasLargeCoordinates: false,
    },
  } as unknown as GeometryResult;
}

describe('ParquetExporter overlay deletions reach the geometry tables', () => {
  // writeVertexBuffer/writeIndexBuffer/writeMeshes never called getEffective()
  // at all: Entities/Properties/Quantities/Relationships/SpatialHierarchy all
  // drop a tombstoned entity's rows, but VertexBuffer.parquet, IndexBuffer.parquet
  // and Meshes.parquet kept emitting its geometry unfiltered. The resulting
  // .bos archive is internally inconsistent — Meshes.ExpressId (and the
  // vertices/indices it points into) names an entity Entities.parquet no
  // longer has a row for.
  function buildStoreAndGeometry() {
    const dataStore = buildDataStore();
    const meshes: MeshData[] = [
      mesh({
        expressId: 1,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]),
        normals: new Float32Array(9),
        indices: new Uint32Array([0, 1, 2]),
      }),
      mesh({
        expressId: 2,
        positions: new Float32Array([5, 5, 5, 6, 5, 5, 6, 6, 5]),
        normals: new Float32Array(9),
        indices: new Uint32Array([0, 1, 2]),
      }),
    ];
    return { dataStore, geo: geometry(meshes) };
  }

  it('keeps SpatialHierarchy\'s -1 "no parent" sentinel a -1', async () => {
    // BuildingId / SiteId / SpaceId use -1 for "none" - a storey directly under
    // the project has no building. Declaring those columns UNSIGNED turned that
    // into 4294967295: an id-shaped number where an obviously-absent marker
    // belongs, which is the same class of defect as the wrap the next test
    // guards against. They are deliberately NOT in UINT32_COLUMNS.
    //
    // Read out of the .bos archive because `SpatialHierarchy.parquet` is
    // written only there, not by `exportTable`.
    // A storey directly under the project: no building, so BuildingId AND
    // SiteId are both the sentinel. That is the shape the corruption showed up
    // in, and the default fixture has no spatial hierarchy at all.
    const dataStore = buildDataStoreWithById();
    dataStore.spatialHierarchy = {
      project: {
        expressId: 100,
        type: IfcTypeEnum.IfcProject,
        name: 'P',
        children: [{ expressId: 200, type: IfcTypeEnum.IfcBuildingStorey, name: 'Level 0', children: [], elements: [1] }],
        elements: [],
      },
      byStorey: new Map([[200, [1]]]),
      bySpace: new Map(),
    } as unknown as MockDataStore['spatialHierarchy'];

    const JSZip = (await import('jszip')).default;
    const archive = await JSZip.loadAsync(
      await new ParquetExporter(dataStore).exportBOS({ includeGeometry: false }),
    );
    const entry = archive.file('SpatialHierarchy.parquet');
    expect(entry, 'the archive has no SpatialHierarchy.parquet').toBeTruthy();
    const rows = decodeParquet(await entry!.async('uint8array'));
    expect(rows.length).toBeGreaterThan(0);

    for (const row of rows) {
      // 4294967295 is -1 read as unsigned: the exact corruption being guarded.
      expect(Number(row.BuildingId)).toBe(-1);
      expect(Number(row.SiteId)).toBe(-1);
    }
  });

  it('writes ZIP version-needed 2.0 on every DEFLATE entry of the .bos archive (#3612)', async () => {
    // JSZip hardcoded "version needed to extract" to 1.0 on every entry while
    // compressing with DEFLATE, which the ZIP APPNOTE (4.4.3) says needs 2.0.
    // Read the raw headers: JSZip's own reader never checks the field.
    const bytes = await new ParquetExporter(buildDataStoreWithById()).exportBOS({ includeGeometry: false });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = bytes.length - 22;
    while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd--;
    expect(eocd).toBeGreaterThanOrEqual(0);
    const count = view.getUint16(eocd + 10, true);
    expect(count).toBeGreaterThan(1);
    let p = view.getUint32(eocd + 16, true);
    for (let i = 0; i < count; i++) {
      expect(view.getUint32(p, true)).toBe(0x02014b50);
      const lfh = view.getUint32(p + 42, true);
      expect(view.getUint16(p + 10, true), 'central directory method').toBe(8);
      expect(view.getUint16(p + 6, true), 'central directory version needed').toBe(0x0014);
      expect(view.getUint32(lfh, true)).toBe(0x04034b50);
      expect(view.getUint16(lfh + 4, true), 'local header version needed').toBe(0x0014);
      p += 46 + view.getUint16(p + 28, true) + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
    }
  });

  it('exports edited and authored containment from the effective relationships (#5249)', async () => {
    const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCBUILDINGSTOREY('0Storey0000000000000010',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#11=IFCBUILDINGSTOREY('0Storey0000000000000011',$,'Level 2',$,$,$,$,$,.ELEMENT.,3.);
#21=IFCRELAGGREGATES('0RelAggregate0000000021',$,$,$,#1,(#10,#11));
#30=IFCWALL('0Wall00000000000000030',$,'Wall A',$,$,$,$,$,$);
#40=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelContained0000000040',$,$,$,(#30),#10);
ENDSEC;
END-ISO-10303-21;`;
    const bytes = new TextEncoder().encode(ifc);
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const view = new LiveMutablePropertyView(null, 'm1');
    view.setExpressIdWatermark(40);
    const exporter = new ParquetExporter(store, undefined, view);
    const JSZip = (await import('jszip')).default;
    const spatialRows = async () => {
      const archive = await JSZip.loadAsync(await exporter.exportBOS({ includeGeometry: false }));
      return decodeParquet(await archive.file('SpatialHierarchy.parquet')!.async('uint8array'));
    };

    expect((await spatialRows()).map(({ ElementId, StoreyId }) => [ElementId, StoreyId])).toEqual([[30, 10]]);
    view.setPositionalAttribute(40, 5, '#11');
    expect((await spatialRows()).map(({ ElementId, StoreyId }) => [ElementId, StoreyId])).toEqual([[30, 11]]);

    view.deleteEntity(40);
    const wall = view.createEntity('IfcWall', ['0Wall00000000000000041', null, 'Wall B', null, null, null, null, null, null]);
    view.createEntity('IfcRelContainedInSpatialStructure',
      ['0RelContained0000000042', null, null, null, ['#30', `#${wall.expressId}`], '#11']);
    expect((await spatialRows()).map(({ ElementId, StoreyId }) => [ElementId, StoreyId]))
      .toEqual([[30, 11], [wall.expressId, 11]]);

    view.deleteEntity(11);
    expect(await spatialRows()).toEqual([]);
  });

  it('exports an express id above 2^31 without wrapping it negative', async () => {
    // IFC entity ids are bounded only by the `u32` every reader here uses -
    // `Uint32Array` in the parser's entity index, `u32` in the Rust crates - so
    // an id at or above 2_147_483_648 is reachable input. Arrow's content
    // inference reaches for Int32 on any whole number, which turned such an id
    // NEGATIVE: still id-shaped, joins to nothing, in a file that opens fine.
    const strings = new StringTable();
    const big = 3_000_000_000;
    const entityBuilder = new EntityTableBuilder(1, strings);
    entityBuilder.add(big, 'IFCWALL', 'wall-big-guid', 'Wall Big', '', '');
    const dataStore = {
      ...buildDataStore(),
      entities: entityBuilder.build(),
    } as MockDataStore;

    const rows = decodeParquet(await new ParquetExporter(dataStore).exportTable('entities'));
    expect(rows.map((r) => Number(r.ExpressId))).toEqual([big]);
  });

  it('omits a deleted entity from Meshes.parquet', async () => {
    const { dataStore, geo } = buildStoreAndGeometry();
    const view = new LiveMutablePropertyView(null, 'm1');
    view.deleteEntity(2);

    const exporter = new ParquetExporter(dataStore, geo, view);
    const entityIds = decodeParquet(await exporter.exportTable('entities')).map((r) => r.ExpressId);
    const meshIds = decodeParquet(await exporter.exportTable('meshes')).map((r) => r.ExpressId);

    expect(entityIds).toEqual([1]);
    // Every id Meshes.parquet names must have a row in Entities.parquet.
    expect(meshIds.every((id) => entityIds.includes(id))).toBe(true);
  });

  it('drops the deleted entity\'s vertices from VertexBuffer.parquet', async () => {
    const { dataStore, geo } = buildStoreAndGeometry();
    const view = new LiveMutablePropertyView(null, 'm1');
    view.deleteEntity(2);

    const exporter = new ParquetExporter(dataStore, geo, view);
    const vertexRows = decodeParquet(await exporter.exportTable('vertices'));

    // Mesh 2's vertices are all at X=5/6 — surviving mesh 1 only touches X=0/1.
    expect(vertexRows.some((r) => Number(r.X) >= 5)).toBe(false);
    expect(vertexRows).toHaveLength(3);
  });

  it('drops the deleted entity\'s triangles from IndexBuffer.parquet', async () => {
    const { dataStore, geo } = buildStoreAndGeometry();
    const view = new LiveMutablePropertyView(null, 'm1');
    view.deleteEntity(2);

    const exporter = new ParquetExporter(dataStore, geo, view);
    const indexRows = decodeParquet(await exporter.exportTable('indices'));

    expect(indexRows).toHaveLength(1);
  });

  it('still exports all geometry when no mutation view is supplied (back-compat)', async () => {
    const { dataStore, geo } = buildStoreAndGeometry();
    const exporter = new ParquetExporter(dataStore, geo);

    const meshIds = decodeParquet(await exporter.exportTable('meshes')).map((r) => r.ExpressId);
    expect(meshIds).toEqual([1, 2]);
  });

  /**
   * Deleting the LAST mesh cannot expose a misaligned offset — nothing
   * follows it. The regression this fix is exposed to is a mesh dropped in
   * the MIDDLE: `writeMeshes` reports the `VertexStart`/`IndexStart` that
   * `writeVertexBuffer`/`writeIndexBuffer` accumulate, so if the three
   * loops ever stop skipping the same set, every later mesh points at
   * another mesh's vertices. That reads as geometry silently attached to
   * the wrong element, which no count would reveal.
   *
   * Three meshes, delete the middle one, and assert the survivor's start
   * offsets closed the gap rather than preserving it.
   */
  it('keeps VertexStart/IndexStart aligned when a MIDDLE mesh is deleted', async () => {
    const dataStore = buildDataStore();
    const meshes: MeshData[] = [
      mesh({
        expressId: 1,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]),
        normals: new Float32Array(9),
        indices: new Uint32Array([0, 1, 2]),
      }),
      mesh({
        expressId: 2,
        positions: new Float32Array([5, 5, 5, 6, 5, 5, 6, 6, 5]),
        normals: new Float32Array(9),
        indices: new Uint32Array([0, 1, 2]),
      }),
      mesh({
        expressId: 3,
        positions: new Float32Array([9, 9, 9, 8, 9, 9, 8, 8, 9]),
        normals: new Float32Array(9),
        indices: new Uint32Array([0, 1, 2]),
      }),
    ];
    const geo = geometry(meshes);
    const view = new LiveMutablePropertyView(null, 'm1');
    view.deleteEntity(2);

    const exporter = new ParquetExporter(dataStore, geo, view);
    const meshRows = decodeParquet(await exporter.exportTable('meshes'));
    const vertexRows = decodeParquet(await exporter.exportTable('vertices'));

    expect(meshRows.map((r) => r.ExpressId)).toEqual([1, 3]);
    // Mesh 3 must start immediately after mesh 1's three vertices — NOT at 6,
    // which is where it would sit if the deleted mesh's span were still
    // counted.
    expect(Number(meshRows[1].VertexStart)).toBe(3);
    expect(Number(meshRows[1].IndexStart)).toBe(3);
    expect(vertexRows).toHaveLength(6);
    // And the offset must actually land on mesh 3's own data (X = 9), not
    // mesh 2's (X = 5) — an aligned-looking number pointing at the wrong
    // vertices is the failure this guards.
    expect(Number(vertexRows[Number(meshRows[1].VertexStart)].X)).toBe(9);
  });
});

/**
 * `buildDataStore` above leaves `entityIndex.byId` empty, which is fine for
 * the deletion tests (deletion only needs tombstone membership) but not for
 * a retype probe: `EffectiveEntityIndex.typeOf` resolves an existing (not
 * overlay-created) entity's ref via `CompleteEntityIndex.get`, which reads
 * `entityIndex.byId` — an empty map makes every id "not found" regardless of
 * what the overlay says. Populate it like `retype.test.ts` /
 * `reference-collector.test.ts` do.
 */
function buildDataStoreWithById(): MockDataStore {
  const dataStore = buildDataStore();
  dataStore.entityIndex.byId.set(1, { expressId: 1, type: 'IFCWALL', byteOffset: 0, byteLength: 0, lineNumber: 0 });
  dataStore.entityIndex.byId.set(2, { expressId: 2, type: 'IFCWALL', byteOffset: 0, byteLength: 0, lineNumber: 0 });
  return dataStore;
}

describe('ParquetExporter overlay retypes', () => {
  // StepExporter/Ifc5Exporter resolve `effective.typeOf(id)` before emitting
  // an entity's class (`const effectiveType = typeMut?.newType ?? entity.type`
  // in `step-overlay-entities.ts`), so a `setEntityType` retype changes what
  // those two
  // exporters write. `writeEntities` filters rows by `effective.isDeleted`
  // (the #2046 fix); before this fix it still read `Type` straight off
  // `entities.typeEnum` — the SOURCE class — never consulting the same
  // `effective` index's `typeOf`, so a retyped-then-exported entity landed
  // in Entities.parquet under its PRE-retype class, disagreeing with what
  // StepExporter/Ifc5Exporter wrote for the identical overlay. This test
  // guards against that regression.
  it('reflects an overlay retype in the Type column, matching StepExporter/Ifc5Exporter', async () => {
    const dataStore = buildDataStoreWithById();
    const view = new LiveMutablePropertyView(null, 'm1');
    view.setEntityType(1, 'IfcColumn', 'user');

    const exporter = new ParquetExporter(dataStore, undefined, view);
    const rows = decodeParquet(await exporter.exportTable('entities'));

    const wall1 = rows.find((r) => r.Name === 'Wall1');
    expect(wall1?.Type).toBe('IfcColumn');
  });

  // Guard on the fix itself. `effective.typeOf` answers for EVERY indexed
  // entity, not only retyped ones, and it answers UPPERCASE — so sourcing the
  // column from it unconditionally and re-deriving PascalCase through
  // IFC_ENTITY_NAMES silently changes UNTOUCHED rows whose type is missing
  // from that table. Four of the 125 enum types are: IfcProxy,
  // IfcSolidStratum, IfcVoidStratum, IfcWaterStratum. IfcProxy in particular
  // is common in real models, so this would corrupt the Type column of every
  // proxy row in any export that carried an overlay at all.
  it('leaves an untouched IfcProxy row PascalCase when an unrelated entity is retyped', async () => {
    const strings = new StringTable();
    const entityBuilder = new EntityTableBuilder(2, strings);
    entityBuilder.add(1, 'IFCWALL', 'wall-1-guid', 'Wall1', '', '');
    entityBuilder.add(2, 'IFCPROXY', 'proxy-1-guid', 'Proxy1', '', '');

    const dataStore = {
      ...buildDataStore(),
      entities: entityBuilder.build(),
      strings,
    } satisfies MockDataStore;
    dataStore.entityIndex.byId.set(1, { expressId: 1, type: 'IFCWALL', byteOffset: 0, byteLength: 0, lineNumber: 0 });
    dataStore.entityIndex.byId.set(2, { expressId: 2, type: 'IFCPROXY', byteOffset: 0, byteLength: 0, lineNumber: 0 });

    // Retype a DIFFERENT entity, so the overlay exists and `effective` is
    // non-null, but the proxy row itself is untouched.
    const view = new LiveMutablePropertyView(null, 'm1');
    view.setEntityType(1, 'IfcColumn', 'user');

    const exporter = new ParquetExporter(dataStore, undefined, view);
    const rows = decodeParquet(await exporter.exportTable('entities'));

    expect(rows.find((r) => r.Name === 'Proxy1')?.Type).toBe('IfcProxy');
    // Control: the retype still applies, so this is not passing because the
    // overlay was ignored wholesale.
    expect(rows.find((r) => r.Name === 'Wall1')?.Type).toBe('IfcColumn');
  });

  // Louis True's review of #2318: the retype branch resolves the overlay's
  // (always-UPPERCASE, see `EffectiveEntityIndex.effectiveType`) answer back
  // to PascalCase via `IFC_ENTITY_NAMES[effectiveType] ?? effectiveType` —
  // falling back to the raw uppercase string whenever the table has no entry.
  // `IfcProxy` is exactly one of the four names that WAS missing from that
  // table before #2319 (see the test above), so retyping an entity TO
  // `IfcProxy` exercises the same lookup this fallback depends on, from the
  // opposite direction: not "does an untouched IfcProxy row keep its case"
  // but "does a row retyped to IfcProxy gain the correct case". A future
  // regression that drops `IFCPROXY` from `IFC_ENTITY_NAMES` again would
  // silently degrade this row to `IFCPROXY` and only this test would catch
  // it in the retype path specifically.
  it('renders a row retyped to IfcProxy as PascalCase, not the raw uppercase enum key', async () => {
    const dataStore = buildDataStoreWithById();
    const view = new LiveMutablePropertyView(null, 'm1');
    view.setEntityType(1, 'IfcProxy', 'user');

    const exporter = new ParquetExporter(dataStore, undefined, view);
    const rows = decodeParquet(await exporter.exportTable('entities'));

    const wall1 = rows.find((r) => r.Name === 'Wall1');
    expect(wall1?.Type).toBe('IfcProxy');
  });

  // CodeRabbit review of #2318 (Major) asked for this fallback to be pinned
  // "with an unrelated overlay retype" present. That construction turns out
  // not to discriminate: `effective.typeOf` answers uppercase for EVERY
  // indexed entity as soon as ANY `MutablePropertyView` is attached (even
  // with zero mutations — `getEffectiveEntityIndex`'s `sourceOnly` index
  // still answers `base.get(id)?.type.toUpperCase()`), and the override
  // branch's `IFC_ENTITY_NAMES[effectiveType] ?? effectiveType` falls back to
  // that same raw uppercase string whenever the table misses. So an
  // untouched out-of-enum row lands on the same raw name whether `source`
  // itself is the correct `getTypeName` answer or the pre-fix
  // `IfcTypeEnumToString` literal 'Unknown' — verified by mutating
  // `parquet-exporter.ts` back to `IfcTypeEnumToString(entities.typeEnum[idx])`
  // and re-running an overlay-attached version of this test: still 9/9 green,
  // because `source.toUpperCase() = 'UNKNOWN'` disagrees with
  // `effectiveType = 'IFCSOMEUNKNOWN'`, so it takes the override branch and
  // recovers the raw name from `?? effectiveType` regardless of what `source`
  // was. The literal-'Unknown' regression is reachable only when NO overlay
  // is attached at all: `getEffective()` returns `null` (not merely an
  // unmutated overlay), `effectiveType` is `undefined`, and the ternary's
  // first arm returns `source` unmodified — the one path where `source`'s own
  // correctness is what's on the line. This test targets that path.
  //
  // `entities.getTypeName(id)` (entity-table.ts) falls back to the raw parsed
  // type name for a type outside the generated enum; `IfcTypeEnumToString`
  // alone collapses it to the literal string 'Unknown' (entity-table.test.ts's
  // 'returns the rawTypeName fallback for unknown enum types' pins the same
  // fallback one layer down).
  it('renders an out-of-enum row on its raw parsed type name, not "Unknown", when exported with no overlay at all', async () => {
    const strings = new StringTable();
    const entityBuilder = new EntityTableBuilder(1, strings);
    entityBuilder.add(1, 'IFCSOMEUNKNOWN', 'unknown-1-guid', 'Unknown1', '', '');

    const dataStore = {
      ...buildDataStore(),
      entities: entityBuilder.build(),
      strings,
    } as IfcDataStore;

    // No `mutationView` argument at all: `getEffective()` returns `null`, so
    // `effectiveType` is `undefined` and the ternary's first arm — the one
    // that returns `source` as-is — is what's under test.
    const exporter = new ParquetExporter(dataStore);
    const rows = decodeParquet(await exporter.exportTable('entities'));

    const unknownType = rows.find((r) => r.Name === 'Unknown1')?.Type;
    expect(unknownType).not.toBe('Unknown');
    expect((unknownType as string).toLowerCase()).toContain('someunknown');
  });
});

// Independent-reader parity hunt: `IfcParser.parseColumnar` (`packages/parser`'s
// only parse path, used by every real caller) never calls `.add()` on the
// `PropertyTableBuilder`/`QuantityTableBuilder` it constructs — properties and
// quantities are served lazily through `onDemandPropertyMap`/
// `onDemandQuantityMap` + `store.getProperties()`/`store.getQuantities()`
// instead. `writeProperties`/`writeQuantities` read `store.properties`/
// `store.quantities` (the never-populated bulk table) directly, so
// `Properties.parquet`/`Quantities.parquet` came out with zero rows for every
// model parsed the normal way — verified independently: DuckDB opened the
// exported `.bos` archive from `tests/models/ara3d/duplex.ifc` (a real parse,
// not this file's hand-built fixtures) and read back 0 rows from both tables
// despite the source file carrying 2,960 `IFCPROPERTYSET`/
// `IFCRELDEFINESBYPROPERTIES`/`IFCELEMENTQUANTITY` lines. `Entities.parquet`
// and `Relationships.parquet` — populated eagerly during parse, unaffected by
// this gap — read back correctly throughout, so this test's mock leaves them
// on the ordinary bulk-table path as the control.
describe('ParquetExporter on-demand properties/quantities (independent-reader parity hunt)', () => {
  function buildOnDemandDataStore(): MockDataStore {
    const strings = new StringTable();

    const entityBuilder = new EntityTableBuilder(1, strings);
    entityBuilder.add(1, 'IFCWALL', 'wall-1-guid', 'Wall1', '', '');

    const relBuilder = new RelationshipGraphBuilder();
    relBuilder.addEdge(10, 1, RelationshipType.ContainsElements, 100);

    // Empty bulk tables — exactly what `parseLite` produces: the builders
    // exist but nothing was ever `.add()`-ed to them.
    const emptyProperties = new PropertyTableBuilder(strings).build();
    const emptyQuantities = new QuantityTableBuilder(strings).build();

    const onDemandPropertyMap = new Map<number, number[]>([[1, [200]]]);
    const onDemandQuantityMap = new Map<number, number[]>([[1, [300]]]);

    const store = {
      fileSize: 0,
      schemaVersion: 'IFC4',
      entityCount: 1,
      parseTime: 0,
      source: new Uint8Array(0),
      entityIndex: { byId: new Map<number, EntityRef>(), byType: new Map<string, number[]>() },
      strings,
      entities: entityBuilder.build(),
      properties: emptyProperties,
      quantities: emptyQuantities,
      relationships: relBuilder.build(),
      onDemandPropertyMap,
      onDemandQuantityMap,
      // Stand in for `extractPropertiesOnDemand`/`extractQuantitiesOnDemand`
      // without a real source buffer to re-parse — same shape the real
      // accessor returns (`packages/data/src/property-table.ts`'s
      // `PropertySet`/`packages/data/src/quantity-table.ts`'s `QuantitySet`).
      getProperties: (expressId: number) => {
        if (expressId !== 1) return [];
        return [{
          name: 'Pset_WallCommon',
          globalId: 'pset-1-guid',
          properties: [
            { name: 'IsExternal', type: PropertyValueType.Boolean, value: true },
            { name: 'Reference', type: PropertyValueType.String, value: 'Basic Wall' },
            // IfcPropertyBoundedValue keeps a REAL type tag but its on-demand
            // representation is a display string, not a scalar measurement.
            { name: 'PermittedLength', type: PropertyValueType.Real, value: '0.25 [0.1 – 0.5]' },
            { name: 'NominalLength', type: PropertyValueType.Real, value: 0.25 },
          ],
        }];
      },
      getQuantities: (expressId: number) => {
        if (expressId !== 1) return [];
        return [{
          name: 'Qto_WallBaseQuantities',
          quantities: [
            { name: 'Length', type: QuantityType.Length, value: 4.2 },
          ],
        }];
      },
    } as unknown as MockDataStore;

    return store;
  }

  it('reads Properties.parquet through onDemandPropertyMap when the bulk table is empty', async () => {
    const dataStore = buildOnDemandDataStore();
    const exporter = new ParquetExporter(dataStore);
    const rows = decodeParquet(await exporter.exportTable('properties'));

    expect(rows).toHaveLength(4);
    const isExternal = rows.find((r) => r.PropName === 'IsExternal');
    expect(isExternal?.EntityId).toBe(1);
    expect(isExternal?.PsetName).toBe('Pset_WallCommon');
    expect(isExternal?.ValueBool).toBe(true);
    const reference = rows.find((r) => r.PropName === 'Reference');
    expect(reference?.ValueString).toBe('Basic Wall');
    const bounded = rows.find((r) => r.PropName === 'PermittedLength');
    expect(bounded?.ValueString).toBe('0.25 [0.1 – 0.5]');
    expect(bounded?.ValueReal).toBeNull();
    const scalar = rows.find((r) => r.PropName === 'NominalLength');
    expect(scalar?.ValueReal).toBeCloseTo(0.25);
  });

  it('exports live property and quantity edits plus sets on a created entity (#5249)', async () => {
    const store = buildOnDemandDataStore();
    const view = new LiveMutablePropertyView(null, 'm1');
    view.setOnDemandExtractor(id => store.getProperties(id));
    view.setQuantityExtractor(id => store.getQuantities(id));
    view.setExpressIdWatermark(1);
    view.setProperty(1, 'Pset_WallCommon', 'Reference', 'Edited wall');
    view.deleteProperty(1, 'Pset_WallCommon', 'IsExternal');
    view.setQuantity(1, 'Qto_WallBaseQuantities', 'Length', 9.5, QuantityType.Length);
    const created = view.createEntity('IfcWall', ['new-guid', null, 'New wall']);
    view.createPropertySet(created.expressId, 'Pset_New', [{ name: 'Code', value: 'N-1' }]);
    view.createQuantitySet(created.expressId, 'Qto_New', [{ name: 'Height', value: 2.4, quantityType: QuantityType.Length }]);

    const exporter = new ParquetExporter(store, undefined, view);
    const properties = decodeParquet(await exporter.exportTable('properties'));
    const quantities = decodeParquet(await exporter.exportTable('quantities'));
    expect(properties.find(r => r.PropName === 'Reference')?.ValueString).toBe('Edited wall');
    expect(properties.some(r => r.PropName === 'IsExternal')).toBe(false);
    expect(properties.find(r => r.EntityId === created.expressId)?.ValueString).toBe('N-1');
    expect(quantities.find(r => r.QuantityName === 'Length')?.Value).toBeCloseTo(9.5);
    expect(quantities.find(r => r.EntityId === created.expressId)?.Value).toBeCloseTo(2.4);

    const JSZip = (await import('jszip')).default;
    const archive = await JSZip.loadAsync(await exporter.exportBOS({ includeGeometry: false }));
    const metadata = JSON.parse(await archive.file('Metadata.json')!.async('string'));
    expect(metadata.statistics.propertyCount).toBe(properties.length);
  });

  it('applies property edits when the source uses bulk tables (#5249)', async () => {
    const store = buildDataStore();
    const view = new LiveMutablePropertyView(store.properties, 'm1');
    view.setProperty(1, 'Pset_WallCommon', 'IsExternal', false, PropertyValueType.Boolean);
    view.deleteEntity(2);
    const rows = decodeParquet(await new ParquetExporter(store, undefined, view).exportTable('properties'));
    expect(rows).toHaveLength(1);
    expect(rows[0].EntityId).toBe(1);
    expect(rows[0].ValueBool).toBe(false);
  });

  it('reads Quantities.parquet through onDemandQuantityMap when the bulk table is empty', async () => {
    const dataStore = buildOnDemandDataStore();
    const exporter = new ParquetExporter(dataStore);
    const rows = decodeParquet(await exporter.exportTable('quantities'));

    expect(rows).toHaveLength(1);
    expect(rows[0].EntityId).toBe(1);
    expect(rows[0].QsetName).toBe('Qto_WallBaseQuantities');
    expect(rows[0].QuantityName).toBe('Length');
    expect(rows[0].Value).toBeCloseTo(4.2);
  });

  it('still exports Entities/Relationships (the bulk path, unaffected by this gap) alongside the on-demand tables', async () => {
    const dataStore = buildOnDemandDataStore();
    const exporter = new ParquetExporter(dataStore);

    const entityRows = decodeParquet(await exporter.exportTable('entities'));
    expect(entityRows.map((r) => r.Name)).toContain('Wall1');

    const relRows = decodeParquet(await exporter.exportTable('relationships'));
    expect(relRows.map((r) => r.TargetId)).toContain(1);
  });

  it('honours overlay deletions on the on-demand property/quantity path', async () => {
    const dataStore = buildOnDemandDataStore();
    const view = new LiveMutablePropertyView(null, 'm1');
    view.deleteEntity(1);

    const exporter = new ParquetExporter(dataStore, undefined, view);
    const propRows = decodeParquet(await exporter.exportTable('properties'));
    const qtyRows = decodeParquet(await exporter.exportTable('quantities'));

    expect(propRows).toHaveLength(0);
    expect(qtyRows).toHaveLength(0);
  });
});

describe('ParquetExporter records the frame its vertices are in (#7734)', () => {
  const readMetadata = async (geo: GeometryResult, includeGeometry = true) => {
    const JSZip = (await import('jszip')).default;
    const archive = await JSZip.loadAsync(
      await new ParquetExporter(buildDataStore(), geo).exportBOS({ includeGeometry }),
    );
    return JSON.parse(await archive.file('Metadata.json')!.async('string'));
  };
  const withFrame = (coordinateInfo: object): GeometryResult => ({
    ...geometry([mesh({ expressId: 1, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) })]),
    coordinateInfo,
  }) as unknown as GeometryResult;
  const frame = (partial: object) => ({
    originShift: { x: 0, y: 0, z: 0 },
    originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
    shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
    hasLargeCoordinates: false,
    ...partial,
  });

  it('carries the way back to IFC world, in the Rust BOS writer\'s keys', async () => {
    const meta = await readMetadata(withFrame(frame({ wasmRtcOffset: { x: 2_600_000.5, y: 1_200_000.25, z: 500 } })));
    expect(meta.meshCoordinateSpace).toBe('model_rtc');
    expect(meta.vertexAxes).toBe('y_up');
    // world = M * [x, y, z, 1], M column-major: Y-up (x, y, z) -> Z-up (x, -z, y), plus the offset.
    expect(meta.worldTransform).toEqual([1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 2_600_000.5, 1_200_000.25, 500, 1]);
  });

  it('says raw_ifc for an unshifted model and omits the frame when no geometry is written', async () => {
    expect((await readMetadata(withFrame(frame({})))).meshCoordinateSpace).toBe('raw_ifc');
    const without = await readMetadata(withFrame(frame({ wasmRtcOffset: { x: 1, y: 2, z: 3 } })), false);
    expect(without.worldTransform).toBeUndefined();
  });
});

async function numericPropertyStore(second: string, ...additional: string[]) {
  const properties = [
    "IFCPROPERTYSINGLEVALUE('Positive',$,IFCINTEGER(3000000000),$)",
    `IFCPROPERTYSINGLEVALUE('Other',$,${second},$)`,
    ...additional,
  ];
  const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCWALL('0Wall00000000000000010',$,'Wall',$,$,$,$,$,$);
${properties.map((property, i) => `#${11 + i}=${property};`).join('\n')}
#22=IFCPROPERTYSET('0Pset00000000000000022',$,'Pset_Counts',$,(${properties.map((_, i) => `#${11 + i}`).join(',')}));
#23=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000023',$,$,$,(#10),#22);
ENDSEC;
END-ISO-10303-21;`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(ifc).buffer, { disableWorkerScan: true });
}

async function numericPropertyExporter(second: string) {
  return new ParquetExporter(await numericPropertyStore(second));
}

async function propertyTables(exporter: ParquetExporter) {
  const JSZip = (await import('jszip')).default;
  const archive = await JSZip.loadAsync(await exporter.exportBOS({ includeGeometry: false }));
  const standalone = await exporter.exportTable('properties');
  const bundled = await archive.file('Properties.parquet')!.async('uint8array');
  return [decodeParquet(standalone), decodeParquet(bundled)];
}

it('preserves signed IfcInteger values beyond Int32 in Properties.parquet and BOS', async () => {
  const exporter = await numericPropertyExporter('IFCINTEGER(-3000000000)');
  for (const rows of await propertyTables(exporter)) {
    expect(Object.fromEntries(rows.map(row => [row.PropName, row.ValueInt])))
      .toEqual({ Positive: 3_000_000_000n, Other: -3_000_000_000n });
  }
});

// #14585 stores wider integers in valueReal or as exact digits in valueString.
// Check both the bulk path and the effective properties after one value changes.
it.each([false, true])('reads populated integer columns in Parquet and BOS (edited=%s)', async edited => {
  // Edited BOS exports also read quantities. Use the parsed wall and its real accessors.
  const store = edited ? await numericPropertyStore('IFCINTEGER(-3000000000)') : buildDataStoreWithById();
  const entityId = edited ? 10 : 1;
  const builder = new PropertyTableBuilder(store.strings);
  const values = {
    Positive: 4_294_967_297, Negative: -4_294_967_297, Small: -1, Zero: 0,
    Exact: '9007199254740993', Min: '-9223372036854775808', Max: '9223372036854775807',
    Overflow: '9223372036854775808',
  };
  for (const [propName, value] of Object.entries(values)) {
    builder.add({ entityId, psetName: 'Counts', psetGlobalId: '', propName, value, propType: PropertyValueType.Integer });
  }
  store.properties = builder.build();
  const view = edited ? new LiveMutablePropertyView(store.properties, 'm1') : undefined;
  view?.setProperty(entityId, 'Counts', 'Positive', 7_777_777_777, PropertyValueType.Integer);
  const exporter = new ParquetExporter(store, undefined, view);
  for (const rows of await propertyTables(exporter)) {
    expect(Object.fromEntries(rows.map(row => [row.PropName, row.ValueInt]))).toEqual({
      Positive: edited ? 7_777_777_777n : 4_294_967_297n, Negative: -4_294_967_297n, Small: -1n, Zero: 0n,
      Exact: 9007199254740993n, Min: -9223372036854775808n, Max: 9223372036854775807n, Overflow: null,
    });
    expect(rows.find(row => row.PropName === 'Overflow')?.ValueString).toBe(values.Overflow);
    expect(rows.find(row => row.PropName === 'Negative')?.ValueReal).toBeNull();
  }
});

it('declares ValueInt as Int64 even for an empty bulk properties table', async () => {
  const store = buildDataStore();
  store.properties = new PropertyTableBuilder(store.strings).build();
  const bytes = await new ParquetExporter(store).exportTable('properties');
  const table = tableFromIPC(readParquet(bytes).intoIPCStream());
  expect(table.numRows).toBe(0);
  expect(String(table.getChild('ValueInt')?.type)).toBe('Int64');
});

function storeNumericProperties(store: IfcDataStore) {
  const builder = new PropertyTableBuilder(store.strings);
  for (const set of store.getProperties(10)) {
    for (const prop of set.properties) {
      builder.add({
        entityId: 10, psetName: set.name, psetGlobalId: set.globalId,
        propName: prop.name, propType: prop.type, value: prop.value,
        dataType: prop.dataType, structure: prop.structure,
      });
    }
  }
  store.properties = builder.build();
}

// #15485: IFC4 fractional counts use the Real column. The inactive Int64 slot stays zero.
it.each(['on-demand', 'stored'])('keeps fractional IfcCountMeasure values alongside large integers in Parquet and BOS (%s)', async mode => {
  const store = await numericPropertyStore('IFCCOUNTMEASURE(1.5)');
  if (mode === 'stored') storeNumericProperties(store);
  expect(store.properties.entityId).toHaveLength(mode === 'stored' ? 2 : 0);

  for (const rows of await propertyTables(new ParquetExporter(store))) {
    expect(rows).toHaveLength(2);
    expect(rows.find(row => row.PropName === 'Positive')).toMatchObject({
      PropType: 'Integer', ValueInt: 3_000_000_000n, ValueReal: null,
    });
    expect(rows.find(row => row.PropName === 'Other')).toMatchObject({
      PropType: 'Real', ValueInt: 0n, ValueReal: 1.5,
    });
  }
});

// #15485: editing only the sibling switches even a stored table to the on-demand writer.
it.each([
  { mode: 'on-demand', edited: false }, { mode: 'on-demand', edited: true },
  { mode: 'stored', edited: false }, { mode: 'stored', edited: true },
])('distinguishes exact IfcNumericMeasure scalars from bounds in Parquet and BOS ($mode, edited=$edited)', async ({ mode, edited }) => {
  const first = '1735689600000000000';
  const second = '1735689600000000001';
  const store = await numericPropertyStore(
    'IFCNUMERICMEASURE(9007199254740993)',
    `IFCPROPERTYSINGLEVALUE('First',$,IFCNUMERICMEASURE(${first}),$)`,
    `IFCPROPERTYSINGLEVALUE('Second',$,IFCNUMERICMEASURE(${second}),$)`,
    // Limit and Other have identical digits. Only Other is a measurement.
    "IFCPROPERTYBOUNDEDVALUE('Limit',$,IFCNUMERICMEASURE(9007199254740993),$,$,$)",
    "IFCPROPERTYBOUNDEDVALUE('Range',$,IFCNUMERICMEASURE(9),IFCNUMERICMEASURE(2),$,IFCNUMERICMEASURE(5))",
  );
  if (mode === 'stored') storeNumericProperties(store);
  expect(store.properties.entityId).toHaveLength(mode === 'stored' ? 6 : 0);
  const view = edited ? new LiveMutablePropertyView(store.properties, 'm1') : undefined;
  view?.setProperty(10, 'Pset_Counts', 'Positive', 4, PropertyValueType.Integer);

  const tables = await propertyTables(new ParquetExporter(store, undefined, view));
  for (const [index, rows] of tables.entries()) {
    const format = index === 0 ? 'standalone' : 'BOS';
    expect(rows).toHaveLength(6);
    expect(rows.find(row => row.PropName === 'Positive')).toMatchObject({
      PropType: 'Integer', ValueInt: edited ? 4n : 3_000_000_000n, ValueReal: null,
    });
    expect.soft(rows.find(row => row.PropName === 'Other'), format).toMatchObject({
      PropType: 'Real', ValueString: '9007199254740993', ValueReal: 2 ** 53, ValueInt: 0n,
    });
    expect.soft(rows.find(row => row.PropName === 'Limit'), format).toMatchObject({
      PropType: 'Real', ValueString: '9007199254740993', ValueReal: null, ValueInt: 0n,
    });
    expect.soft(rows.find(row => row.PropName === 'Range'), format).toMatchObject({
      PropType: 'Real', ValueString: '5 [2 – 9]', ValueReal: null, ValueInt: 0n,
    });
    // Adjacent integers share a Float64 value but remain distinguishable as text.
    for (const [name, digits] of [['First', first], ['Second', second]]) {
      expect.soft(rows.find(row => row.PropName === name), `${format} ${name}`).toMatchObject({
        PropType: 'Real', ValueString: digits, ValueReal: Number(first), ValueInt: 0n,
      });
    }
  }
});

// #15485: this exact integer is too large even for a rounded finite double.
it.each(['on-demand', 'stored'])('preserves overflowing Real edits as text in Parquet and BOS (%s)', async mode => {
  const store = await numericPropertyStore('IFCNUMERICMEASURE(42)');
  if (mode === 'stored') storeNumericProperties(store);
  const view = new LiveMutablePropertyView(store.properties, 'm1');
  const digits = '9'.repeat(309);
  view.setProperty(10, 'Pset_Counts', 'Other', digits, PropertyValueType.Real);
  for (const rows of await propertyTables(new ParquetExporter(store, undefined, view))) {
    expect.soft(rows.find(row => row.PropName === 'Other')).toMatchObject({
      PropType: 'Real', ValueString: digits, ValueReal: null, ValueInt: 0n,
    });
  }
});
