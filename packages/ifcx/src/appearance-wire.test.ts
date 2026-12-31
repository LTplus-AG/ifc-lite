/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createIfcxImageDecoder, decodeIfcxAppearance, encodeIfcxImage, IFCX_APPEARANCE, IFCX_IMAGE } from './appearance-wire.js';
import { extractGeometry } from './geometry-extractor.js';
import { executeImportedGraph } from './imported-graph.js';
import { ATTR, type ComposedNode } from './types.js';

describe('bounded IFCX image transport (#4325)', () => {
  it('preserves rows, alpha and bytes across base64 chunk boundaries with shared decode ownership', () => {
    const rgba = Uint8Array.from({ length: 129 * 65 * 4 }, (_, i) => i % 251);
    const image = encodeIfcxImage({ width: 129, height: 65, rgba, repeatS: false, repeatT: true });
    const decode = createIfcxImageDecoder();
    const decoded = decode('image', image.value);
    assert.deepEqual(decoded.rgba, rgba);
    assert.equal(decode('image', image.value), decoded);
  });

  it('retains original PNG bytes separately from decoded pixels without recompression', () => {
    // A complete 1x1 PNG; the original carrier is archival and is not decoded by this codec.
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII='), (char) => char.charCodeAt(0));
    const original = { mimeType: 'image/png' as const, bytes };
    const image = encodeIfcxImage({ width: 1, height: 1, rgba: new Uint8Array([255, 255, 255, 255]), repeatS: false, repeatT: false, original });
    const decoded = createIfcxImageDecoder()('image', image.value);
    assert.deepEqual(decoded.original, original);
    assert.equal(encodeIfcxImage({ ...decoded, repeatS: false, repeatT: false }).value.original?.data, image.value.original?.data);
  });

  it('rejects unsupported dimensions and malformed lengths before decoding or allocating pixels', () => {
    const decode = createIfcxImageDecoder();
    for (const width of [0, -1, 1.2, 16_385, Infinity, NaN]) {
      assert.throws(() => decode('bad', { width, height: 1, rgba: '' }), /dimensions/);
    }
    assert.throws(() => decode('bad', { width: 16_384, height: 16_384, rgba: '' }), /budget/);
    for (const rgba of ['', 'AAAAAAAA', 'AAAAAA==\n', 'AAAAA%==', 'AAAA===!']) {
      assert.throws(() => decode('bad', { width: 1, height: 1, rgba }), /invalid|base64|length/);
    }
    assert.throws(() => decode('missing', undefined), /missing image/);
  });

  it('rejects malformed UV and sampler associations instead of silently producing flat geometry', () => {
    const valid = { image: { ref: 'image' }, repeatS: true, repeatT: false, uvs: [0, 0, 1, 0, 1, 1] };
    assert.deepEqual(decodeIfcxAppearance(valid, 3), valid);
    for (const invalid of [{ ...valid, uvs: [0, 0] }, { ...valid, repeatS: 'true' },
      { ...valid, uvs: [0, 0, 1, Infinity, 1, 1] }, { ...valid, uvs: [0, 0, 1, 1e40, 1, 1] },
      { ...valid, image: { ref: 1 } }]) {
      assert.throws(() => decodeIfcxAppearance(invalid, 3), /UV pair/);
    }
  });

  it('keeps authored UVs aligned when sharp-crease normal splitting duplicates vertices', () => {
    const image = encodeIfcxImage({ width: 1, height: 1, rgba: new Uint8Array([255, 128, 64, 255]), repeatS: true, repeatT: false });
    const points = [
      [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
      [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
    ];
    const faceVertexIndices = [
      0, 2, 1, 0, 3, 2,
      4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4,
      2, 3, 7, 2, 7, 6,
      0, 4, 7, 0, 7, 3,
      1, 2, 6, 1, 6, 5,
    ];
    const sourceUvs = points.flatMap((_, i) => [i * 0.1, i * 0.05]);
    const imageNode: ComposedNode = { path: 'img-1', attributes: new Map([[IFCX_IMAGE, image.value]]), children: new Map() };
    const boxNode: ComposedNode = {
      path: 'box-1',
      attributes: new Map<string, unknown>([
        [ATTR.CLASS, { code: 'IfcBuildingElementProxy', uri: '' }],
        [ATTR.MESH, { points, faceVertexIndices }],
        [IFCX_APPEARANCE, { image: { ref: 'img-1' }, repeatS: true, repeatT: false, uvs: sourceUvs }],
      ]),
      children: new Map(),
    };
    const composed = new Map<string, ComposedNode>([['img-1', imageNode], ['box-1', boxNode]]);
    const pathToId = new Map<string, number>([['box-1', 1]]);
    const meshes = extractGeometry(composed, pathToId);
    assert.equal(meshes.length, 1);
    const [mesh] = meshes;
    assert.equal(mesh.positions.length, 24 * 3);
    assert.ok(mesh.uvs);
    assert.equal(mesh.uvs.length, 24 * 2);
    for (let c = 0; c < faceVertexIndices.length; c++) {
      const emitted = mesh.indices[c];
      const src = faceVertexIndices[c];
      assert.ok(Math.abs(mesh.uvs[emitted * 2] - sourceUvs[src * 2]) < 1e-5);
      assert.ok(Math.abs(mesh.uvs[emitted * 2 + 1] - sourceUvs[src * 2 + 1]) < 1e-5);
    }
  });

  it('keeps authored UVs aligned when points are renumbered without any split', () => {
    const image = encodeIfcxImage({ width: 1, height: 1, rgba: new Uint8Array([255, 128, 64, 255]), repeatS: true, repeatT: false });
    const points = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
    const faceVertexIndices = [0, 2, 1, 0, 3, 2];
    const uvs = [0, 0, 1, 0, 1, 1, 0, 1];
    const imageNode: ComposedNode = { path: 'img-1', attributes: new Map([[IFCX_IMAGE, image.value]]), children: new Map() };
    const quad: ComposedNode = {
      path: 'quad-1',
      attributes: new Map<string, unknown>([
        [ATTR.CLASS, { code: 'IfcBuildingElementProxy', uri: '' }],
        [ATTR.MESH, { points, faceVertexIndices }],
        [IFCX_APPEARANCE, { image: { ref: 'img-1' }, repeatS: true, repeatT: false, uvs }],
      ]),
      children: new Map(),
    };
    const [mesh] = extractGeometry(new Map([['img-1', imageNode], ['quad-1', quad]]), new Map([['quad-1', 1]]));
    assert.equal(mesh.positions.length, points.length * 3, 'a flat quad is not split');
    assert.ok(mesh.uvs);
    const emitted = [...mesh.indices].flatMap((index) => [mesh.uvs?.[index * 2], mesh.uvs?.[index * 2 + 1]]);
    assert.deepEqual(emitted, faceVertexIndices.flatMap((index) => [uvs[index * 2], uvs[index * 2 + 1]]));
  });

  it('keeps authored UVs aligned when an evaluated mesh with an appearance splits across sharp creases', () => {
    const image = encodeIfcxImage({ width: 1, height: 1, rgba: new Uint8Array([255, 128, 64, 255]), repeatS: true, repeatT: false });
    const points = [
      [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
      [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
    ];
    const indices = [
      0, 2, 1, 0, 3, 2,
      4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4,
      2, 3, 7, 2, 7, 6,
      0, 4, 7, 0, 7, 3,
      1, 2, 6, 1, 6, 5,
    ];
    const sourceUvs = points.flatMap((_, i) => [i * 0.1, i * 0.05]);
    const imageNode: ComposedNode = { path: 'img-eval', attributes: new Map([[IFCX_IMAGE, image.value]]), children: new Map() };
    const boxNode: ComposedNode = {
      path: 'box-eval',
      attributes: new Map<string, unknown>([
        [ATTR.CLASS, { code: 'IfcBuildingElementProxy', uri: '' }],
        [IFCX_APPEARANCE, { image: { ref: 'img-eval' }, repeatS: true, repeatT: false, uvs: sourceUvs }],
      ]),
      children: new Map(),
    };
    const composed = new Map<string, ComposedNode>([['img-eval', imageNode], ['box-eval', boxNode]]);
    const pathToId = new Map<string, number>([['box-eval', 1]]);
    const evaluated = {
      edges: new Map(),
      meshes: new Map([[boxNode, { name: 'Body', positions: Float64Array.from(points.flat()), indices: Uint32Array.from(indices) }]]),
    };
    const { meshes } = executeImportedGraph(composed, pathToId, 1, evaluated);
    assert.equal(meshes.length, 1);
    const [mesh] = meshes;
    assert.equal(mesh.positions.length, 24 * 3);
    assert.ok(mesh.uvs);
    assert.equal(mesh.uvs.length, 24 * 2);
    for (let c = 0; c < indices.length; c++) {
      const emitted = mesh.indices[c];
      const src = indices[c];
      assert.ok(Math.abs(mesh.uvs[emitted * 2] - sourceUvs[src * 2]) < 1e-5);
      assert.ok(Math.abs(mesh.uvs[emitted * 2 + 1] - sourceUvs[src * 2 + 1]) < 1e-5);
    }
  });
});
