/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { decodeSiteContextGlb, SiteContextFormatError } from '../src/glb-decode.js';
import { encodeSiteContextGlb } from '../src/glb-encode.js';
import type { SiteContextDocument } from '../src/types.js';

function document(): SiteContextDocument {
  return {
    crs: 'EPSG:2056', verticalCrs: 'EPSG:5728', origin: [2_600_000, 1_200_000, 600],
    originHeight: { terrainHeight: 600 },
    layers: [{
      kind: 'buildings', attribution: [], issues: [], complete: true,
      features: [{
        id: 'frame-fixture', ifcType: 'IfcBuilding', name: 'frame fixture',
        origin: [2_600_007, 1_200_011, 613], attributes: {}, provenance: {},
        mesh: {
          positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 3, 4]),
          normals: new Float32Array([0, -0.8, 0.6, 0, -0.8, 0.6, 0, -0.8, 0.6]),
          indices: new Uint32Array([0, 1, 2]),
        },
      }],
    }],
  };
}

type JsonObject = Record<string, unknown>;
function object(value: unknown): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('fixture object expected');
  return value as JsonObject;
}
function metadata(json: JsonObject): JsonObject {
  return object(object(object(json.asset).extras).ifcLiteSiteContext);
}
function featureNode(json: JsonObject): JsonObject {
  if (!Array.isArray(json.nodes)) throw new Error('fixture nodes expected');
  return object(json.nodes[2]);
}
function featureExtras(json: JsonObject): JsonObject {
  return object(object(featureNode(json).extras).ifcLiteSiteContext);
}

/** Replace only the JSON chunk, keeping the actual mesh BIN chunk unchanged. */
function mutateGlb(change: (json: JsonObject) => void): Uint8Array {
  const bytes = encodeSiteContextGlb(document());
  const view = new DataView(bytes.buffer);
  const length = view.getUint32(12, true);
  const json: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length)));
  change(object(json));
  const text = new TextEncoder().encode(JSON.stringify(json));
  const paddedLength = Math.ceil(text.length / 4) * 4;
  const bin = bytes.subarray(20 + length);
  const result = new Uint8Array(20 + paddedLength + bin.length).fill(0x20);
  result.set(bytes.subarray(0, 20));
  const output = new DataView(result.buffer);
  output.setUint32(8, result.length, true);
  output.setUint32(12, paddedLength, true);
  result.set(text, 20);
  result.set(bin, 20 + paddedLength);
  return result;
}

// Discussion #13091, W01: preserve the Swiss frame rather than relabel foreign metadata.
describe('GLB v1 frame admission', () => {
  it('decodes owned attributes from an unaligned Node Buffer view (#13091)', () => {
    const doc = document();
    const bytes = encodeSiteContextGlb(doc);
    const buffer = Buffer.alloc(bytes.length + 3); buffer.set(bytes, 1);
    expect(decodeSiteContextGlb(buffer.subarray(1, bytes.length + 1))).toEqual(doc);
  });
  it('preserves ENU coordinates, normals and the glTF east/up/minus-north translation', () => {
    const doc = document();
    const bytes = mutateGlb((json) => {
      expect(metadata(json).formatVersion).toBe(1);
      expect(featureNode(json).translation).toEqual([7, 13, -11]);
    });
    const result = decodeSiteContextGlb(bytes);
    expect(result).toEqual(doc);
    const feature = result.layers[0].features[0];
    expect(Array.from(feature.mesh!.positions.slice(6))).toEqual([0, 3, 4]);
    expect(feature.origin.map((v, i) => v + feature.mesh!.positions[6 + i])).toEqual([2_600_007, 1_200_014, 617]);
  });

  it('admits legacy v1 without originHeight and derives an omitted feature origin from translation', () => {
    const result = decodeSiteContextGlb(mutateGlb((json) => {
      delete metadata(json).originHeight;
      delete featureExtras(json).origin;
    }));
    expect(result.originHeight).toBeUndefined();
    expect(result.layers[0].features[0].origin).toEqual(document().layers[0].features[0].origin);
  });

  it('preserves an explicitly unavailable terrain height with its reason', () => {
    const doc = document();
    doc.originHeight = { terrainHeight: null, reason: 'no terrain was requested' };
    expect(decodeSiteContextGlb(encodeSiteContextGlb(doc)).originHeight).toEqual(doc.originHeight);
  });

  const badFrame: Array<[string, unknown]> = [
    ['crs', 'EPSG:4326'], ['crs', null], ['verticalCrs', 'EPSG:5703'],
    ['origin', [1, 2]], ['origin', [1, '2', 3]], ['origin', [1, null, 3]],
    ['originHeight', null], ['originHeight', {}], ['originHeight', { terrainHeight: '600' }],
    ['originHeight', { terrainHeight: null }], ['originHeight', { terrainHeight: null, reason: ' ' }],
    ['originHeight', { terrainHeight: 600, reason: 'unavailable' }],
  ];
  it.each(badFrame)('refuses invalid %s at both boundaries (%j)', (key, value) => {
    const doc = document();
    Reflect.set(doc, key, value);
    expect(() => encodeSiteContextGlb(doc)).toThrow(SiteContextFormatError);
    const bytes = mutateGlb((json) => { metadata(json)[key] = value; });
    expect(() => decodeSiteContextGlb(bytes)).toThrow(SiteContextFormatError);
  });

  it.each([NaN, Infinity, -Infinity])('refuses nonfinite encoder coordinates and height (%s)', (value) => {
    for (const target of ['document', 'feature', 'height']) {
      const doc = document();
      if (target === 'document') doc.origin[0] = value;
      else if (target === 'feature') doc.layers[0].features[0].origin[2] = value;
      else doc.originHeight = { terrainHeight: value };
      expect(() => encodeSiteContextGlb(doc)).toThrow(SiteContextFormatError);
    }
  });

  const refusedJson: Array<[string, (json: JsonObject) => void]> = [
    ['foreign axes', (j) => { metadata(j).axes = 'x=north y=east z=up'; }],
    ['missing axes', (j) => { delete metadata(j).axes; }],
    ['future format', (j) => { metadata(j).formatVersion = 2; }],
    ['glTF version', (j) => { object(j.asset).version = '3.0'; }],
    ['required glTF version', (j) => { object(j.asset).minVersion = '2.1'; }],
    ['required extension', (j) => { j.extensionsRequired = ['KHR_draco_mesh_compression']; }],
    ['malformed required extensions', (j) => { j.extensionsRequired = {}; }],
    ['feature origin', (j) => { featureExtras(j).origin = [1, null, 3]; }],
    ['feature origin length', (j) => { featureExtras(j).origin = [1, 2, 3, 4]; }],
    ['translation', (j) => { featureNode(j).translation = [1, 2]; }],
    ['translation even with explicit origin', (j) => { featureNode(j).translation = [1, '2', 3]; }],
    ['conflicting origin and translation', (j) => { featureNode(j).translation = [8, 13, -11]; }],
    ['translated root', (j) => { if (!Array.isArray(j.nodes)) throw new Error('fixture nodes expected'); object(j.nodes[0]).translation = [1, 0, 0]; }],
    ['root masquerading as feature', (j) => {
      if (!Array.isArray(j.nodes)) throw new Error('fixture nodes expected');
      const root = object(j.nodes[0]); root.translation = [7, 13, -11]; root.extras = featureNode(j).extras;
    }],
    ['translated group', (j) => { if (!Array.isArray(j.nodes)) throw new Error('fixture nodes expected'); object(j.nodes[1]).translation = [0, 1, 0]; }],
    ['unrepresentable rotation', (j) => { featureNode(j).rotation = [0, 0, 1, 0]; }],
    ['null metadata', (j) => { object(object(j.asset).extras).ifcLiteSiteContext = null; }],
    ['missing asset', (j) => { delete j.asset; }],
  ];
  it.each(refusedJson)('refuses %s with the format error', (_name, change) => {
    expect(() => decodeSiteContextGlb(mutateGlb(change))).toThrow(SiteContextFormatError);
  });

  it('refuses finite origins whose difference overflows the serialized translation', () => {
    const doc = document();
    doc.origin[0] = -Number.MAX_VALUE;
    doc.layers[0].features[0].origin[0] = Number.MAX_VALUE;
    expect(() => encodeSiteContextGlb(doc)).toThrow(SiteContextFormatError);
  });

  it('refuses overflow when reconstructing a legacy origin', () => {
    const bytes = mutateGlb((j) => {
      metadata(j).origin = [Number.MAX_VALUE, 0, 0];
      delete featureExtras(j).origin;
      featureNode(j).translation = [Number.MAX_VALUE, 0, 0];
    });
    expect(() => decodeSiteContextGlb(bytes)).toThrow(SiteContextFormatError);
  });
});
