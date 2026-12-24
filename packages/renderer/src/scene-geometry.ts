/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Geometry merge utilities extracted from Scene.
 *
 * Pure functions that take mesh data arrays and return merged buffers.
 * No dependency on Scene internal state or GPU device.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { compactBounds, type CompactRef } from '@ifc-lite/geometry/compact';
import { perfTally } from '@ifc-lite/load-trace';
import { BATCH_CONSTANTS } from './constants.js';
import type { BoundingBox } from './scene-raycaster.js';
import { worldBounds } from './scene-precision.js';
export { topologySafeBatchOrigin } from './scene-precision.js';

/** The subset of `MeshData` a world-space AABB needs. */
export interface AabbPiece {
  positions: Float32Array;
  origin?: [number, number, number];
  /** A compact piece (`MeshData.compact`): its box travels with its records. */
  compact?: CompactRef;
  entityIds?: Uint32Array;
}

/**
 * World-space AABB over an entity's mesh pieces, or `null` when they contain
 * no vertex a box can be built from (issue #2480).
 *
 * Three copies of this loop lived in `Scene` — `getEntityBoundingBox`,
 * `finishEphemeralStreaming` and `releaseGeometryData` — and all three seeded
 * `±Infinity` and returned whatever the seed was left as. That is the correct
 * identity value for a min/max *accumulation*, and `ModelBoundsTracker` still
 * uses it that way deliberately, but it is not a correct *answer*: a piece
 * with a zero-length positions array made `getEntityBoundingBox` compute — and
 * **cache** — `{ min: +Infinity, max: -Infinity }` for a real entity, which
 * then poisoned the entry for good even after the entity gained real geometry
 * (the cache has no invalidation tied to that).
 *
 * `null` is the answer the class already gives for "this entity has no
 * geometry", and `Scene.getBounds()` — the sibling accumulation over the very
 * same `meshDataMap` — has always screened each vertex with `Number.isFinite`
 * and returned `null` when none survived. This brings the per-entity path in
 * line with the whole-scene one rather than inventing a new contract.
 *
 * Non-finite vertices are skipped rather than poisoning the box, for the same
 * reason: #1645 records NaN placement matrices as a real input class, and one
 * infinite coordinate would otherwise widen the entity's box to infinity and
 * hand that to the camera, raycaster and clash consumers alike.
 */
export function worldAabbFromPieces(pieces: readonly AabbPiece[] | undefined, entityId?: number): BoundingBox | null {
  if (!pieces || pieces.length === 0) return null;
  const box = emptyBox();
  foldPieces(pieces, box, entityId);
  return boxOrNull(box);
}

/** `worldAabbFromPieces` over every entity's pieces at once: the whole scene's box (`Scene.getBounds`). */
export function worldAabbOfPieceLists(lists: Iterable<readonly AabbPiece[]>): BoundingBox | null {
  const box = emptyBox();
  for (const pieces of lists) foldPieces(pieces, box);
  return boxOrNull(box);
}

/** The union of `boxes`, or `null` when there is none. */
export function unionOfBoxes(boxes: Iterable<BoundingBox>): BoundingBox | null {
  const box = emptyBox();
  for (const b of boxes) {
    if (b.min.x < box[0]) box[0] = b.min.x;
    if (b.min.y < box[1]) box[1] = b.min.y;
    if (b.min.z < box[2]) box[2] = b.min.z;
    if (b.max.x > box[3]) box[3] = b.max.x;
    if (b.max.y > box[4]) box[4] = b.max.y;
    if (b.max.z > box[5]) box[5] = b.max.z;
  }
  return boxOrNull(box);
}

/** `[minx, miny, minz, maxx, maxy, maxz]`, seeded so any finite point replaces it. */
function emptyBox(): number[] {
  return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
}

function boxOrNull(box: readonly number[]): BoundingBox | null {
  if (!(box[0] <= box[3])) return null;
  return { min: { x: box[0], y: box[1], z: box[2] }, max: { x: box[3], y: box[4], z: box[5] } };
}

function foldPieces(pieces: readonly AabbPiece[], box: number[], entityId?: number): void {
  for (const piece of pieces) {
    const ids = entityId !== undefined && piece.entityIds?.length ? piece.entityIds : undefined;
    if (piece.compact && !ids) {
      // A compact piece's box came with its records; reading `positions` would decode it.
      const b = compactBounds(piece.compact);
      if (!(b[0] <= b[3])) continue;
      for (let axis = 0; axis < 3; axis++) {
        if (b[axis] < box[axis]) box[axis] = b[axis];
        if (b[axis + 3] > box[axis + 3]) box[axis + 3] = b[axis + 3];
      }
      continue;
    }
    const positions = piece.positions;
    // world = origin + position (per-element local frame); origin absent for legacy absolute meshes.
    const ox = piece.origin ? piece.origin[0] : 0, oy = piece.origin ? piece.origin[1] : 0, oz = piece.origin ? piece.origin[2] : 0;
    for (let i = 0, v = 0; i + 2 < positions.length; i += 3, v++) {
      if (ids && ids[v] !== entityId) continue;
      const x = positions[i] + ox;
      const y = positions[i + 1] + oy;
      const z = positions[i + 2] + oz;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      if (x < box[0]) box[0] = x;
      if (y < box[1]) box[1] = y;
      if (z < box[2]) box[2] = z;
      if (x > box[3]) box[3] = x;
      if (y > box[4]) box[4] = y;
      if (z > box[5]) box[5] = z;
    }
  }
}

const MAX_ENCODED_ENTITY_ID = 0xFFFFFF;
let warnedEntityIdRange = false;

/**
 * Per-vertex z-nudge salt.
 *
 * The anti-z-fight depth nudge in `main.wgsl.ts` must produce the SAME depth for
 * a given surface in every draw of it: its batch, a partial sub-batch drawn
 * instead of it, and the selection highlight (`greater-equal`) drawn over it.
 * (It was introduced for the equal-depth colour-overlay pass, retired in #6076.)
 *
 * Material-layer slices share their parent's expressId, so the nudge can't
 * separate their coincident coplanar caps from the id alone — it needs the
 * material colour. We bake an 8-bit hash of `MeshData.color` into the HIGH 8
 * bits of the per-vertex entityId lane (the low 24 bits stay the picking id;
 * `encodeId24` masks the salt off). Because the salt comes from the geometry's
 * OWN colour — not the per-draw `baseColor` uniform — every redraw computes an
 * identical nudge, while distinct layers still separate.
 *
 * Returns a byte in [0,255]. Stamp it as `(id & 0x00FFFFFF) | (salt << 24)`.
 */
export function colorSaltByte(color?: readonly number[] | null): number {
  if (!color) return 0;
  const r = (Math.round((color[0] ?? 0) * 255) & 0xFF) >>> 0;
  const g = (Math.round((color[1] ?? 0) * 255) & 0xFF) >>> 0;
  const b = (Math.round((color[2] ?? 0) * 255) & 0xFF) >>> 0;
  // Same Knuth-style mix #1160 used (folded to 8 bits — the zHash is `& 255`
  // anyway, so a byte carries all the entropy that survives downstream).
  const h = (Math.imul(r, 73856093) ^ Math.imul(g, 19349663) ^ Math.imul(b, 83492791)) >>> 0;
  return h & 0xFF;
}

/** Stamp the colour salt into the high 8 bits, picking id into the low 24. */
export function packEntityLane(rawId: number, saltByte: number): number {
  return (((rawId >>> 0) & 0x00FFFFFF) | ((saltByte & 0xFF) << 24)) >>> 0;
}

/**
 * Release every GPU buffer a batch (or sub-batch clone) owns.
 *
 * Lives here rather than in `scene.ts` so the partial sub-batch cache can free
 * clones without importing back into the Scene that owns it. Structurally
 * typed on the buffer fields, so it serves `BatchedMesh`, individual `Mesh`
 * and the sub-batch clones alike.
 */
export function destroyGpuResources(
  m: { vertexBuffer: GPUBuffer; indexBuffer: GPUBuffer; uniformBuffer?: GPUBuffer; uniformSlot?: { release(): void }; lod1IndexBuffer?: GPUBuffer; lod1VertexBuffer?: GPUBuffer },
): void {
  m.vertexBuffer.destroy();
  m.indexBuffer.destroy();
  if (m.uniformBuffer) m.uniformBuffer.destroy();
  m.uniformSlot?.release();
  if (m.lod1IndexBuffer) m.lod1IndexBuffer.destroy();
  if (m.lod1VertexBuffer) m.lod1VertexBuffer.destroy(); // compact pages only
}

/**
 * The entity lane every vertex of `mesh` carries (unless it has per-vertex
 * `entityIds`): its id, masked to the seam-ID range, and the high-8-bit
 * material-colour salt (identical nudge in every redraw; see colorSaltByte()).
 */
export function entityLaneOf(mesh: MeshData): { entityId: number; saltByte: number } {
  let entityId = mesh.expressId >>> 0;
  if (!mesh.entityIds && entityId > MAX_ENCODED_ENTITY_ID) {
    if (!warnedEntityIdRange) {
      warnedEntityIdRange = true;
      console.warn('[Renderer] expressId exceeds 24-bit seam-ID encoding range; seam lines may collide.');
    }
    entityId = entityId & MAX_ENCODED_ENTITY_ID;
  }
  return { entityId, saltByte: colorSaltByte(mesh.color) };
}

/** `mesh.origin - origin`: the f64 shift that takes `mesh`'s local positions into the batch frame `origin`. */
export function frameShift(mesh: MeshData, origin: readonly [number, number, number]): [number, number, number] {
  const o = mesh.origin ?? [0, 0, 0];
  return [o[0] - origin[0], o[1] - origin[1], o[2] - origin[2]];
}

/**
 * Write `mesh`'s vertices as merged batch records (position relative to
 * `origin`, normal, entity lane: 7 floats each) at record `vertexBase`.
 * Returns the vertex count. The one writer of the batch layout: `mergeGeometry`
 * and the stream assembly's LOD input (scene-stream-assembly.ts) share it.
 */
export function writeMergedRecords(
  mesh: MeshData,
  origin: readonly [number, number, number],
  vertexData: Float32Array,
  vertexDataU32: Uint32Array,
  vertexBase: number,
): number {
  const positions = mesh.positions;
  const normals = mesh.normals;
  const vertexCount = positions.length / 3;
  // Shift this mesh into the batch-local frame: stored = world - origin
  // = (mesh.origin - origin) + localPosition. f64 fold, f32 store.
  const [dox, doy, doz] = frameShift(mesh, origin);
  let outIdx = vertexBase * 7;
  const perVertexEntityIds = mesh.entityIds; // color-merged batches
  const { entityId, saltByte } = entityLaneOf(mesh);
  const hasNormals = normals.length > 0;
  for (let i = 0; i < vertexCount; i++) {
    const srcIdx = i * 3;
    vertexData[outIdx++] = positions[srcIdx] + dox;
    vertexData[outIdx++] = positions[srcIdx + 1] + doy;
    vertexData[outIdx++] = positions[srcIdx + 2] + doz;
    vertexData[outIdx++] = hasNormals ? normals[srcIdx] : 0;
    vertexData[outIdx++] = hasNormals ? normals[srcIdx + 1] : 0;
    vertexData[outIdx++] = hasNormals ? normals[srcIdx + 2] : 0;
    vertexDataU32[outIdx++] = packEntityLane(perVertexEntityIds ? perVertexEntityIds[i] : entityId, saltByte);
  }
  return vertexCount;
}

/**
 * Merge multiple mesh geometries into single interleaved vertex/index buffers.
 *
 * Layout per vertex: position (3f) + normal (3f) + entityId (1u32) = 7 × 4 bytes.
 * Bounds are tracked during the merge pass to avoid a second iteration.
 */
export function mergeGeometry(
  meshDataArray: MeshData[],
  // A SHARED scene origin used by EVERY batch. Passing the same origin to all
  // batches is what kills inter-batch seam z-fighting: a world point shared by
  // two abutting elements in different colour batches relativizes to the SAME
  // f32 value (stored = world - sharedOrigin) and draws with the SAME model
  // matrix (translate(sharedOrigin)), so the two surfaces land bit-coincident
  // instead of diverging by a few f32 ULP. When omitted (first batch / legacy),
  // the batch's own world bbox centre is used and returned so the caller can
  // pin it as the shared origin for all subsequent batches.
  forcedOrigin?: [number, number, number],
): {
  vertexData: Float32Array;
  indices: Uint32Array;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  /** The local-frame origin actually used (forcedOrigin, or this batch's world
   *  bbox centre). Stored positions are RELATIVE to it; the renderer draws with
   *  model = translate(origin) so f32 vertex coords stay small. */
  origin: [number, number, number];
} {
  let totalVertices = 0;
  let totalIndices = 0;

  // Calculate total sizes
  for (const mesh of meshDataArray) {
    totalVertices += mesh.positions.length / 3;
    totalIndices += mesh.indices.length;
  }
  perfTally('render.mergeGeometry', totalVertices, 'vertices'); // #6957

  // Create merged buffers
  const vertexBufferRaw = new ArrayBuffer(totalVertices * 7 * 4);
  const vertexData = new Float32Array(vertexBufferRaw); // position + normal
  const vertexDataU32 = new Uint32Array(vertexBufferRaw); // entityId lane
  const indices = new Uint32Array(totalIndices);

  // Pre-pass: WORLD bounding box of the batch (world = mesh.origin + position).
  // batchOrigin = bbox centre; storing vertices relative to it keeps the f32
  // magnitudes small (≈ half the batch's spatial spread) regardless of the
  // model's world placement — which is what prevents f32 fan collapse. A mesh
  // without an origin contributes its absolute positions (legacy no-op shift).
  const { minX, minY, minZ, maxX, maxY, maxZ } = worldBounds(meshDataArray);
  // Prefer the caller's shared scene origin (consistent across all batches → no
  // seam z-fight); fall back to this batch's own world bbox centre.
  const batchOrigin: [number, number, number] = forcedOrigin
    ?? (Number.isFinite(minX)
      ? [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2]
      : [0, 0, 0]);

  let indexOffset = 0;
  let vertexBase = 0;

  for (const mesh of meshDataArray) {
    const vertexCount = writeMergedRecords(mesh, batchOrigin, vertexData, vertexDataU32, vertexBase);

    // Copy indices with vertex base offset
    const meshIndices = mesh.indices;
    const indexCount = meshIndices.length;
    for (let i = 0; i < indexCount; i++) {
      indices[indexOffset + i] = meshIndices[i] + vertexBase;
    }

    vertexBase += vertexCount;
    indexOffset += indexCount;
  }

  return {
    vertexData,
    indices,
    // WORLD-space bounds (from the pre-pass) so raycast/fit/section stay world.
    bounds: {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    },
    origin: batchOrigin,
  };
}

/**
 * Split a meshDataArray into chunks where each chunk's largest buffer
 * (vertex or index) stays within maxBufferSize.
 *
 * Each mesh is kept intact — we never split a single element's geometry.
 * If a single mesh exceeds the limit on its own it is placed in a solo chunk
 * (WebGPU will clamp or error, but we don't silently drop geometry).
 */
export function splitMeshDataForBufferLimit(meshDataArray: MeshData[], maxBufferSize: number): MeshData[][] {
  // Fast path: estimate total size — if it fits, no splitting needed
  let totalVertexBytes = 0;
  let totalIndexBytes = 0;
  for (const mesh of meshDataArray) {
    totalVertexBytes += (mesh.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
    totalIndexBytes += mesh.indices.length * BATCH_CONSTANTS.BYTES_PER_INDEX;
  }
  if (totalVertexBytes <= maxBufferSize && totalIndexBytes <= maxBufferSize) {
    return [meshDataArray];
  }

  // Slow path: partition into chunks
  const chunks: MeshData[][] = [];
  let currentChunk: MeshData[] = [];
  let currentVertexBytes = 0;
  let currentIndexBytes = 0;

  for (const mesh of meshDataArray) {
    const meshVertexBytes = (mesh.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
    const meshIndexBytes = mesh.indices.length * BATCH_CONSTANTS.BYTES_PER_INDEX;

    // Would adding this mesh exceed the limit? Start a new chunk.
    // (Skip check when chunk is empty — a single mesh must always be included.)
    if (
      currentChunk.length > 0 &&
      (currentVertexBytes + meshVertexBytes > maxBufferSize ||
       currentIndexBytes + meshIndexBytes > maxBufferSize)
    ) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentVertexBytes = 0;
      currentIndexBytes = 0;
    }

    currentChunk.push(mesh);
    currentVertexBytes += meshVertexBytes;
    currentIndexBytes += meshIndexBytes;
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return chunks;
}

/** Never cache an empty sentinel: a later streaming fragment may add vertices.
 *  When `unfolded` names `id`, fold `pieces` into `cache.get(id)` once and clear it (#15027). */
export function cachedWorldAabb(
  id: number, pieces: readonly AabbPiece[] | undefined, cache: Map<number, BoundingBox>, unfolded?: Set<number>,
): BoundingBox | null {
  const cached = cache.get(id);
  const needsFlat = unfolded !== undefined && unfolded.size > 0 && unfolded.has(id);
  if (cached && !needsFlat) return cached;
  const flat = worldAabbFromPieces(pieces, id);
  if (needsFlat) unfolded.delete(id);
  if (cached && flat) {
    const merged: BoundingBox = {
      min: { x: Math.min(cached.min.x, flat.min.x), y: Math.min(cached.min.y, flat.min.y), z: Math.min(cached.min.z, flat.min.z) },
      max: { x: Math.max(cached.max.x, flat.max.x), y: Math.max(cached.max.y, flat.max.y), z: Math.max(cached.max.z, flat.max.z) },
    };
    cache.set(id, merged);
    return merged;
  }
  const box = cached ?? flat;
  if (box) cache.set(id, box);
  return box;
}
