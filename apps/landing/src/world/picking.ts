/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Finds the triangle under the pointer without testing all of them. Exported meshes keep neighbouring triangles next
 * to each other, so every run of a hundred or so gets a box, and only runs whose box the ray meets are looked at.
 */
import { BackSide, type Box3, type BufferGeometry, FrontSide, InstancedMesh, Matrix4, Mesh, type Object3D, Ray, type Raycaster, SkinnedMesh, Vector3 } from 'three';

const RUN = 128;

export interface Hit {
  object: Object3D;
  face: number;
  distance: number;
}

interface Runs {
  boxes: Float32Array;
  /** What the boxes were made from; a level may write new positions into the same geometry. */
  version: string;
}

const known = new WeakMap<BufferGeometry, Runs>();

const versionOf = ({ index, attributes: { position }, drawRange }: BufferGeometry): string =>
  `${position.count} ${'version' in position ? position.version : position.data.version} ${index?.version} ${index?.count} ${drawRange.start} ${drawRange.count}`;

function corners({ index, attributes: { position }, drawRange }: BufferGeometry): { from: number; to: number; at: (corner: number) => number } {
  const from = drawRange.start;
  const to = Math.min(index?.count ?? position.count, from + drawRange.count);
  return { from, to: from + Math.floor((to - from) / 3) * 3, at: index ? (corner) => index.getX(corner) : (corner) => corner };
}

/** Makes the boxes ahead of time. Costs a few milliseconds for a large mesh, once. */
export function indexTriangles(geometry: BufferGeometry): Float32Array {
  const version = versionOf(geometry);
  const old = known.get(geometry);
  if (old?.version === version) return old.boxes;
  const { position } = geometry.attributes;
  const { from, to, at } = corners(geometry);
  const boxes = new Float32Array(Math.ceil((to - from) / (RUN * 3)) * 6);
  for (let run = 0; run * 6 < boxes.length; run += 1) {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    const end = Math.min(to, from + (run + 1) * RUN * 3);
    for (let corner = from + run * RUN * 3; corner < end; corner += 1) {
      const i = at(corner);
      const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
      if (x < box[0]) box[0] = x;
      if (y < box[1]) box[1] = y;
      if (z < box[2]) box[2] = z;
      if (x > box[3]) box[3] = x;
      if (y > box[4]) box[4] = y;
      if (z > box[5]) box[5] = z;
    }
    boxes.set(box, run * 6);
  }
  known.set(geometry, { boxes, version });
  return boxes;
}

const inverse = new Matrix4();
const ray = new Ray();
const [a, b, c, point] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
const box = { min: new Vector3(), max: new Vector3() } as Box3;

function nearestIn(mesh: Mesh, caster: Raycaster, side: number): Hit | null {
  const { geometry } = mesh;
  const { position } = geometry.attributes;
  const boxes = indexTriangles(geometry);
  const { from, to, at } = corners(geometry);
  ray.copy(caster.ray).applyMatrix4(inverse.copy(mesh.matrixWorld).invert());
  let best: Hit | null = null;
  for (let run = 0; run * 6 < boxes.length; run += 1) {
    box.min.fromArray(boxes, run * 6);
    box.max.fromArray(boxes, run * 6 + 3);
    if (!ray.intersectsBox(box)) continue;
    const end = Math.min(to, from + (run + 1) * RUN * 3);
    for (let corner = from + run * RUN * 3; corner < end; corner += 3) {
      a.fromBufferAttribute(position, at(corner));
      b.fromBufferAttribute(position, at(corner + 1));
      c.fromBufferAttribute(position, at(corner + 2));
      const met = side === BackSide ? ray.intersectTriangle(c, b, a, true, point) : ray.intersectTriangle(a, b, c, side === FrontSide, point);
      if (!met) continue;
      const distance = point.applyMatrix4(mesh.matrixWorld).distanceTo(caster.ray.origin);
      if (distance < caster.near || distance > caster.far || (best && distance >= best.distance)) continue;
      best = { object: mesh, face: Math.floor(corner / 3), distance };
    }
  }
  return best;
}

/** The nearest surface along the ray, among these objects and what hangs below them. */
export function nearest(objects: readonly Object3D[], caster: Raycaster): Hit | null {
  let best: Hit | null = null;
  const look = (object: Object3D): void => {
    let hit: Hit | null = null;
    const plain = object instanceof Mesh && !(object instanceof InstancedMesh) && !(object instanceof SkinnedMesh)
      && object.raycast === Mesh.prototype.raycast && !Array.isArray(object.material) && object.geometry.hasAttribute('position');
    if (plain) {
      hit = nearestIn(object, caster, object.material.side);
    } else {
      const [first] = caster.intersectObject(object, false);
      if (first) hit = { object: first.object, face: first.faceIndex ?? 0, distance: first.distance };
    }
    if (hit && (!best || hit.distance < best.distance)) best = hit;
    object.children.forEach(look);
  };
  objects.forEach(look);
  return best;
}
