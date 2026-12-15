/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU-free byte layout of the section cutter's buffers. The expected hex is
 * little-endian and matches the WGSL `Triangle` (48-byte stride), `Plane`
 * (32 bytes) and `Segment` (64-byte stride) structs, so offsets, padding and
 * endianness are pinned, not just lengths.
 */

import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { collectTriangles, createPlaneData, parseSegments, type GpuEntityInfo } from './gpu-section-cut-buffers.js';

const hex = (data: ArrayBufferView) => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('hex');

function mesh(fields: Partial<MeshData> & Pick<MeshData, 'expressId' | 'positions' | 'indices' | 'color'>): MeshData {
  return { normals: new Float32Array(fields.positions.length), ...fields };
}

describe('collectTriangles (#13375)', () => {
  const wall = mesh({
    expressId: 101, ifcType: 'IfcWall', modelIndex: 2, color: [0.5, 0.25, 1, 1], materialId: 7, origin: [10, 20, 30],
    positions: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), indices: new Uint32Array([0, 1, 2]),
  });
  const slab = mesh({
    expressId: 202, color: [1, 0, 0, 1],
    positions: new Float32Array([-1, 0.5, 2, 3, -4, 0.25, 0, 0, 1]), indices: new Uint32Array([2, 1, 0]),
  });

  it('packs world-space vertices, zero vec3 padding and a little-endian u32 entity index per 48-byte triangle', () => {
    const { buffer, count } = collectTriangles([wall, slab]);
    expect(count).toBe(2);
    expect(buffer.byteLength).toBe(96);
    expect(hex(buffer)).toBe(
      // wall: v0 (11,22,33) pad, v1 (14,25,36) pad, v2 (17,28,39), entity 0
      '00003041' + '0000b041' + '00000442' + '00000000'
      + '00006041' + '0000c841' + '00001042' + '00000000'
      + '00008841' + '0000e041' + '00001c42' + '00000000'
      // slab, indices reversed: v0 (0,0,1) pad, v1 (3,-4,0.25) pad, v2 (-1,0.5,2), entity 1
      + '00000000' + '00000000' + '0000803f' + '00000000'
      + '00004040' + '000080c0' + '0000803e' + '00000000'
      + '000080bf' + '0000003f' + '00000040' + '01000000',
    );
  });

  it('maps each mesh index to its entity info, defaulting type and model index', () => {
    const { entityMap } = collectTriangles([wall, slab]);
    expect([...entityMap]).toEqual([
      [0, { entityId: 101, ifcType: 'IfcWall', modelIndex: 2, color: [0.5, 0.25, 1, 1], materialId: 7 }],
      [1, { entityId: 202, ifcType: 'Unknown', modelIndex: 0, color: [1, 0, 0, 1] }],
    ]);
    expect('materialId' in entityMap.get(1)!).toBe(false);
  });

  it('returns an empty buffer for meshes without triangles', () => {
    const { buffer, count, entityMap } = collectTriangles([]);
    expect([buffer.byteLength, count, entityMap.size]).toEqual([0, 0, 0]);
  });
});

describe('createPlaneData (#13375)', () => {
  it('packs the unflipped normal, distance, u32 axis indices and the U flip into 32 bytes', () => {
    // normal (0,1,0), distance 2.5, axisU 0 (x), axisV 2 (z), flipU -1, padding 0
    expect(hex(createPlaneData({ axis: 'y', position: 2.5, flipped: true })))
      .toBe('00000000' + '0000803f' + '00000000' + '00002040' + '00000000' + '02000000' + '000080bf' + '00000000');
    // normal (1,0,0), distance -3, axisU 2 (z), axisV 1 (y), flipU 1, padding 0
    expect(hex(createPlaneData({ axis: 'x', position: -3, flipped: false })))
      .toBe('0000803f' + '00000000' + '00000000' + '000040c0' + '02000000' + '01000000' + '0000803f' + '00000000');
  });
});

describe('parseSegments (#13375)', () => {
  const entityMap = new Map<number, GpuEntityInfo>([[1, { entityId: 101, ifcType: 'IfcWall', modelIndex: 2, materialId: 7 }]]);

  function segmentBuffer(segments: Array<{ p: number[]; entity: number; valid: number }>): Float32Array {
    const data = new Float32Array(segments.length * 16);
    const view = new DataView(data.buffer);
    segments.forEach(({ p, entity, valid }, i) => {
      const base = i * 64;
      // p0_3d at 0, pad, p1_3d at 16, pad, p0_2d at 32, p1_2d at 40, entityId at 48, valid at 52
      [p[0], p[1], p[2]].forEach((v, k) => view.setFloat32(base + k * 4, v, true));
      [p[3], p[4], p[5]].forEach((v, k) => view.setFloat32(base + 16 + k * 4, v, true));
      [p[6], p[7], p[8], p[9]].forEach((v, k) => view.setFloat32(base + 32 + k * 4, v, true));
      view.setUint32(base + 48, entity, true);
      view.setUint32(base + 52, valid, true);
    });
    return data;
  }

  it('reads 64-byte segments, skips invalid slots and falls back for unknown entity indices', () => {
    const data = segmentBuffer([
      { p: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], entity: 1, valid: 1 },
      { p: [9, 9, 9, 9, 9, 9, 9, 9, 9, 9], entity: 1, valid: 0 },
      { p: [-1, -2, -3, -4, -5, -6, -7, -8, -9, -10], entity: 9, valid: 1 },
    ]);
    expect(parseSegments(data, 3, entityMap)).toEqual([
      { p0: { x: 1, y: 2, z: 3 }, p1: { x: 4, y: 5, z: 6 }, p0_2d: { x: 7, y: 8 }, p1_2d: { x: 9, y: 10 },
        entityId: 101, ifcType: 'IfcWall', modelIndex: 2, materialId: 7 },
      { p0: { x: -1, y: -2, z: -3 }, p1: { x: -4, y: -5, z: -6 }, p0_2d: { x: -7, y: -8 }, p1_2d: { x: -9, y: -10 },
        entityId: 0, ifcType: 'Unknown', modelIndex: 0 },
    ]);
  });

  it('reads only the first count segments', () => {
    const data = segmentBuffer([
      { p: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1], entity: 1, valid: 1 },
      { p: [2, 2, 2, 2, 2, 2, 2, 2, 2, 2], entity: 1, valid: 1 },
    ]);
    expect(parseSegments(data, 1, entityMap)).toHaveLength(1);
  });
});
