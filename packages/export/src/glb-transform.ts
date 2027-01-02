/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { linearDeterminant, normalMap, type LinearMap } from '@ifc-lite/geometry/linear-map';

/** Column-major 4x4 (glTF 2.0 node-transform convention). */
export type Mat4 = number[];

export interface TransformableGlbNode {
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}

export interface TransformableGlbJson {
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: TransformableGlbNode[];
}

export const MAT4_IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Column-major 4x4 multiply `a * b`. */
export function mat4Mul(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = s;
    }
  }
  return out;
}

function isFiniteTuple(values: unknown, count: number): values is number[] | undefined {
  return (
    values === undefined ||
    (Array.isArray(values) &&
      values.length === count &&
      values.every((v) => typeof v === 'number' && Number.isFinite(v)))
  );
}

/** A node's local transform: its column-major `matrix` or composed TRS (`T * R * S`). */
export function nodeLocalMat4(nd: TransformableGlbNode): Mat4 {
  if (
    !isFiniteTuple(nd.matrix, 16) ||
    !isFiniteTuple(nd.translation, 3) ||
    !isFiniteTuple(nd.rotation, 4) ||
    !isFiniteTuple(nd.scale, 3)
  ) {
    throw new Error('GLB: invalid node transform');
  }
  if (nd.matrix) {
    if (
      nd.translation ||
      nd.rotation ||
      nd.scale ||
      nd.matrix[3] !== 0 ||
      nd.matrix[7] !== 0 ||
      nd.matrix[11] !== 0 ||
      nd.matrix[15] !== 1
    ) {
      throw new Error('GLB: invalid affine node matrix');
    }
    return nd.matrix;
  }
  const [x, y, z, w] = nd.rotation ?? [0, 0, 0, 1];
  if (Math.abs(Math.hypot(x, y, z, w) - 1) > 1e-5) {
    throw new Error('GLB: rotation quaternion must be normalized');
  }
  const [sx, sy, sz] = nd.scale ?? [1, 1, 1];
  const t = nd.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    t[0], t[1], t[2], 1,
  ];
}

/** True when a 4x4's upper-left 3x3 is identity within epsilon (pure translation). */
export function linearIsIdentity(m: Mat4): boolean {
  const e = 1e-6;
  return (
    Math.abs(m[0] - 1) < e && Math.abs(m[1]) < e && Math.abs(m[2]) < e &&
    Math.abs(m[4]) < e && Math.abs(m[5] - 1) < e && Math.abs(m[6]) < e &&
    Math.abs(m[8]) < e && Math.abs(m[9]) < e && Math.abs(m[10] - 1) < e
  );
}

/** The upper-left 3x3 of a column-major 4x4. */
export function linearOf(m: Mat4): LinearMap {
  return [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
}

/** Normal transformation matrix (signed cofactors); refuses singular scales. */
export function nodeNormalMap(linear: LinearMap): LinearMap {
  const det = linearDeterminant(linear);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-15) {
    throw new Error('GLB: singular node scale cannot preserve surface normals');
  }
  return normalMap(linear);
}

/**
 * Compose every node's world 4x4 down the scene graph (cycle-safe iterative walk).
 * Walks the active scene's root nodes first, then any disconnected nodes as roots so
 * no mesh node is ever emitted in untransformed local space.
 */
export function composeNodeWorldMatrices(json: TransformableGlbJson): Map<number, Mat4> {
  const nodeWorldM = new Map<number, Mat4>();
  const nodes = Array.isArray(json.nodes) ? json.nodes : [];
  if (nodes.length === 0) return nodeWorldM;

  const seen = new Set<number>();
  const sceneIdx = typeof json.scene === 'number' ? json.scene : 0;
  const activeScene = Array.isArray(json.scenes) ? json.scenes[sceneIdx] : undefined;
  const roots = Array.isArray(activeScene?.nodes)
    ? activeScene.nodes
    : nodes.map((_, i) => i);

  const walk = (rootIdx: number, rootParent: Mat4): void => {
    const pending: Array<[number, Mat4]> = [[rootIdx, rootParent]];
    while (pending.length > 0) {
      const next = pending.pop();
      if (!next) continue;
      const [idx, parent] = next;
      const nd = nodes[idx];
      if (!nd || seen.has(idx)) continue;
      seen.add(idx);
      const world = mat4Mul(parent, nodeLocalMat4(nd));
      nodeWorldM.set(idx, world);
      if (Array.isArray(nd.children)) {
        for (const c of nd.children) pending.push([c, world]);
      }
    }
  };

  for (const r of roots) walk(r, MAT4_IDENTITY);
  for (let i = 0; i < nodes.length; i++) {
    if (!seen.has(i)) walk(i, MAT4_IDENTITY);
  }
  return nodeWorldM;
}
