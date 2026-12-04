/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { renderableCoordinates } from './renderable-coordinates.js';
import type { MeshData } from '@ifc-lite/geometry';
import { compactMeshBounds } from '@ifc-lite/geometry/compact';

export function worldBounds(meshes: readonly MeshData[]): {
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
} {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const mesh of meshes) {
    const p = mesh.positions;
    const ox = mesh.origin?.[0] ?? 0;
    const oy = mesh.origin?.[1] ?? 0;
    const oz = mesh.origin?.[2] ?? 0;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i] + ox, y = p[i + 1] + oy, z = p[i + 2] + oz;
      if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
    }
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

/**
 * The lattice an automatic batch frame snaps to: the coarsest step compact
 * records use (level 9, `compact-store.ts`), a multiple of the quantized
 * batch step 2^-10 (`quantize.ts`). A quantized batch puts its vertices on
 * nodes `origin + k * 2^-10`; with the origin on this lattice those are the
 * absolute nodes the wasm compact encoder writes, so a mesh lands on the same
 * node whether it is drawn from a bucket or from a compact page.
 */
export const BATCH_ORIGIN_STEP = 2 ** -9;

/** `v` rounded to the `BATCH_ORIGIN_STEP` lattice. */
const snap = (v: number): number => Math.round(v / BATCH_ORIGIN_STEP) * BATCH_ORIGIN_STEP;

/**
 * A model's own frame (its RTC frame; the Scene adds the model's translation), and how far from it a mesh
 * may lie for its first batch to take it as the model's shared frame. Within 1,024 m f32 spacing is at most
 * 2^-13 m (0.12 mm). Without it the shared frame was the box centre of whichever mesh reached a batch first,
 * which the worker pool's completion order decides, so frame-sensitive views (section cuts through
 * coincident faces) changed between loads of one file (#11907: Holter 0.41% between two flag-off loads).
 */
export const MODEL_FRAME: readonly [number, number, number] = [0, 0, 0];
export const MODEL_FRAME_REACH = 1024;

/**
 * Per mesh, its last verdict and what it was judged on (the frame, the mesh origin and its geometry: a
 * federation RTC rebase rewrites `origin` in place and uploads the same objects again). Before a model's
 * first batch the same mesh is asked several times.
 */
interface NearVerdict { frame: readonly [number, number, number]; origin: readonly number[]; geometry: object; near: boolean }
const nearVerdicts = new WeakMap<MeshData, NearVerdict>();

/** Whether every vertex of `meshes` (f64 `origin + position`) lies within `MODEL_FRAME_REACH` of `frame` on each axis. */
export function meshesNearFrame(meshes: readonly MeshData[], frame: readonly [number, number, number]): boolean {
  for (const mesh of meshes) {
    const origin = [mesh.origin?.[0] ?? 0, mesh.origin?.[1] ?? 0, mesh.origin?.[2] ?? 0];
    const geometry: object = mesh.compact ?? mesh.positions; // a compact shell's row, never its decode
    const seen = nearVerdicts.get(mesh);
    const same = seen !== undefined && seen.geometry === geometry && [0, 1, 2].every((axis) => seen.frame[axis] === frame[axis] && seen.origin[axis] === origin[axis]);
    const near = same ? seen.near : meshNearFrame(mesh, frame);
    if (!same) nearVerdicts.set(mesh, { frame: [frame[0], frame[1], frame[2]], origin, geometry, near });
    if (!near) return false;
  }
  return meshes.length > 0;
}

function meshNearFrame(mesh: MeshData, frame: readonly [number, number, number]): boolean {
  const box = compactMeshBounds(mesh); // a compact mesh: its row box, without decoding it
  if (box) return box.every((v, i) => Math.abs(v - frame[i % 3]) <= MODEL_FRAME_REACH);
  const p = mesh.positions, o = [0, 1, 2].map((axis) => (mesh.origin?.[axis] ?? 0) - frame[axis]);
  for (let i = 0; i < p.length; i++) if (!(Math.abs(p[i] + o[i % 3]) <= MODEL_FRAME_REACH)) return false; // one pass over the positions
  return true;
}

/** World-space bbox centre selected by the automatic batch-frame path, on the `BATCH_ORIGIN_STEP` lattice. */
export function automaticBatchOrigin(meshes: readonly MeshData[]): [number, number, number] {
  const { minX, minY, minZ, maxX, maxY, maxZ } = worldBounds(meshes);
  return Number.isFinite(minX)
    ? [snap((minX + maxX) / 2), snap((minY + maxY) / 2), snap((minZ + maxZ) / 2)]
    : [0, 0, 0];
}

/**
 * Memo of topology verdicts, keyed by mesh then by origin. The scan is
 * O(triangles) and one append asks the same (mesh, origin) question from the
 * input validation and again from bucket routing, so a non-streaming append
 * creates one memo and threads it through. A stream keeps one from its first
 * append to its finalize swap (`StreamAssembly.topology`): its fragments, the
 * finalize re-group and the final batches ask again. Positions must not change
 * in place while a memo is live; the scene drops the stream's on such edits.
 * `scans` counts real scans (cache misses), `hits` the verdicts served from it.
 */
export class TopologyMemo {
  scans = 0;
  hits = 0;
  /** Per mesh, flat (x, y, z, verdict) quads: a mesh meets one or two frames, so a scan beats a string-keyed map. */
  private readonly verdicts = new Map<MeshData, number[]>();

  preserves(mesh: MeshData, origin: readonly [number, number, number]): boolean {
    let perMesh = this.verdicts.get(mesh);
    if (!perMesh) { perMesh = []; this.verdicts.set(mesh, perMesh); }
    for (let i = 0; i < perMesh.length; i += 4) {
      if (perMesh[i] === origin[0] && perMesh[i + 1] === origin[1] && perMesh[i + 2] === origin[2]) {
        this.hits++;
        return perMesh[i + 3] === 1;
      }
    }
    this.scans++;
    const verdict = originPreservesTriangleTopology([mesh], origin);
    perMesh.push(origin[0], origin[1], origin[2], verdict ? 1 : 0);
    return verdict;
  }

  /** Same contract as `originPreservesTriangleTopology`, memoized per mesh. */
  all(meshes: readonly MeshData[], origin: readonly [number, number, number]): boolean {
    return meshes.every((mesh) => this.preserves(mesh, origin));
  }
}

/** Whether an f64 rebase followed by the real f32 upload retains every valid triangle. */
export function originPreservesTriangleTopology(
  meshes: readonly MeshData[],
  origin: readonly [number, number, number],
): boolean {
  const areaSquared = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
  ): number => {
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    return nx * nx + ny * ny + nz * nz;
  };
  for (const mesh of meshes) {
    const p = mesh.positions;
    const ox = (mesh.origin?.[0] ?? 0) - origin[0];
    const oy = (mesh.origin?.[1] ?? 0) - origin[1];
    const oz = (mesh.origin?.[2] ?? 0) - origin[2];
    for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
      const ai = mesh.indices[i] * 3, bi = mesh.indices[i + 1] * 3, ci = mesh.indices[i + 2] * 3;
      const sourceArea = areaSquared(
        p[ai], p[ai + 1], p[ai + 2], p[bi], p[bi + 1], p[bi + 2], p[ci], p[ci + 1], p[ci + 2],
      );
      if (!(Number.isFinite(sourceArea) && sourceArea > 0)) continue;
      const shiftedArea = areaSquared(
        Math.fround(p[ai] + ox), Math.fround(p[ai + 1] + oy), Math.fround(p[ai + 2] + oz),
        Math.fround(p[bi] + ox), Math.fround(p[bi + 1] + oy), Math.fround(p[bi + 2] + oz),
        Math.fround(p[ci] + ox), Math.fround(p[ci + 1] + oy), Math.fround(p[ci + 2] + oz),
      );
      if (!(Number.isFinite(shiftedArea) && shiftedArea > 0)) return false;
    }
  }
  return true;
}

/** Prefer shared frames; preserve authored f32 coordinates when a bbox rebase loses detail. */
export function topologySafeBatchOrigin(
  meshes: readonly MeshData[],
  inherited: [number, number, number] | undefined,
  shared: [number, number, number] | undefined,
  routing: [number, number, number] | undefined = undefined,
  memo?: TopologyMemo,
): [number, number, number] | undefined {
  // Every frame must also cross the finite f32 GPU boundary (#5010, #12668).
  const preserves = (origin: readonly [number, number, number]): boolean => renderableCoordinates(origin)
    && (memo ? memo.all(meshes, origin) : originPreservesTriangleTopology(meshes, origin));
  for (const requested of [inherited, shared, routing]) {
    if (requested && preserves(requested)) return requested;
  }
  const automatic = automaticBatchOrigin(meshes);
  if (preserves(automatic)) return automatic;
  // #6515: a wide mesh can contain valid tiny triangles near its local origin.
  // Recentering it rounds those vertices together even though its original
  // f32 frame still preserves them. Try one authored frame, validated against
  // every mesh, rather than treating exhausted preferred frames as exhaustion
  // of all frames. GPU high/low origin lanes must remain finite too (#5010).
  // The exact authored origin first: it keeps these wide meshes' f32 positions bit-exact, as before the
  // lattice. Its `BATCH_ORIGIN_STEP` snap only when the authored frame itself is unusable.
  // Read as `drawableOrigin` reads it: for one mesh whose placed origin passes that rule this frame shifts
  // by exactly 0, so it always holds, and the scene refuses a mesh for its origin alone (#12668).
  const o = meshes[0]?.origin;
  const authored: [number, number, number] = [o?.[0] ?? 0, o?.[1] ?? 0, o?.[2] ?? 0];
  const snapped: [number, number, number] = [snap(authored[0]), snap(authored[1]), snap(authored[2])];
  for (const frame of [authored, snapped]) if (preserves(frame)) return frame;
  return undefined;
}
