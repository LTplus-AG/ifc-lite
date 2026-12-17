/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { describeMesh, fullMesh } from './geometry-backing.test-fixtures';
import {
  decodeMeshRecord,
  encodeMeshRecord,
  SourcePool,
  TextureBitmapTable,
  UnsupportedBackingFieldError,
  type DecodeContext,
} from './mesh-record';
import { mergeReleased } from './store-mesh-readback';

function baseMesh(expressId: number): MeshData {
  return {
    expressId,
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: Uint32Array.from([0, 1, 2]),
    color: [0.25, 0.5, 0.75, 1],
  };
}

function decodeContext(sources: ReadonlyMap<number, Uint32Array> = new Map()): DecodeContext {
  return {
    source: (id) => {
      const found = sources.get(id);
      if (!found) throw new Error(`missing source ${id}`);
      return found;
    },
    bitmap: () => undefined,
  };
}

describe('mesh-record typed scalar codec', () => {
  it('round-trips every scalar field without losing optional metadata', () => {
    const pool = new SourcePool();
    const bitmaps = new TextureBitmapTable();
    const source = Uint32Array.from([0, 1, 2]);
    const original = { ...fullMesh(42, source), appearanceStyleId: 314, materialId: 271 };
    const expected = structuredClone(describeMesh(original));
    const encoded = encodeMeshRecord(original, pool, bitmaps);
    const sources = new Map(encoded.sources.map((entry) => [entry.id, entry.indices]));

    const decoded = decodeMeshRecord(encoded.record, decodeContext(sources));
    assert.deepEqual(describeMesh(decoded), expected);
    assert.equal(decoded.appearanceStyleId, 314);
    assert.equal(decoded.materialId, 271);
  });

  it('preserves scalar and nested object property insertion order across structuredClone round-trip', () => {
    const serialize = (value: unknown) => JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? `bigint:${v}` : v));
    const pool = new SourcePool();
    const bitmaps = new TextureBitmapTable();
    const source = Uint32Array.from([0, 1, 2]);
    const seed = fullMesh(10, source);
    // List top-level scalar keys in reverse of MESH_FIELDS order (plus reversed nested keys)
    // so canonical-order iteration in copyScalarFields or decodeScalarFields fails this test.
    const original: MeshData = {
      localToWorld: seed.localToWorld,
      localBounds: { max: [1, 1, 1], min: [0, 0, 0] },
      occurrenceKey: seed.occurrenceKey,
      origin: seed.origin,
      geometryClass: seed.geometryClass,
      geometryVolume: seed.geometryVolume,
      geometryAabb: { max: [4, 5, 6], min: [1, 2, 3] },
      geometryHash: seed.geometryHash,
      textureRef: { repeatT: false, repeatS: true, url: 'brick.png', textureId: 77 },
      material: { roughness: 0.75, metallic: 0.25 },
      materialId: 271,
      appearanceStyleId: 314,
      geometryItemId: seed.geometryItemId,
      shadingColor: seed.shadingColor,
      color: seed.color,
      modelIndex: seed.modelIndex,
      ifcType: seed.ifcType,
      expressId: seed.expressId,
      positions: seed.positions,
      normals: seed.normals,
      indices: seed.indices,
      appearanceSource: seed.appearanceSource,
      entityIds: seed.entityIds,
      uvs: seed.uvs,
      texture: seed.texture,
    };
    const encoded = encodeMeshRecord(original, pool, bitmaps);
    const cloned = structuredClone(encoded.record);
    const sources = new Map(encoded.sources.map((entry) => [entry.id, entry.indices]));
    const decoded = decodeMeshRecord(cloned, decodeContext(sources));

    assert.equal(Object.keys(describeMesh(decoded))[0], 'localToWorld');
    assert.deepEqual(Object.keys(describeMesh(decoded)), Object.keys(describeMesh(original)));
    assert.deepEqual(Object.keys(decoded.material ?? {}), ['roughness', 'metallic']);
    assert.deepEqual(Object.keys(decoded.textureRef ?? {}), ['repeatT', 'repeatS', 'url', 'textureId']);
    assert.deepEqual(Object.keys(decoded.geometryAabb ?? {}), ['max', 'min']);
    assert.deepEqual(Object.keys(decoded.localBounds ?? {}), ['max', 'min']);
    assert.equal(serialize(describeMesh(decoded)), serialize(describeMesh(original)));

    const explicitUndefined: MeshData = {
      ...baseMesh(12),
      material: { roughness: undefined, metallic: 0.25 },
    };
    const undefEncoded = encodeMeshRecord(explicitUndefined, new SourcePool(), new TextureBitmapTable());
    const undefDecoded = decodeMeshRecord(structuredClone(undefEncoded.record), decodeContext());
    assert.deepEqual(Object.keys(undefDecoded.material ?? {}), ['roughness', 'metallic']);
    assert.equal(undefDecoded.material?.roughness, undefined);
    assert.equal(undefDecoded.material?.metallic, 0.25);
  });

  it('rejects records missing expressId or valid RGBA color on decode', () => {
    const encoded = encodeMeshRecord(baseMesh(7), new SourcePool(), new TextureBitmapTable());

    const missingId = structuredClone(encoded.record);
    Reflect.deleteProperty(missingId.fields, 'expressId');
    assert.throws(() => decodeMeshRecord(missingId, decodeContext()), TypeError);

    const shortColor = structuredClone(encoded.record);
    Reflect.set(shortColor.fields, 'color', [1, 0, 0]);
    assert.throws(() => decodeMeshRecord(shortColor, decodeContext()), TypeError);

    const badChannel = structuredClone(encoded.record);
    Reflect.set(badChannel.fields, 'color', [1, '0', 0, 1]);
    assert.throws(() => decodeMeshRecord(badChannel, decodeContext()), TypeError);

    const sparseColor = structuredClone(encoded.record);
    Reflect.set(sparseColor.fields, 'color', Array(4));
    assert.throws(() => decodeMeshRecord(sparseColor, decodeContext()), TypeError);
  });

  it('rejects records with malformed optional scalar values or sparse numeric arrays on decode', () => {
    const encoded = encodeMeshRecord(baseMesh(8), new SourcePool(), new TextureBitmapTable());
    const sparseMatrix = Array(16);
    sparseMatrix[0] = 1;
    const malformedCases: ReadonlyArray<readonly [string, unknown]> = [
      ['origin', 'bad'],
      ['origin', Array(3)],
      ['shadingColor', Array(4)],
      ['ifcType', 42],
      ['modelIndex', '0'],
      ['geometryHash', '1234'],
      ['material', { metallic: 'high' }],
      ['material', { extra: 1 }],
      ['material', new Date()],
      ['material', new Map()],
      ['material', new Set()],
      ['material', new ArrayBuffer(8)],
      ['textureRef', { textureId: 1, url: 'a.png', repeatS: true }],
      ['geometryAabb', { min: Array(3), max: [1, 2, 3] }],
      ['localBounds', { min: [0, 0, 0], max: [1, 2, 3], extra: true }],
      ['localToWorld', []],
      ['localToWorld', [1]],
      ['localToWorld', Array.from({ length: 17 }, (_, i) => i)],
      ['localToWorld', sparseMatrix],
    ];
    for (const [field, value] of malformedCases) {
      const broken = structuredClone(encoded.record);
      Reflect.set(broken.fields, field, value);
      assert.throws(() => decodeMeshRecord(broken, decodeContext()), TypeError, `expected ${field} rejection`);
    }
  });

  it('rejects records carrying unknown or non-scalar keys in fields on decode', () => {
    const encoded = encodeMeshRecord(baseMesh(9), new SourcePool(), new TextureBitmapTable());

    const unknownField = structuredClone(encoded.record);
    Reflect.set(unknownField.fields, 'futureField', 123);
    assert.throws(() => decodeMeshRecord(unknownField, decodeContext()), UnsupportedBackingFieldError);

    const nonScalarField = structuredClone(encoded.record);
    Reflect.set(nonScalarField.fields, 'positions', Float32Array.from([0, 0, 0]));
    assert.throws(() => decodeMeshRecord(nonScalarField, decodeContext()), UnsupportedBackingFieldError);
  });
});

describe('mergeReleased', () => {
  it('replaces backed arrays and optional appearance/texture while preserving copy scalars', () => {
    const oldIndices = Uint32Array.from([0, 1, 2]);
    const copy: MeshData = {
      ...baseMesh(11),
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      indices: new Uint32Array(0),
      modelIndex: 3,
      origin: [10, 20, 30],
      appearanceSource: { kind: 'canonical-item', indices: oldIndices, sourceIndices: oldIndices },
      texture: { rgba: Uint8Array.from([1, 2, 3, 4]), width: 1, height: 1, repeatS: false, repeatT: false },
    };
    const record: MeshData = {
      ...baseMesh(11),
      modelIndex: 0,
      origin: [0, 0, 0],
    };

    const stripped = mergeReleased(copy, record);
    assert.equal(stripped.positions, record.positions);
    assert.equal(stripped.normals, record.normals);
    assert.equal(stripped.indices, record.indices);
    assert.equal(stripped.modelIndex, 3);
    assert.deepEqual(stripped.origin, [10, 20, 30]);
    assert.equal(Object.hasOwn(stripped, 'appearanceSource'), false);
    assert.equal(Object.hasOwn(stripped, 'texture'), false);

    const freshIndices = Uint32Array.from([2, 1, 0]);
    const freshAppearance = { kind: 'canonical-item' as const, indices: freshIndices, sourceIndices: freshIndices };
    const freshTexture = { rgba: Uint8Array.from([9, 8, 7, 6]), width: 1, height: 1, repeatS: true, repeatT: true };
    const restored = mergeReleased(copy, { ...record, appearanceSource: freshAppearance, texture: freshTexture });
    assert.equal(restored.appearanceSource, freshAppearance);
    assert.equal(restored.texture, freshTexture);
  });
});
