/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cut boxes out of a mesh (#14903): the hole of a door, window or opening in
 * its wall, for a model that has no IFC file for the wasm mesher.
 *
 * The part of every triangle that is inside the box goes, and the sides of the
 * hole are closed between the faces of the wall. A mesh with a picture on it is
 * left as it is.
 */

import type { MeshData } from '@ifc-lite/geometry';

type Vec3 = [number, number, number];

/** A corner and the three edges from it, at right angles; the last one runs through the wall. */
export interface CutBox { corner: Vec3; edges: [Vec3, Vec3, Vec3] }

/** `at`: along the three edges of the box, in metres. */
interface Vertex { at: Vec3; position: Vec3; normal: Vec3 }
type Triangle = readonly [Vertex, Vertex, Vertex];

/** A face this close to a side of the box only touches it, in metres. */
const TOUCH = 1e-4;
const MAX_TRIANGLES = 100_000;

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** The part of a convex polygon on one side of `value` along `axis`: below it for `side` 1, above it for -1. */
function half(polygon: readonly Vertex[], axis: number, value: number, side: 1 | -1): Vertex[] {
  const part: Vertex[] = [];
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length], da = side * (a.at[axis] - value), db = side * (b.at[axis] - value);
    if (da <= 0) part.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const t = da / (da - db);
      part.push({ at: mix(a.at, b.at, t), position: mix(a.position, b.position, t), normal: mix(a.normal, b.normal, t) });
    }
  });
  return part;
}

const fan = (polygon: readonly Vertex[]): Triangle[] =>
  polygon.slice(2).map((vertex, i): Triangle => [polygon[0], polygon[i + 1], vertex]);

function cutBox(triangles: readonly Triangle[], corner: Vec3, edges: CutBox['edges']): readonly Triangle[] {
  const size = edges.map((edge) => Math.hypot(...edge)) as Vec3;
  if (size.some((length) => !(length > TOUCH))) return triangles;
  const axes = edges.map((edge, i): Vec3 => [edge[0] / size[i], edge[1] / size[i], edge[2] / size[i]]);
  const kept: Triangle[] = [];
  /** What is cut out of the faces of the wall, and the sides of the box that it goes on beyond. */
  const hole = { min: [Infinity, Infinity, Infinity] as Vec3, max: [-Infinity, -Infinity, -Infinity] as Vec3, beyond: new Set<number>() };
  let changed = false;
  for (const triangle of triangles) {
    const own = triangle.map((vertex): Vertex => {
      const from = sub(vertex.position, corner);
      return { ...vertex, at: [dot(from, axes[0]), dot(from, axes[1]), dot(from, axes[2])] };
    });
    // A flush cutter meets both exterior faces exactly. Cut those faces, but leave the
    // opposite winding (a solid merely touching the outside of an end plane) intact.
    const clear = size.some((length, axis) => {
      const low = own.every(({ at }) => at[axis] <= TOUCH);
      const high = own.every(({ at }) => at[axis] >= length - TOUCH);
      if (!low && !high) return false;
      if (axis !== 2 || !own.every(({ at }) => Math.abs(at[2] - (low ? 0 : length)) <= TOUCH)) return true;
      const [a, b, c] = triangle;
      const facing = dot(cross(sub(b.position, a.position), sub(c.position, a.position)), axes[2]);
      return low ? facing >= 0 : facing <= 0;
    });
    if (clear) { kept.push(triangle); continue; }
    const outside: Triangle[] = [], beyond: number[] = [];
    let inside = own;
    for (let axis = 0; axis < 3; axis++) for (const end of [0, 1] as const) {
      const value = end * size[axis], side = end === 0 ? 1 : -1;
      if (!inside.some(({ at }) => side * (at[axis] - value) < -TOUCH)) continue;
      const part = half(inside, axis, value, side);
      if (part.length >= 3) { outside.push(...fan(part)); beyond.push(axis * 2 + end); }
      inside = half(inside, axis, value, side === 1 ? -1 : 1);
    }
    if (inside.length < 3) { kept.push(triangle); continue; }
    changed = true;
    kept.push(...outside);
    const normal = cross(sub(own[1].at, own[0].at), sub(own[2].at, own[0].at));
    if (Math.abs(normal[2]) < 0.5 * Math.hypot(...normal)) continue; // not a face that the box goes through
    for (const id of beyond) hole.beyond.add(id);
    for (const { at } of inside) for (let axis = 0; axis < 3; axis++) {
      hole.min[axis] = Math.min(hole.min[axis], at[axis]);
      hole.max[axis] = Math.max(hole.max[axis], at[axis]);
    }
  }
  if (!changed) return triangles;
  if (hole.max[2] - hole.min[2] > TOUCH) for (const axis of [0, 1]) for (const end of [0, 1]) {
    if (hole.beyond.has(axis * 2 + end)) kept.push(...holeSide(corner, axes, hole, axis, end * size[axis], end === 0 ? 1 : -1));
  }
  return kept;
}

/** One side of the hole, from face to face of the wall, facing into the hole. */
function holeSide(
  corner: Vec3, axes: readonly Vec3[], { min, max }: { min: Vec3; max: Vec3 }, axis: number, value: number, facing: 1 | -1,
): Triangle[] {
  const other = 1 - axis;
  const normal: Vec3 = [axes[axis][0] * facing, axes[axis][1] * facing, axes[axis][2] * facing];
  const vertex = (along: number, depth: number): Vertex => {
    const at: Vec3 = [0, 0, depth];
    at[axis] = value;
    at[other] = along;
    const position = corner.map((c, i) => c + axes[0][i] * at[0] + axes[1][i] * at[1] + axes[2][i] * at[2]) as Vec3;
    return { at, position, normal };
  };
  const quad = [vertex(min[other], min[2]), vertex(max[other], min[2]), vertex(max[other], max[2]), vertex(min[other], max[2])];
  const winding = cross(sub(quad[1].position, quad[0].position), sub(quad[2].position, quad[0].position));
  return fan(dot(winding, normal) >= 0 ? quad : quad.reverse());
}

/** A picture lies on the mesh by its vertices, so such a mesh keeps its shape. */
export const isTextured = (mesh: MeshData): boolean => Boolean(mesh.uvs || mesh.texture || mesh.textureRef || mesh.textureBitmap);

/** What `mesh` looks like, with another shape. Its hash, volume and place in the source item go: they describe the old one. */
export function reshaped(mesh: MeshData, { positions, normals, indices, origin }: Pick<MeshData, 'positions' | 'normals' | 'indices' | 'origin'>): MeshData {
  const { expressId, ifcType, modelIndex, color, shadingColor, materialId, material, appearanceStyleId } = mesh;
  return {
    expressId, ifcType, modelIndex, color, shadingColor, materialId, material, appearanceStyleId, positions, normals, indices,
    ...(origin && { origin }),
    ...(mesh.entityIds && { entityIds: new Uint32Array(positions.length / 3).fill(expressId) }),
  };
}

/** `mesh` without what is inside `boxes`, which are in the same frame. The same mesh when nothing of it is. */
export function cutMesh(mesh: MeshData, boxes: readonly CutBox[]): MeshData {
  const { positions, normals, indices, origin = [0, 0, 0] } = mesh;
  if (positions.length === 0 || indices.length / 3 > MAX_TRIANGLES || isTextured(mesh)) return mesh;
  const vertex = (i: number): Vertex => ({
    at: [0, 0, 0],
    position: [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]],
    normal: [normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]],
  });
  const whole: Triangle[] = [];
  for (let i = 0; i + 2 < indices.length; i += 3) whole.push([vertex(indices[i]), vertex(indices[i + 1]), vertex(indices[i + 2])]);
  let triangles: readonly Triangle[] = whole;
  for (const { corner, edges } of boxes) triangles = cutBox(triangles, sub(corner, origin), edges);
  if (triangles === whole) return mesh;
  const count = triangles.length * 3;
  const cut = { positions: new Float32Array(count * 3), normals: new Float32Array(count * 3), indices: new Uint32Array(count) };
  triangles.flat().forEach(({ position, normal }, i) => {
    cut.positions.set(position, i * 3);
    const length = Math.hypot(...normal) || 1;
    cut.normals.set([normal[0] / length, normal[1] / length, normal[2] / length], i * 3);
    cut.indices[i] = i;
  });
  return reshaped(mesh, { ...cut, origin: mesh.origin });
}
