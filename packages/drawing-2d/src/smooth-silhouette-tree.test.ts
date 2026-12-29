/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { addOwnOccluders } from './smooth-silhouette.js';
import type { DrawingLine, SectionPlaneConfig } from './types.js';

const plane: SectionPlaneConfig = { axis: 'z', position: 1, flipped: false };

// Spread stacks across both axes so pruning on just one axis still visits four stacks.
function corner(stack: number) {
  return { x: 2 * (stack % 4), y: 2 * Math.floor(stack / 4) };
}

// Sixteen separated stacks of eight triangles. Each layer has a distinct view depth.
function stacks(order: number[]): MeshData {
  const positions: number[] = [], indices: number[] = [];
  for (let i = 0; i < 128; i++) {
    const { x, y } = corner(Math.floor(i / 8));
    const z = 1 - (i % 8 + 1) / 8;
    positions.push(x, y, z, x + 1, y, z, x, y + 1, z);
  }
  for (const i of order) indices.push(3 * i, 3 * i + 1, 3 * i + 2);
  return {
    expressId: 1, modelIndex: 0, ifcType: 'IfcPipeFitting', color: [1, 1, 1, 1],
    positions: new Float32Array(positions), normals: new Float32Array(positions.length),
    indices: new Uint32Array(indices),
  };
}

function rim(stack: number): DrawingLine {
  const { x, y } = corner(stack);
  return {
    category: 'projection', visibility: 'visible', entityId: 1, modelIndex: 0, ifcType: 'IfcPipeFitting',
    line: { start: { x, y: y + 1 }, end: { x, y } }, depth: 1, ownOccluders: [],
  };
}

describe('smooth outline triangle boxes (#15259)', () => {
  it('skips distant stacks while keeping seams at the tree thresholds', () => {
    const mesh = stacks(Array.from({ length: 128 }, (_, i) => i));
    let reads = 0;
    const lines = Array.from({ length: 16 }, (_, i) => {
      const line = rim(i);
      const { start, end } = line.line;
      line.line = { get start() { reads++; return start; }, end };
      return line;
    });
    addOwnOccluders(lines, mesh, plane);

    // Each exact triangle check reads the start point. Allow ample slack over one
    // stack per rim, while ruling out the old scan of all 128 triangles per rim.
    expect(reads).toBeLessThan(lines.length * 32);
    for (const line of lines) {
      // The eighth layer is exactly at the rim depth and cannot hide it.
      expect(line.ownOccluders).toHaveLength(7 * 9);
    }
  });

  it('matches individual scans in mesh order across shuffled leaves and a partial last leaf', () => {
    // 37 is coprime to 128. Repeat three faces at the end, including a duplicate.
    const order = Array.from({ length: 128 }, (_, i) => (i * 37) % 128);
    const mesh = stacks([...order, 0, 2, 0]);
    const lines = Array.from({ length: 16 }, (_, i) => rim(i));
    // Traverse the first row along its bottom seams and clip against a changing depth.
    lines.push({ ...rim(0), line: { start: { x: 8, y: 0 }, end: { x: -1, y: 0 } }, depthEnd: 0 });
    const expected = lines.map((line) => {
      const single: DrawingLine = { ...line, ownOccluders: [] };
      addOwnOccluders([single], mesh, plane);
      return single.ownOccluders;
    });
    addOwnOccluders(lines, mesh, plane);
    expect(lines[0].ownOccluders).toHaveLength(10 * 9);
    expect(lines.map((line) => line.ownOccluders)).toStrictEqual(expected);
  });

  it('retains seams along the maximum x and y of each leaf', () => {
    const mesh = stacks(Array.from({ length: 128 }, (_, i) => i));
    // Mirror each right triangle across its hypotenuse.
    for (let k = 0; k < mesh.positions.length; k += 9) {
      mesh.positions[k]++;
      mesh.positions[k + 1]++;
    }
    const lines = Array.from({ length: 16 }, (_, i) => {
      const { x, y } = corner(i);
      const start = { x: x + 1, y: y + 1 };
      const end = i % 2 ? { x, y: y + 1 } : { x: x + 1, y };
      return { ...rim(i), line: { start, end } };
    });
    addOwnOccluders(lines, mesh, plane);
    for (const line of lines) expect(line.ownOccluders).toHaveLength(7 * 9);
  });

  it('handles many rims with one projected face or only edge-on faces', () => {
    const lines = Array.from({ length: 16 }, (_, i) => rim(i));
    addOwnOccluders(lines, stacks([0]), plane);
    expect(lines[0].ownOccluders).toHaveLength(9);
    for (const line of lines.slice(1)) expect(line.ownOccluders).toEqual([]);

    const mesh = stacks(Array.from({ length: 128 }, (_, i) => i));
    for (let k = 0; k < mesh.positions.length; k += 3) mesh.positions[k] = 0;
    addOwnOccluders(lines, mesh, plane);
    for (const line of lines) expect(line.ownOccluders).toEqual([]);
  });

  it('leaves transparent elements out of self-occlusion even with many rims', () => {
    const mesh = stacks(Array.from({ length: 128 }, (_, i) => i));
    mesh.color[3] = 0.3;
    const lines = Array.from({ length: 16 }, (_, i) => rim(i));
    addOwnOccluders(lines, mesh, plane);
    for (const line of lines) expect(line.ownOccluders).toEqual([]);
  });
});
