/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { BoundingBox } from './scene-raycaster.js';
import { INSTANCE_STRIDE_BYTES } from './instanced-render.js';
import type { InstancedOccurrence, InstancedTemplateCpu } from './scene-instance-types.js';

type Shape = Pick<InstancedTemplateCpu, 'positions' | 'localMin' | 'localMax'>;

export interface InstanceWorldAabb { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }

// The shape survives keyed slot growth and CPU release. Never key by a packed
// record buffer (replaceable) or keep a view into a released shard here.
const released = new WeakMap<Shape, Float32Array>();
const boxOnly = new Float32Array();
const projections = new WeakMap<Shape, Projection[]>();
interface Projection { x: number; y: number; z: number; min: number; max: number }

// For a solid box, all eight corners already belong to the shape. A
// collapsed axis (a rectangle or line) only needs its distinct endpoints.
function hasAllCorners({ positions: p, localMin: lo, localMax: hi }: Shape): boolean {
  let mask = 0;
  for (let i = 0; i + 2 < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    if ((x !== lo[0] && x !== hi[0]) || (y !== lo[1] && y !== hi[1]) || (z !== lo[2] && z !== hi[2])) continue;
    const bit = (x === lo[0] ? 0 : 1) | (y === lo[1] ? 0 : 2) | (z === lo[2] ? 0 : 4);
    mask |= 1 << bit;
    if (mask === 255) return true;
  }
  if (lo[0] === hi[0]) mask |= mask << 1;
  if (lo[1] === hi[1]) mask |= mask << 2;
  if (lo[2] === hi[2]) mask |= mask << 4;
  return mask === 255;
}

/** After release a new model yaw or frame can ask for a direction never
 * encountered at upload. For equal x,y every projection is affine in z,
 * so only the two endpoints can contribute. Copy them out of the shard. */
export function retainInstanceSupport(shape: Shape): void {
  const p = shape.positions;
  if (!p.length) return;
  projections.delete(shape);
  if (hasAllCorners(shape)) {
    released.set(shape, boxOnly);
    return;
  }
  const order = new Uint32Array(Math.floor(p.length / 3));
  for (let i = 0; i < order.length; i++) order[i] = i * 3;
  order.sort((a, b) => p[a] - p[b] || p[a + 1] - p[b + 1] || p[a + 2] - p[b + 2]);
  let count = 0;
  for (let i = 0; i < order.length;) {
    const first = order[i++];
    while (i < order.length && p[order[i]] === p[first] && p[order[i] + 1] === p[first + 1]) i++;
    const last = order[i - 1];
    order[count++] = first;
    if (p[first + 2] !== p[last + 2]) order[count++] = last;
  }
  const points = new Float32Array(3 * count);
  for (let i = 0; i < count; i++) {
    const at = order[i];
    points[3 * i] = p[at]; points[3 * i + 1] = p[at + 1]; points[3 * i + 2] = p[at + 2];
  }
  released.set(shape, points);
}

// A one-axis row's extrema already occur at the local box faces. No tolerance:
// even a small second coefficient can move a long part by more than a mm.
function needsProjection(x: number, y: number, z: number): boolean {
  return x !== 0 ? y !== 0 || z !== 0 : y !== 0 && z !== 0;
}

function project(shape: Shape, x: number, y: number, z: number): Projection {
  let rows = projections.get(shape);
  if (!rows) projections.set(shape, rows = []);
  for (const row of rows) if (row.x === x && row.y === y && row.z === z) return row;
  const p = shape.positions.length ? shape.positions : released.get(shape);
  if (!p) throw new Error('Missing instance support after geometry release');
  let min = Infinity, max = -Infinity;
  for (let i = 0; i + 2 < p.length; i += 3) {
    const value = x * p[i] + y * p[i + 1] + z * p[i + 2];
    if (value < min) min = value;
    if (value > max) max = value;
  }
  // Bound memory independently of the number of distinct placements.
  if (rows.length === 12) rows.shift();
  const row = { x, y, z, min, max };
  rows.push(row);
  return row;
}

/** One row of the transformed local box attains its extrema by choosing
 * each endpoint according to the coefficient sign. */
function corner(x: number, y: number, z: number, lo: number[], hi: number[]): number {
  return x * (x < 0 ? hi[0] : lo[0]) + y * (y < 0 ? hi[1] : lo[1]) + z * (z < 0 ? hi[2] : lo[2]);
}

// Register ids during upload, but defer the point scan. The marker never
// escapes through a value read. In particular, picking and rectangle
// selection iterate the map directly, bypassing getEntityBoundingBox.
const pending: BoundingBox = { min: { x: Infinity, y: Infinity, z: Infinity }, max: { x: -Infinity, y: -Infinity, z: -Infinity } };

interface Instances {
  instancedEntityMap: Map<number, InstancedOccurrence[]>;
  instancedTemplateCpu: (InstancedTemplateCpu | undefined)[];
}

export class SceneBoundsMap extends Map<number, BoundingBox> {
  readonly #scene: Instances;
  #dirty = false;

  constructor(scene: Instances) {
    super();
    this.#scene = scene;
  }

  defer(id: number): boolean {
    const previous = super.get(id);
    if (previous) return previous === pending;
    super.set(id, pending);
    this.#dirty = true;
    return true;
  }

  override get(id: number): BoundingBox | undefined {
    const box = super.get(id);
    if (box !== pending) return box;
    // Replace in place to preserve iteration order. The occurrence list is
    // authoritative across keyed buffer growth, late shards and CPU release.
    const exact = { min: { ...pending.min }, max: { ...pending.max } };
    super.set(id, exact);
    for (const occ of this.#scene.instancedEntityMap.get(id) ?? []) {
      const cpu = this.#scene.instancedTemplateCpu[occ.templateIndex];
      if (cpu && Number.isFinite(cpu.localMin[0])) {
        instanceWorldBox(cpu, new DataView(cpu.instanceData), occ.byteOffset, cpu.canonicalAnchors, this, id);
      }
    }
    return exact;
  }

  #resolveAll(): void {
    if (!this.#dirty) return;
    for (const id of this.keys()) this.get(id);
    this.#dirty = false;
  }

  override values() { this.#resolveAll(); return super.values(); }
  override entries() { this.#resolveAll(); return super.entries(); }
  override [Symbol.iterator]() { return this.entries(); }
  override forEach(callback: (value: BoundingBox, key: number, map: Map<number, BoundingBox>) => void, thisArg?: unknown) {
    this.#resolveAll();
    super.forEach(callback, thisArg);
  }
}

/** The GPU pool only needs the conservative box. Entity consumers need the
 * actual point extrema, accumulated separately so migration cannot widen them. */
export function instanceWorldBox(
  shape: Shape, dv: DataView, matOffset: number, canonicalAnchors: Float64Array,
  boundingBoxes?: Map<number, BoundingBox>, eid?: number, upload = false,
): InstanceWorldAabb {
  const m0 = dv.getFloat32(matOffset, true), m1 = dv.getFloat32(matOffset + 4, true), m2 = dv.getFloat32(matOffset + 8, true);
  const m4 = dv.getFloat32(matOffset + 16, true), m5 = dv.getFloat32(matOffset + 20, true), m6 = dv.getFloat32(matOffset + 24, true);
  const m8 = dv.getFloat32(matOffset + 32, true), m9 = dv.getFloat32(matOffset + 36, true), m10 = dv.getFloat32(matOffset + 40, true);
  const anchor = (matOffset / INSTANCE_STRIDE_BYTES) * 3;
  const anchorX = canonicalAnchors[anchor]!, anchorY = canonicalAnchors[anchor + 1]!, anchorZ = canonicalAnchors[anchor + 2]!;
  const { localMin: lo, localMax: hi } = shape;
  const draw = {
    minX: corner(m0, m4, m8, lo, hi) + anchorX, maxX: corner(m0, m4, m8, hi, lo) + anchorX,
    minY: corner(m1, m5, m9, lo, hi) + anchorY, maxY: corner(m1, m5, m9, hi, lo) + anchorY,
    minZ: corner(m2, m6, m10, lo, hi) + anchorZ, maxZ: corner(m2, m6, m10, hi, lo) + anchorZ,
  };
  if (!boundingBoxes || eid === undefined) return draw;
  // Existing concrete boxes (including released flat pieces) must be
  // extended immediately. Never mark an id with no finite contribution.
  if (upload && boundingBoxes instanceof SceneBoundsMap &&
      Number.isFinite(draw.minX + draw.minY + draw.minZ + draw.maxX + draw.maxY + draw.maxZ) &&
      boundingBoxes.defer(eid)) return draw;
  const box = !shape.positions.length && released.get(shape) === boxOnly;
  const x = !box && needsProjection(m0, m4, m8) ? project(shape, m0, m4, m8) : null;
  const y = !box && needsProjection(m1, m5, m9) ? project(shape, m1, m5, m9) : null;
  const z = !box && needsProjection(m2, m6, m10) ? project(shape, m2, m6, m10) : null;
  const minX = x ? x.min + anchorX : draw.minX, maxX = x ? x.max + anchorX : draw.maxX;
  const minY = y ? y.min + anchorY : draw.minY, maxY = y ? y.max + anchorY : draw.maxY;
  const minZ = z ? z.min + anchorZ : draw.minZ, maxZ = z ? z.max + anchorZ : draw.maxZ;
  if (!(minX <= maxX && minY <= maxY && minZ <= maxZ) ||
      !Number.isFinite(minX + minY + minZ + maxX + maxY + maxZ)) return draw;
  const existing = boundingBoxes.get(eid);
  if (existing) {
    existing.min.x = Math.min(existing.min.x, minX); existing.min.y = Math.min(existing.min.y, minY); existing.min.z = Math.min(existing.min.z, minZ);
    existing.max.x = Math.max(existing.max.x, maxX); existing.max.y = Math.max(existing.max.y, maxY); existing.max.z = Math.max(existing.max.z, maxZ);
  } else boundingBoxes.set(eid, { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } });
  return draw;
}

/** Template-local AABB, used to derive per-occurrence world AABBs cheaply. */
export function templateLocalBox(positions: Float32Array): { min: [number, number, number]; max: [number, number, number] } {
  let lmnx = Infinity, lmny = Infinity, lmnz = Infinity;
  let lmxx = -Infinity, lmxy = -Infinity, lmxz = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < lmnx) lmnx = x; if (y < lmny) lmny = y; if (z < lmnz) lmnz = z;
    if (x > lmxx) lmxx = x; if (y > lmxy) lmxy = y; if (z > lmxz) lmxz = z;
  }
  return { min: [lmnx, lmny, lmnz], max: [lmxx, lmxy, lmxz] };
}
