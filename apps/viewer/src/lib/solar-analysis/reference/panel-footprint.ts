/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Surface } from '../types.js';
import { clip, polygonArea, unionArea, type UV } from './polygon-union.js';

export interface Bounds {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

interface Triangle extends Bounds { points: UV[] }
interface Node extends Bounds { children?: [Node, Node]; triangles?: Triangle[] }

export function workBudget() {
  let remaining = 10_000_000;
  return (cost = 1) => {
    remaining -= cost;
    if (remaining < 0) throw new Error('Solar panel layout exceeds its work budget');
  };
}

function intersects(a: Bounds, b: Bounds) {
  return a.right > b.left && a.left < b.right && a.top > b.bottom && a.bottom < b.top;
}

function tree(triangles: Triangle[]): Node {
  const node: Node = { left: Infinity, bottom: Infinity, right: -Infinity, top: -Infinity };
  for (const triangle of triangles) {
    node.left = Math.min(node.left, triangle.left);
    node.bottom = Math.min(node.bottom, triangle.bottom);
    node.right = Math.max(node.right, triangle.right);
    node.top = Math.max(node.top, triangle.top);
  }
  if (triangles.length <= 8) {
    node.triangles = triangles;
  } else {
    const horizontal = node.right - node.left >= node.top - node.bottom;
    triangles.sort(horizontal
      ? (a, b) => a.left + a.right - b.left - b.right
      : (a, b) => a.bottom + a.top - b.bottom - b.top);
    const mid = triangles.length >> 1;
    node.children = [tree(triangles.slice(0, mid)), tree(triangles.slice(mid))];
  }
  return node;
}

export function makeFootprint(face: Surface, spend: ReturnType<typeof workBudget>) {
  const { width, height, triangles } = face;
  if (triangles.length % 6 !== 0) throw new Error(`Invalid triangulation for solar face ${face.key}`);
  // Account for tree construction as well as the individual intersection tests.
  const count = triangles.length / 6;
  spend(count * Math.max(1, Math.ceil(Math.log2(Math.max(1, count))) ** 2));
  const entries: Triangle[] = [];
  for (let i = 0; i < triangles.length; i += 6) {
    const [ax, ay, bx, by, cx, cy] = triangles.slice(i, i + 6);
    if (![ax, ay, bx, by, cx, cy].every(Number.isFinite)) {
      throw new Error(`Invalid triangle coordinates for solar face ${face.key}`);
    }
    entries.push({
      left: Math.min(ax, bx, cx), right: Math.max(ax, bx, cx),
      bottom: Math.min(ay, by, cy), top: Math.max(ay, by, cy),
      points: [[ax, ay], [bx, by], [cx, cy]],
    });
  }
  const root = tree(entries);

  function collect(node: Node, box: Bounds, pieces: UV[][]): void {
    spend();
    if (!intersects(node, box)) return;
    if (node.children) {
      collect(node.children[0], box, pieces);
      collect(node.children[1], box, pieces);
    }
    for (const triangle of node.triangles ?? []) {
      spend();
      if (!intersects(triangle, box)) continue;
      const points = clip(clip(clip(clip(triangle.points, 0, box.left, 1), 0, box.right, -1),
        1, box.bottom, 1), 1, box.top, -1);
      if (polygonArea(points) > 0) pieces.push(points);
    }
  }

  return (box: Bounds, margin: number) => {
    // A rectangular setback guarantees the specified clearance at edges and holes.
    const expanded = {
      left: box.left - margin, bottom: box.bottom - margin,
      right: box.right + margin, top: box.top + margin,
    };
    const tolerance = 16 * Number.EPSILON * Math.max(width, height);
    if (expanded.left < -tolerance || expanded.bottom < -tolerance
      || expanded.right > width + tolerance || expanded.top > height + tolerance) return false;
    // A finite setback can overflow the area, and Infinity would then
    // match any coverage, including that of an empty face.
    const area = (expanded.right - expanded.left) * (expanded.top - expanded.bottom);
    if (!Number.isFinite(area) || !(area > 0)) return false;
    const pieces: UV[][] = [];
    collect(root, expanded, pieces);
    return Math.abs(unionArea(pieces, spend) - area) <= area * 1e-10;
  };
}
