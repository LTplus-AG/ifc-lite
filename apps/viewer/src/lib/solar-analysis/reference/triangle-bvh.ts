/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import type { Face, Source, Vec3 } from '../types.js';
import { PLANE_ALIGNMENT, PLANE_TOLERANCE } from './receiver-plane.js';

interface Node {
  low: Vec3;
  high: Vec3;
  start: number;
  end: number;
  children?: [Node, Node];
}

// Scene coordinates are metres. Ignore only immediate surface hits.
const RAY_EPSILON = 1e-5;

export class TriangleBvh {
  private readonly triangles: Float32Array;
  private readonly indices: Uint32Array;
  private readonly owners: Uint32Array;
  private readonly root: Node | undefined;

  constructor(private readonly sources: Source[]) {
    const length = sources.reduce((sum, source) => sum + source.triangles.length, 0);
    this.triangles = new Float32Array(length);
    this.indices = new Uint32Array(length / 9);
    this.owners = new Uint32Array(length / 9);
    let offset = 0;
    sources.forEach((source, owner) => {
      this.triangles.set(source.triangles, offset);
      this.owners.fill(owner, offset / 9, (offset + source.triangles.length) / 9);
      offset += source.triangles.length;
    });
    for (let i = 0; i < this.indices.length; i++) this.indices[i] = i * 9;
    if (length > 0) this.root = this.build(0, this.indices.length);
  }

  private build(start: number, end: number): Node {
    const low: Vec3 = [Infinity, Infinity, Infinity];
    const high: Vec3 = [-Infinity, -Infinity, -Infinity];
    const data = this.triangles;
    for (let i = start; i < end; i++) {
      const a = this.indices[i];
      for (let axis = 0; axis < 3; axis++) {
        const x = a + axis;
        low[axis] = Math.min(low[axis], data[x], data[x + 3], data[x + 6]);
        high[axis] = Math.max(high[axis], data[x], data[x + 3], data[x + 6]);
      }
    }
    const node: Node = { low, high, start, end };
    if (end - start <= 8) return node;

    let axis = 0;
    for (let i = 1; i < 3; i++) {
      if (high[i] - low[i] > high[axis] - low[axis]) axis = i;
    }
    const midpoint = (low[axis] + high[axis]) / 2;
    let left = start;
    let right = end;
    while (left < right) {
      const i = this.indices[left] + axis;
      if ((data[i] + data[i + 3] + data[i + 6]) / 3 < midpoint) {
        left++;
      } else {
        right--;
        [this.indices[left], this.indices[right]] = [this.indices[right], this.indices[left]];
      }
    }
    // Keep depth bounded even for coincident triangles and outlier bounds.
    const minimum = (end - start) / 8;
    const split = left - start < minimum || end - left < minimum
      ? Math.floor((start + end) / 2)
      : left;
    node.children = [this.build(start, split), this.build(split, end)];
    return node;
  }

  blocked(origin: Vec3, direction: Vec3, face: Face): boolean {
    return this.root !== undefined && this.hit(this.root, origin, direction, face);
  }

  private hit(node: Node, origin: Vec3, direction: Vec3, face: Face): boolean {
    let enter = RAY_EPSILON;
    let exit = Infinity;
    for (let axis = 0; axis < 3; axis++) {
      const o = origin[axis];
      const d = direction[axis];
      if (d === 0) {
        if (o < node.low[axis] || o > node.high[axis]) return false;
        continue;
      }
      const a = (node.low[axis] - o) / d;
      const b = (node.high[axis] - o) / d;
      enter = Math.max(enter, Math.min(a, b));
      exit = Math.min(exit, Math.max(a, b));
      if (enter > exit) return false;
    }
    if (node.children) {
      return this.hit(node.children[0], origin, direction, face) || this.hit(node.children[1], origin, direction, face);
    }
    for (let i = node.start; i < node.end; i++) {
      if (this.hitTriangle(this.indices[i], origin, direction, face)) return true;
    }
    return false;
  }

  private hitTriangle(i: number, o: Vec3, d: Vec3, face: Face): boolean {
    // Double-sided Möller–Trumbore intersection with an unbounded positive ray.
    const a = this.triangles;
    const ex = a[i + 3] - a[i], ey = a[i + 4] - a[i + 1], ez = a[i + 5] - a[i + 2];
    const fx = a[i + 6] - a[i], fy = a[i + 7] - a[i + 1], fz = a[i + 8] - a[i + 2];
    const px = d[1] * fz - d[2] * fy, py = d[2] * fx - d[0] * fz, pz = d[0] * fy - d[1] * fx;
    const det = ex * px + ey * py + ez * pz;
    if (det === 0) return false;
    const tx = o[0] - a[i], ty = o[1] - a[i + 1], tz = o[2] - a[i + 2];
    const u = (tx * px + ty * py + tz * pz) / det;
    if (u < 0 || u > 1) return false;
    const qx = ty * ez - tz * ey, qy = tz * ex - tx * ez, qz = tx * ey - ty * ex;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
    if (!(v >= 0 && u + v <= 1 && (fx * qx + fy * qy + fz * qz) / det > RAY_EPSILON)) return false;

    // The receiver UV geometry was projected to its seed plane. Its original
    // triangles can protrude above that plane, especially at grazing angles.
    const owner = this.sources[this.owners[i / 9]];
    if (!owner.receiver || owner.id !== face.id || owner.model !== face.model) return true;
    const [nx, ny, nz] = face.normal;
    const [ox, oy, oz] = face.origin;
    for (let vertex = i; vertex < i + 9; vertex += 3) {
      const distance = (a[vertex] - ox) * nx + (a[vertex + 1] - oy) * ny + (a[vertex + 2] - oz) * nz;
      if (Math.abs(distance) > PLANE_TOLERANCE) return true;
    }
    const gx = ey * fz - ez * fy, gy = ez * fx - ex * fz, gz = ex * fy - ey * fx;
    return gx * nx + gy * ny + gz * nz < PLANE_ALIGNMENT * Math.hypot(gx, gy, gz);
  }
}
