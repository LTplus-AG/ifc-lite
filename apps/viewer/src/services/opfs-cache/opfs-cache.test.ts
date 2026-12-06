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
  CompactEntityIndex,
  contiguousSource,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { encodeSceneSnapshot, type SceneSnapshot } from '@ifc-lite/renderer';
import { createEmptyFlatSymbolic, type FlatSymbolic } from '../../lib/overlay-parse/symbolic-flat.js';
import {
  computeHeadHash,
  GPU_MAGIC,
  META_MAGIC,
  OPFS_SNAPSHOT_FORMAT_VERSION,
  PayloadPacker,
  packFramedSection,
  selectOpfsEvictionVictims,
  SRC_MAGIC,
  unpackFramedSection,
  verifyFramedBuffer,
  type OpfsManifestEntry,
} from './opfs-format.js';
import { decodeOpfsSource, encodeOpfsSource } from './opfs-source-codec.js';
import { decodeOpfsGpuSnapshot, encodeOpfsGpuSnapshot } from './opfs-gpu-codec.js';
import { decodeOpfsMeta, encodeOpfsMeta } from './opfs-meta-codec.js';
import { createCsrByTypeMap } from './opfs-entity-index-codec.js';
import { createLazyUtf8StringTable } from './opfs-meta-helpers.js';

function makeManifestEntry(key: string, totalBytes: number, lastAccessedAt: number): OpfsManifestEntry {
  return {
    key,
    optionsKey: 'v1|m0|s1|tmedium|c0',
    dirName: `e_${key}`,
    fileName: `${key}.ifc`,
    fileSize: totalBytes,
    lastModified: 1700000000000,
    headHash: '0123456789abcdef',
    sampledFingerprint: 'deadbeef',
    sceneSnapshotKey: '5|28|q|lod500|32~all-meshes',
    totalBytes,
    createdAt: lastAccessedAt,
    lastAccessedAt,
  };
}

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
  const source = contiguousSource(sourceBytes, 'test-content-key');
  const byId = new CompactEntityIndex(
    new Uint32Array([1, 10, 100]),
    new Uint32Array([0, 16, 40]),
    new Uint32Array([16, 24, 14]),
    new Uint16Array([0, 1, 2]),
    ['IFCPROJECT', 'IFCBUILDINGSTOREY', 'IFCWALL'],
  );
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
    getStoreyByElement: (id: number) => (id === 100 ? 10 : null),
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
    georeferencing: {
      hasGeoreference: true,
      mapConversion: { id: 9, sourceCRS: 8, targetCRS: 7, eastings: 2683000, northings: 1248000, orthogonalHeight: 408 },
      projectedCRS: { id: 7, name: 'EPSG:2056', mapUnitScale: 1 },
    },
  });
}

describe('OPFS binary framing, integrity & version checks', () => {
  it('validates CRC-32 + payload checksum and rejects corruption or version mismatch', () => {
    const packer = new PayloadPacker();
    const ref = packer.place(new Uint32Array([11, 22, 33, 44]));
    const buf = packFramedSection(META_MAGIC, { ref }, packer);

    assert.equal(verifyFramedBuffer(buf), true);
    assert.equal(verifyFramedBuffer(buf, OPFS_SNAPSHOT_FORMAT_VERSION + 1), false);

    const decoded = unpackFramedSection<{ ref: [number, number] }>(buf, META_MAGIC, true);
    assert.ok(decoded);
    assert.deepEqual([...new Uint32Array(decoded.buffer, decoded.payloadStart + decoded.table.ref[0], 4)], [11, 22, 33, 44]);

    // Wrong magic
    assert.equal(unpackFramedSection(buf, GPU_MAGIC, true), null);

    // Flipped version byte -> invalidates old cache on format bump
    const bumped = buf.slice(0);
    new DataView(bumped).setUint32(4, OPFS_SNAPSHOT_FORMAT_VERSION + 1, true);
    assert.equal(verifyFramedBuffer(bumped), false);
    assert.equal(unpackFramedSection(bumped, META_MAGIC, true), null);

    // Flipped payload byte -> detected by payload checksum
    const badPayload = buf.slice(0);
    new Uint8Array(badPayload)[badPayload.byteLength - 2] ^= 0x55;
    assert.equal(verifyFramedBuffer(badPayload), false);
    assert.equal(unpackFramedSection(badPayload, META_MAGIC, true), null);

    // Flipped JSON table byte -> detected by table CRC-32
    const badTable = buf.slice(0);
    new Uint8Array(badTable)[26] ^= 0xff;
    assert.equal(verifyFramedBuffer(badTable), false);
    assert.equal(unpackFramedSection(badTable, META_MAGIC, true), null);

    // Truncated buffer
    assert.equal(verifyFramedBuffer(buf.slice(0, buf.byteLength - 4)), false);
  });

  it('computes deterministic head hashes sensitive to any header byte change', () => {
    const a = new TextEncoder().encode('ISO-10303-21;\nHEADER;\nFILE_NAME("a.ifc");').buffer;
    const b = new TextEncoder().encode('ISO-10303-21;\nHEADER;\nFILE_NAME("b.ifc");').buffer;
    assert.equal(computeHeadHash(a), computeHeadHash(a.slice(0)));
    assert.notEqual(computeHeadHash(a), computeHeadHash(b));
  });
});

describe('OPFS source.bin, gpu.bin, and meta.bin codecs', () => {
  it('round-trips contiguous source.bin and rejects corrupted bytes', () => {
    const raw = new TextEncoder().encode('ISO-10303-21;DATA;#1=IFCWALL();ENDSEC;');
    const buf = encodeOpfsSource({ kind: 'contiguous', bytes: raw, contentKey: 'k-1' });
    assert.equal(verifyFramedBuffer(buf), true);
    const decoded = decodeOpfsSource(buf, true);
    assert.ok(decoded);
    assert.equal(decoded.length, raw.byteLength);
    assert.equal(decoded.contentKey, 'k-1');
    assert.deepEqual(decoded.slice(0, raw.byteLength), raw);

    const corrupt = buf.slice(0);
    new Uint8Array(corrupt)[corrupt.byteLength - 1] ^= 0x01;
    assert.equal(decodeOpfsSource(corrupt, true), null);
    assert.equal(unpackFramedSection(corrupt, SRC_MAGIC, true), null);
  });

  it('round-trips gpu.bin with compact pages, LOD1, and instanced shards zero-copy', async () => {
    const snap: SceneSnapshot = {
      policy: '5|28|q|lod500|32',
      pieceCount: 1,
      paged: new Uint32Array([100, 3, 3]),
      nextSplitId: 2,
      sharedFrameOrigins: [[0, [10, 20, 30]]],
      activeBuckets: [],
      batches: [{
        key: 'b0',
        color: [0.8, 0.2, 0.1, 1],
        origin: [0, 0, 0],
        vertexBytes: 84,
        expressIds: new Uint32Array([100]),
        ordinals: new Uint32Array([0]),
        pieceIndexCounts: new Uint32Array([3]),
        vertexData: new Uint8Array(84).fill(9),
        indices: new Uint32Array([0, 1, 2]),
      }],
      compactPages: [{
        key: 'p0',
        colorKey: 'p0#0',
        color: [0.5, 0.5, 0.5, 1],
        origin: [0, 0, 0],
        bounds: { min: [0, 0, 0], max: [2, 2, 2] },
        quantized: { min: [0, 0, 0], step: 2 ** -10 },
        expressIds: new Uint32Array([100]),
        vertexData: new Uint8Array(36).fill(4),
        indices: new Uint16Array([0, 1, 2, 0]),
        lodParts: [{ bounds: { min: [0, 0, 0], max: [2, 2, 2] }, lod0Start: 0, lod0Count: 3, lod1: true, lod1Start: 0, lod1Count: 3 }],
        lod1Indices: new Uint16Array([0, 1, 2, 0]),
        lod1VertexData: new Uint8Array(36).fill(2),
      }],
      hostData: { fitBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } } },
    };
    const snapBytes = new Uint8Array(await encodeSceneSnapshot(snap).arrayBuffer());
    const shard = new Uint8Array([0x49, 0x46, 0x4e, 0x53, 1, 2, 3, 4]).buffer;
    const gpuBuf = encodeOpfsGpuSnapshot('5|28|q|lod500|32~all-meshes', snapBytes, [shard]);

    const decoded = decodeOpfsGpuSnapshot(gpuBuf, true);
    assert.ok(decoded);
    assert.equal(decoded.sceneSnapshotKey, '5|28|q|lod500|32~all-meshes');
    assert.equal(decoded.snapshot.batches.length, 1);
    assert.equal(decoded.snapshot.compactPages?.length, 1);
    assert.equal(decoded.snapshot.compactPages![0].vertexData.buffer, gpuBuf);
    assert.deepEqual(decoded.snapshot.compactPages![0].lod1Indices, new Uint16Array([0, 1, 2, 0]));
    assert.equal(decoded.instancedShards.length, 1);
    assert.deepEqual(new Uint8Array(decoded.instancedShards[0]), new Uint8Array(shard));

    const corrupt = gpuBuf.slice(0);
    new Uint8Array(corrupt)[corrupt.byteLength - 3] ^= 0xff;
    assert.equal(decodeOpfsGpuSnapshot(corrupt, true), null);
  });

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
      { totalVertices: 120, totalTriangles: 40, meshCount: 1, maxExpressId: 100 },
      { meshedExpressIds: new Uint32Array([100]), symbolicFlat: symbolic },
    );

    const decoded = decodeOpfsMeta(metaBuf, store.source, undefined, true);
    assert.ok(decoded);
    assert.equal(decoded.dataStore.entityCount, 3);
    assert.equal(decoded.dataStore.entities.getName(10), 'EG Straße 日本語');
    assert.equal(decoded.dataStore.entities.getName(100), 'Wall-01');
    assert.equal(decoded.dataStore.lengthUnitScale, 0.001);
    assert.equal(decoded.dataStore.georeferencing?.projectedCRS?.name, 'EPSG:2056');
    assert.deepEqual(decoded.dataStore.entityIndex.byType.get('IFCWALL'), [100]);
    assert.equal(decoded.dataStore.entityIndex.byId.size, 3);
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

    const table = createLazyUtf8StringTable(bytes, offsets);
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
    assert.deepEqual(map.get('IFCWALL'), [10, 20]);
    assert.deepEqual(map.get('IFCSLAB'), [30]);
    assert.deepEqual([...map.keys()], ['IFCWALL', 'IFCSLAB']);
  });
});

describe('OPFS non-destructive LRU eviction', () => {
  it('evicts oldest entries first, skips keepKey, and deletes nothing if quota still cannot fit', () => {
    const entries = [
      makeManifestEntry('newest', 100, 3000),
      makeManifestEntry('oldest', 100, 1000),
      makeManifestEntry('middle', 100, 2000),
      makeManifestEntry('current', 500, 500),
    ];
    const victims = selectOpfsEvictionVictims(entries, 150, 'current');
    assert.ok(victims);
    assert.deepEqual(victims.map((v) => v.key), ['oldest', 'middle']);

    // Impossible request (needs more than all non-keep entries combined): non-destructive null
    assert.equal(selectOpfsEvictionVictims(entries, 400, 'current'), null);
    assert.deepEqual(selectOpfsEvictionVictims(entries, 0, 'current'), []);
  });
});
