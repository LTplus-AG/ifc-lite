/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import {
  StringTable,
  EntityTableBuilder,
  PropertyTableBuilder,
  QuantityTableBuilder,
  RelationshipGraphBuilder,
} from '@ifc-lite/data';
import { highestExistingExpressId, MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { fixtureDataStore } from '@/test/store-fixture';
import { buildCompactEntityIndex, isSourceBytes } from '@ifc-lite/parser';

import { buildIfcxDataStore, convertIfcxMeshes, getMaxExpressId, ifcxViewerPayload } from './viewerModelIngest.js';

/**
 * Build a minimal IFCX parse-result shape: a populated entity table (so the
 * entity-table-backed getEntity/getEntitiesByType have data) plus empty-but-valid
 * property/quantity tables (so getProperties/getQuantities resolve to the tables
 * rather than throwing — the original "this.store.getQuantities is not a function").
 */
function makeIfcxResult() {
  const strings = new StringTable();
  const entityBuilder = new EntityTableBuilder(2, strings);
  entityBuilder.add(1, 'IfcWall', '', 'Wall A', '', '');
  entityBuilder.add(2, 'IfcSlab', '', 'Slab B', '', '');
  return {
    fileSize: 0,
    parseTime: 0,
    strings,
    entities: entityBuilder.build(),
    properties: new PropertyTableBuilder(strings).build(),
    quantities: new QuantityTableBuilder(strings).build(),
    relationships: new RelationshipGraphBuilder().build(),
  };
}

describe('buildIfcxDataStore (IFCX selection accessor path)', () => {
  it('wires getQuantities/getProperties so selecting an entity does not throw', () => {
    const store = buildIfcxDataStore(makeIfcxResult(), new ArrayBuffer(0));

    // Regression: these were undefined on the IFCX store → TypeError on selection.
    assert.equal(typeof store.getQuantities, 'function');
    assert.equal(typeof store.getProperties, 'function');

    assert.ok(Array.isArray(store.getQuantities(1)), 'getQuantities returns an array');
    assert.ok(Array.isArray(store.getProperties(1)), 'getProperties returns an array');
  });

  it('serves getEntity from the populated IFCX entity table', () => {
    const store = buildIfcxDataStore(makeIfcxResult(), new ArrayBuffer(0));

    const wall = store.getEntity(1);
    assert.ok(wall, 'known id resolves to an entity');
    assert.equal(wall!.expressId, 1);
    assert.equal(wall!.type, 'IfcWall');
    assert.deepEqual(wall!.attributes, [], 'IFCX has no STEP attribute list');

    assert.equal(store.getEntity(2)?.type, 'IfcSlab');
    assert.equal(store.getEntity(999), null, 'unknown id → null (not a fabricated entity)');
  });

  it('serves getEntitiesByType from the entity table, case-insensitively', () => {
    const store = buildIfcxDataStore(makeIfcxResult(), new ArrayBuffer(0));

    const walls = store.getEntitiesByType('IfcWall');
    assert.equal(walls.length, 1);
    assert.equal(walls[0].expressId, 1);

    assert.equal(store.getEntitiesByType('ifcwall').length, 1, 'type match is case-insensitive');
    assert.deepEqual(store.getEntitiesByType('IfcDoor'), [], 'absent type → empty list');
  });
});

/**
 * The IFCX store is built through an `as unknown as IfcStoreData` cast, because
 * the IFCX tables do not have the STEP shape. That cast silences every field
 * inside the literal, so when `source` became an `IfcSourceBytes` accessor
 * (#2183) this producer went on handing over a bare `Uint8Array` and the
 * whole-monorepo typecheck stayed green.
 *
 * The damage was not theoretical: consumers converted in the same change call
 * `source.materialize()` (collab seeding, federation overlays, CSV/IDS/USD
 * export) and would have thrown `TypeError: materialize is not a function` for
 * every IFCX model, while `source.contentKey` returned `undefined` and silently
 * disabled grid and alignment overlays -- a failure with no error at all.
 *
 * So assert the contract at runtime here, where no cast can hide it.
 */
describe('buildIfcxDataStore source contract (#2183)', () => {
  const buffer = new TextEncoder().encode('{"header":{},"data":[]}').buffer as ArrayBuffer;

  it('produces an IfcSourceBytes accessor, not a raw Uint8Array', () => {
    const store = buildIfcxDataStore(makeIfcxResult(), buffer);
    assert.equal(isSourceBytes(store.source), true);
    assert.equal(store.source instanceof Uint8Array, false);
  });

  it('serves the accessor methods the converted consumers actually call', () => {
    const store = buildIfcxDataStore(makeIfcxResult(), buffer);
    // Each of these threw TypeError on a raw Uint8Array.
    assert.ok(store.source.materialize() instanceof Uint8Array);
    assert.equal(store.source.withMaterialized((b) => b.byteLength), buffer.byteLength);
    assert.equal(store.source.decodeUtf8(0, 1), '{');
    assert.equal(store.source.toTransferable().kind, 'contiguous');
  });

  it('exposes a non-null contentKey, so overlays are not silently skipped', () => {
    // sourceKey() is `store?.source.contentKey ?? null`; on a raw Uint8Array
    // that is `undefined ?? null` -> null, and every per-source overlay hook
    // bails on a null key without reporting anything.
    const store = buildIfcxDataStore(makeIfcxResult(), buffer);
    assert.equal(typeof store.source.contentKey, 'string');
    assert.ok((store.source.contentKey ?? '').length > 0);
  });

  it('carries the actual bytes, not an empty placeholder', () => {
    const store = buildIfcxDataStore(makeIfcxResult(), buffer);
    assert.equal(store.source.byteLength, buffer.byteLength);
    assert.equal(store.source.length, buffer.byteLength);
    // Lengths alone would pass on a zero-filled placeholder of the right size.
    assert.deepEqual(store.source.materialize(), new Uint8Array(buffer));
  });
});


it('retains IFCX texture bytes and UV associations at the canonical viewer ingest boundary (#4325)', () => {
  const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
  const rgba = new Uint8Array([255, 20, 40, 128]);
  const result = convertIfcxMeshes([{
    expressId: 8, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]), normals: new Float32Array(9), uvs,
    texture: { rgba, width: 1, height: 1, repeatS: true, repeatT: false },
  }]);
  assert.equal(result[0].expressId, 8);
  assert.equal(result[0].uvs, uvs);
  assert.equal(result[0].texture?.rgba, rgba);
  assert.equal(result[0].texture?.repeatS, true);
});

it('#14289 keeps a rejected lever in the inspection channel and the intact basin in model geometry', async () => {
  const { parseIfcx } = await import('@ifc-lite/ifcx');
  const source = JSON.parse(readFileSync(new URL('../../../public/samples/param-slice.ifcx', import.meta.url), 'utf8')) as import('@ifc-lite/ifcx').IfcxFile;
  const lever = source.data.find(node => node.path === 'dc58ae99-8394-5794-8306-a2579fbe2abb')!;
  const body = Object.values(lever.children ?? {}).map(path => source.data.find(node => node.path === path))
    .find(node => node?.attributes?.['ifcxparam::baked']);
  assert.ok(body?.attributes);
  body.attributes['usd::usdgeom::mesh'] = { points: [[0, 0, 0], [5, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] };
  const bytes = new TextEncoder().encode(JSON.stringify(source)).buffer;
  const parsed = await parseIfcx(bytes);
  const { geometryResult } = ifcxViewerPayload(parsed, bytes);
  const leverId = parsed.pathToId.get(lever.path);
  const basinId = parsed.pathToId.get('15bbc808-7d36-5635-991b-5c0be4ebb278');
  assert.ok(leverId && basinId);
  assert.ok(geometryResult.displayOnlyMeshes?.some(mesh => mesh.expressId === leverId));
  assert.ok(geometryResult.meshes.some(mesh => mesh.expressId === basinId));
  assert.ok(geometryResult.meshes.every(mesh => mesh.expressId !== leverId));
});

it('#14289 fits separated trusted and inspection meshes but counts only trusted geometry', async () => {
  const { parseIfcx } = await import('@ifc-lite/ifcx');
  const bytes = new TextEncoder().encode(readFileSync(new URL('../../../public/samples/param-slice.ifcx', import.meta.url), 'utf8')).buffer;
  const parsed = await parseIfcx(bytes);
  const triangle = (expressId: number, x: number) => ({
    expressId, positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
    indices: new Uint32Array([0, 1, 2]), normals: new Float32Array(9), color: parsed.meshes[0].color,
  });
  const { geometryResult } = ifcxViewerPayload({
    ...parsed, meshes: [triangle(1, -20)], displayOnlyMeshes: [triangle(2, 100)],
  }, bytes);
  const { originalBounds, shiftedBounds } = geometryResult.coordinateInfo;
  for (const bounds of [originalBounds, shiftedBounds]) {
    assert.equal(bounds.min.x, -20);
    assert.equal(bounds.max.x, 101);
  }
  assert.equal(geometryResult.totalVertices, 3);
  assert.equal(geometryResult.totalTriangles, 1);
  assert.deepEqual(geometryResult.meshes.map(mesh => mesh.expressId), [1]);
  assert.deepEqual(geometryResult.displayOnlyMeshes?.map(mesh => mesh.expressId), [2]);
});

it('carries projected IFCX placement into the canonical store georeference consumer', async () => {
  const { parseIfcx, extractGeoreferencingOnDemand } = await import('@ifc-lite/parser');
  const bytes = new TextEncoder().encode(JSON.stringify({ header: { ifcxVersion: 'ifcx_alpha' }, imports: [], schemas: {}, data: [{
    path: 'site', attributes: { 'ifclite::georeference::v1': {
      IfcProjectedCRS: { Name: 'EPSG:32632', MapUnit: 'METRE' },
      IfcMapConversion: { Eastings: 500000, Northings: 6000000, OrthogonalHeight: 0, XAxisAbscissa: 1, XAxisOrdinate: 0, Scale: 1 },
    } },
  }] })).buffer;
  const parsed = await parseIfcx(bytes);
  const store = buildIfcxDataStore(parsed, bytes);
  const placement = extractGeoreferencingOnDemand(store);
  assert.equal(placement?.projectedCRS?.name, 'EPSG:32632');
  assert.equal(placement?.mapConversion?.eastings, 500000);
  assert.equal(placement?.mapConversion?.orthogonalHeight, 0);
});

it('shared compact watermark skips key walks and includes deferred IDs (#10139)', () => {
  const store = fixtureDataStore([{ expressId: 300, type: 'IfcWall' }]);
  const index = buildCompactEntityIndex([{ expressId: 300, type: 'IFCWALL', byteOffset: 0, byteLength: 0, lineNumber: 0 }]);
  index.keys = () => { throw new Error('compact keys must not be scanned'); };
  store.entityIndex.byId = index;
  store.deferredEntityIndex = new Map([[700, { expressId: 700, type: 'IFCPROPERTYSINGLEVALUE', byteOffset: 0, byteLength: 0, lineNumber: 0 }]]);
  assert.equal(highestExistingExpressId(store), 700, 'deferred atoms can exceed the primary compact maximum');
  assert.equal(getMaxExpressId(store, []), 700);
  assert.equal(highestExistingExpressId(store), 700);
  const view = new MutablePropertyView(null, 'compact');
  assert.equal(new StoreEditor(store, view).addEntity('IfcMaterial', ['Authored']).expressId, 701);
});

it('shared map-store watermark includes table-only IDs above deferred IDs (#10139)', () => {
  const store = fixtureDataStore([{ expressId: 900, type: 'IfcWall' }]);
  store.entityIndex.byId = new Map();
  store.deferredEntityIndex = new Map([[700, { expressId: 700, type: 'IFCPROPERTYSINGLEVALUE', byteOffset: 0, byteLength: 0, lineNumber: 0 }]]);
  assert.equal(highestExistingExpressId(store), 900);
  assert.equal(getMaxExpressId(store, []), 900);
  const view = new MutablePropertyView(null, 'map');
  assert.equal(new StoreEditor(store, view).addEntity('IfcMaterial', ['Authored']).expressId, 901);
});
