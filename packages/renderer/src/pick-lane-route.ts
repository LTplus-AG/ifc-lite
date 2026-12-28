/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The batch pick route (#10264 S1), the scene half: which drawables a GPU pick
 * must draw whole, whether it can draw all of them, and how an entity sample
 * becomes a full `PickResult`.
 *
 * It replaces the CPU raycast for models over the pick-mesh budget. The GPU
 * pass only knows the entity, so on a model that keeps its CPU geometry the
 * picked entity is raycast on the CPU again, alone, for its model index and
 * representation item: one entity's triangles instead of the whole scene's.
 */

import type { BatchedMesh, Mesh, Vec3 } from './types.js';
import type { PickClipState, PickOptions } from './pick-types.js';
import { reportableItemId, type PickResult } from './pick-resolve.js';
import type { Scene } from './scene.js';
import type { LanePickDraw } from './lane-pick-pass.js';
import { batchEntityIdAnchor } from './entity-color-table.js';
import { isEntityVisible } from './entity-visibility.js';
import { prepareRayDirInv, raycastTriangles, type RaycastHit } from './scene-raycaster.js';

/** A lane sample keeps the low 30 bits of the id (bit 30 is the entity-sample marker). */
const LANE_SAMPLE_ID_LIMIT = 0x40000000;
/** Ids under one anchor span 2^24 (`entityIdAnchor`). */
const LANE_PAGE_SPAN = 0x01000000;

export type LaneDrawScene = Pick<Scene, 'getBatchedMeshes' | 'getTexturedMeshes' | 'hasPendingBatches' | 'isFinalizeInProgress'>;
export type LaneRouteScene = LaneDrawScene & Pick<Scene,
  | 'getMeshes' | 'getMeshDataPieceList' | 'isInstancedEntity' | 'getInstancedMeshDataPieces'
  | 'getEntityBoundingBox' | 'getInstancedEntityBounds'>
  & Partial<Pick<Scene, 'getVisibleInstancedMeshDataPieces' | 'getGpuEntityModelMatches' | 'isGpuTessellatedBatch'>>;

export interface Ray { origin: Vec3; direction: Vec3 }

/**
 * Whether the infinite line through `ray` meets `box` grown by a margin. A
 * line, not a half-line: the rasteriser draws whatever lies between the clip
 * planes, which an orthographic ray origin need not be in front of. The
 * margin covers f32 rasterisation at the box faces and is generous on purpose:
 * drawing an extra batch costs a draw, missing one would lose a hit.
 */
export function lineMeetsBox(ray: Ray, box: { min: readonly number[]; max: readonly number[] }): boolean {
  const o = [ray.origin.x, ray.origin.y, ray.origin.z];
  const d = [ray.direction.x, ray.direction.y, ray.direction.z];
  let lo = -Infinity;
  let hi = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const min = box.min[axis]!;
    const max = box.max[axis]!;
    const pad = 1e-3 + 1e-6 * Math.max(Math.abs(min), Math.abs(max));
    const a = min - pad - o[axis]!;
    const b = max + pad - o[axis]!;
    if (d[axis] === 0) {
      if (a > 0 || b < 0) return false;
      continue;
    }
    const t0 = a / d[axis]!;
    const t1 = b / d[axis]!;
    lo = Math.max(lo, Math.min(t0, t1));
    hi = Math.min(hi, Math.max(t0, t1));
    if (lo > hi) return false;
  }
  return true;
}

function batchDraw(batch: BatchedMesh): LanePickDraw | null {
  const anchor = batchEntityIdAnchor(batch);
  if (anchor === null || anchor + LANE_PAGE_SPAN > LANE_SAMPLE_ID_LIMIT) return null;
  return {
    layout: batch.quantized ? 'quantized' : 'flat',
    vertexBuffer: batch.vertexBuffer,
    indexBuffer: batch.indexBuffer,
    ...(batch.indexFormat ? { indexFormat: batch.indexFormat } : {}),
    indexCount: batch.indexCount,
    origin: batch.origin ?? [0, 0, 0],
    anchor,
    ...(batch.quantized ? { quantized: batch.quantized } : {}),
  };
}

/**
 * Every colour batch and textured mesh a pick along `ray` can hit (all of them
 * for a marquee, `ray` null), or `null` when the GPU cannot answer for all of
 * them right now and the caller must take the CPU route instead:
 * - batches are pending a rebuild or finalize is regrouping them, so the set
 *   on the GPU is not the scene's geometry;
 * - a batch the ray meets is evicted from the GPU (its buffers are destroyed);
 * - a batch's ids cannot be resolved from its lane or do not fit the sample.
 * Partial answers are never returned: a missing batch would silently lose its
 * elements from the pick.
 */
export function collectLaneDraws(scene: LaneDrawScene, ray: Ray | null): LanePickDraw[] | null {
  if (scene.hasPendingBatches() || scene.isFinalizeInProgress()) return null;
  const draws: LanePickDraw[] = [];
  for (const batch of scene.getBatchedMeshes()) {
    if (ray && batch.bounds && !lineMeetsBox(ray, batch.bounds)) continue;
    if (batch.gpuResident === false) return null;
    const draw = batchDraw(batch);
    if (!draw) return null;
    draws.push(draw);
  }
  for (const textured of scene.getTexturedMeshes()) {
    if (ray && textured.bounds && !lineMeetsBox(ray, textured.bounds)) continue;
    if (!Number.isInteger(textured.expressId) || textured.expressId < 0 || textured.expressId >= LANE_SAMPLE_ID_LIMIT) return null;
    draws.push({
      layout: 'textured',
      vertexBuffer: textured.vertexBuffer,
      indexBuffer: textured.indexBuffer,
      indexCount: textured.indexCount,
      origin: textured.origin,
      anchor: textured.expressId,
    });
  }
  return draws;
}

/**
 * Individual meshes the batch route still draws through the flat pick pipeline:
 * the ones that ARE scene geometry (`Renderer.addMesh`). Hydrated pick and
 * highlight copies duplicate batch geometry and are left out.
 */
export function laneRouteMeshes(scene: Pick<Scene, 'getMeshes'>, options?: PickOptions): Mesh[] {
  return scene.getMeshes().filter((mesh) => !mesh.hydrated && !mesh.mergedSelection
    && isEntityVisible(mesh.expressId, options?.hiddenIds, options?.isolatedIds));
}

/**
 * Whether the CPU raycast has exact triangles for everything mesh-like the
 * scene draws, given that the scene as a whole keeps its CPU geometry. Released
 * instances, buckets moved to disk and `Renderer.addMesh` geometry have none.
 */
export function cpuRaycastCoversMeshes(
  scene: Pick<Scene, 'getMeshes'> & Partial<Pick<Scene, 'getReleasedInstanceModelIndices' | 'coldBuckets'>>,
  options?: PickOptions,
): boolean {
  return !scene.getReleasedInstanceModelIndices?.().length && !scene.coldBuckets?.size
    && laneRouteMeshes(scene, options).length === 0;
}

/** The one model index every entry names, or undefined when none or several. */
function soleModelIndex(indices: Iterable<number | undefined>): number | undefined {
  let found: number | undefined;
  let seen = false;
  for (const index of indices) {
    if (seen && index !== found) return undefined;
    found = index;
    seen = true;
  }
  return found;
}

/**
 * Complete an entity sample (a batch lane or an instanced occurrence). The
 * GPU found `hit.expressId` as the nearest visible surface at the pick texel;
 * the CPU raycast along the same texel-centre ray, over that entity's pieces
 * only, says which piece: its model index and representation item, through the
 * same `reportableItemId` rule the full CPU route applies. The reported world
 * point stays the GPU's (reverse-Z depth under the immutable RTE snapshot).
 *
 * When the narrow raycast misses (a silhouette texel the f32 CPU test rounds
 * the other way), the entity's pieces still name the model and, if they all
 * agree, the item. A scene whose CPU geometry was released reports the entity
 * and its model only: the item needs the pieces.
 */
function pointNearBox(p: Vec3, box: { min: readonly number[]; max: readonly number[] }): boolean {
  const c = [p.x, p.y, p.z];
  for (let a = 0; a < 3; a++) {
    const min = box.min[a]!, max = box.max[a]!;
    const pad = 1e-3 + 1e-6 * Math.max(Math.abs(min), Math.abs(max));
    if (c[a]! < min - pad || c[a]! > max + pad) return false;
  }
  return true;
}

/** Exact squared distance from point `p` to triangle `(a, b, c)` (Ericson, RTCD §5.1.5). */
function pointToTriangleDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 > d3 ? d1 / (d1 - d3) : 0;
    const dx = px - (ax + v * abx), dy = py - (ay + v * aby), dz = pz - (az + v * abz);
    return dx * dx + dy * dy + dz * dz;
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 > d6 ? d2 / (d2 - d6) : 0;
    const dx = px - (ax + w * acx), dy = py - (ay + w * acy), dz = pz - (az + w * acz);
    return dx * dx + dy * dy + dz * dz;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 >= d3 && d5 >= d6) {
    const den = (d4 - d3) + (d5 - d6);
    const w = den > 0 ? (d4 - d3) / den : 0;
    const dx = px - (bx + w * (cx - bx)), dy = py - (by + w * (cy - by)), dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }
  const sum = va + vb + vc;
  if (!(sum > 0)) return apx * apx + apy * apy + apz * apz;
  const v = vb / sum, w = vc / sum;
  const dx = px - (ax + abx * v + acx * w), dy = py - (ay + aby * v + acy * w), dz = pz - (az + abz * v + acz * w);
  return dx * dx + dy * dy + dz * dz;
}

function pieceMatchesSurface(
  piece: { positions: Float32Array; indices: Uint32Array; entityIds?: Uint32Array; origin?: readonly [number, number, number] },
  id: number,
  worldXYZ: Vec3 | undefined,
  matchBox: (box: { min: readonly number[]; max: readonly number[] }) => boolean,
): boolean {
  const pos = piece.positions, idx = piece.indices, eids = piece.entityIds;
  const ox = piece.origin ? piece.origin[0] : 0, oy = piece.origin ? piece.origin[1] : 0, oz = piece.origin ? piece.origin[2] : 0;
  const pad = worldXYZ ? 1e-3 + 1e-6 * Math.max(Math.abs(worldXYZ.x), Math.abs(worldXYZ.y), Math.abs(worldXYZ.z)) : 0;
  const padSq = pad * pad;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const i0 = idx[t]!, i1 = idx[t + 1]!, i2 = idx[t + 2]!;
    if (eids && eids[i0] !== id) continue;
    if (i0 === i1 || i1 === i2 || i0 === i2) continue;
    const o0 = i0 * 3, o1 = i1 * 3, o2 = i2 * 3;
    const ax = pos[o0]! + ox, ay = pos[o0 + 1]! + oy, az = pos[o0 + 2]! + oz;
    const bx = pos[o1]! + ox, by = pos[o1 + 1]! + oy, bz = pos[o1 + 2]! + oz;
    const cx = pos[o2]! + ox, cy = pos[o2 + 1]! + oy, cz = pos[o2 + 2]! + oz;
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    const nSq = nx * nx + ny * ny + nz * nz;
    if (!(nSq > 1e-24) || !Number.isFinite(nSq)) continue;
    const triBox = {
      min: [Math.min(ax, bx, cx), Math.min(ay, by, cy), Math.min(az, bz, cz)],
      max: [Math.max(ax, bx, cx), Math.max(ay, by, cy), Math.max(az, bz, cz)],
    };
    if (!matchBox(triBox)) continue;
    if (!worldXYZ) return true;
    if (pointToTriangleDistSq(worldXYZ.x, worldXYZ.y, worldXYZ.z, ax, ay, az, bx, by, bz, cx, cy, cz) <= padSq) return true;
  }
  return false;
}

export function refineLaneHit(
  scene: LaneRouteScene,
  hit: PickResult,
  ray: Ray,
  options: PickOptions | undefined,
  clip: PickClipState | null | undefined,
): PickResult {
  const id = hit.expressId;
  const matchBox = (box: { min: readonly number[]; max: readonly number[] }) =>
    hit.worldXYZ ? pointNearBox(hit.worldXYZ, box) : lineMeetsBox(ray, box);
  const flat = scene.getMeshDataPieceList(id) ?? [];
  const instanced = scene.isInstancedEntity(id)
    ? ((scene.getVisibleInstancedMeshDataPieces ? scene.getVisibleInstancedMeshDataPieces(id) : scene.getInstancedMeshDataPieces(id)) ?? [])
    : [];
  if (flat.length === 0 && instanced.length === 0) {
    const matchedModels: (number | undefined)[] = [...(scene.getGpuEntityModelMatches?.(id, matchBox) ?? [])];
    for (const batch of scene.getBatchedMeshes()) {
      if (scene.isGpuTessellatedBatch?.(batch)) continue;
      if (batch.bounds && !matchBox(batch.bounds)) continue;
      batch.expressIds.forEach((entry, i) => { if (entry === id) matchedModels.push(batch.modelIndices?.[i]); });
      if (batch.laneIds?.includes(id)) matchedModels.push(soleModelIndex(batch.modelIndices ?? []));
    }
    for (const mesh of scene.getTexturedMeshes()) {
      if (mesh.expressId === id && (!mesh.bounds || matchBox(mesh.bounds))) matchedModels.push(mesh.modelIndex);
    }
    if (matchedModels.length > 0) {
      const modelIndex = soleModelIndex(matchedModels);
      return modelIndex === undefined ? hit : { ...hit, modelIndex };
    }
    const allModels: (number | undefined)[] = [];
    for (const batch of scene.getBatchedMeshes()) {
      batch.expressIds.forEach((entry, i) => { if (entry === id) allModels.push(batch.modelIndices?.[i]); });
      if (batch.laneIds?.includes(id)) allModels.push(soleModelIndex(batch.modelIndices ?? []));
    }
    for (const mesh of scene.getTexturedMeshes()) {
      if (mesh.expressId === id) allModels.push(mesh.modelIndex);
    }
    const modelIndex = soleModelIndex(allModels);
    return modelIndex === undefined ? hit : { ...hit, modelIndex };
  }
  const { rayDirInv, rayDirSign } = prepareRayDirInv(ray.direction);
  const cast = (pieces: typeof flat, bounds: (key: number) => ReturnType<Scene['getEntityBoundingBox']>): RaycastHit | null =>
    pieces.length === 0 ? null : raycastTriangles(
      ray.origin, ray.direction, rayDirInv, rayDirSign, new Map([[id, [...pieces]]]), bounds,
      options?.hiddenIds, options?.isolatedIds, clip,
    );
  const flatHit = cast(flat, (key) => scene.getEntityBoundingBox(key));
  const instancedHit = cast(instanced, (key) => scene.getInstancedEntityBounds(key));
  const cpu = flatHit && instancedHit ? (instancedHit.distance < flatHit.distance ? instancedHit : flatHit) : flatHit ?? instancedHit;
  const gpuModels = scene.getGpuEntityModelMatches?.(id, matchBox) ?? [];
  if (cpu && gpuModels.length === 0) {
    return {
      expressId: id,
      ...(cpu.modelIndex !== undefined ? { modelIndex: cpu.modelIndex } : {}),
      ...(hit.worldXYZ ? { worldXYZ: hit.worldXYZ } : {}),
      ...(cpu.geometryItemId !== undefined ? { geometryItemId: cpu.geometryItemId } : {}),
    };
  }
  const pieces = [...flat, ...instanced];
  if (gpuModels.length > 0) {
    const matchingPieces = pieces.filter((piece) => pieceMatchesSurface(piece, id, hit.worldXYZ, matchBox));
    const allModels = [...gpuModels, ...matchingPieces.map((piece) => piece.modelIndex)];
    const modelIndex = soleModelIndex(allModels);
    const cpuMatchesHit = (hitPoint: Vec3, cpuHit: RaycastHit): boolean => {
      const cx = ray.origin.x + cpuHit.distance * ray.direction.x;
      const cy = ray.origin.y + cpuHit.distance * ray.direction.y;
      const cz = ray.origin.z + cpuHit.distance * ray.direction.z;
      const tol = 1e-3 + 1e-4 * Math.abs(cpuHit.distance) + 1e-6 * Math.max(Math.abs(hitPoint.x), Math.abs(hitPoint.y), Math.abs(hitPoint.z));
      return Math.hypot(cx - hitPoint.x, cy - hitPoint.y, cz - hitPoint.z) <= tol;
    };
    const keepCpuItem = cpu !== null && hit.worldXYZ !== undefined && cpu.geometryItemId !== undefined
      && allModels.every((m) => m === cpu.modelIndex) && cpuMatchesHit(hit.worldXYZ, cpu);
    return {
      expressId: id,
      ...(modelIndex !== undefined ? { modelIndex } : {}),
      ...(hit.worldXYZ ? { worldXYZ: hit.worldXYZ } : {}),
      ...(keepCpuItem ? { geometryItemId: cpu.geometryItemId } : {}),
    };
  }
  const modelIndex = soleModelIndex(pieces.map((piece) => piece.modelIndex));
  const items = new Set(pieces.map((piece) => reportableItemId(piece, id)));
  const item = items.size === 1 ? reportableItemId(pieces[0]!, id) : undefined;
  return {
    expressId: id,
    ...(modelIndex !== undefined ? { modelIndex } : {}),
    ...(hit.worldXYZ ? { worldXYZ: hit.worldXYZ } : {}),
    ...(item !== undefined ? { geometryItemId: item } : {}),
  };
}
