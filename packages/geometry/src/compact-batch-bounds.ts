/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Zero-allocation bounds, local-majority, and local-inference scanners for
 * mixed plain + compact mesh batches (package-internal helper for
 * `compact-shell.ts`).
 */

import type { BoundsScan } from './coordinate-bounds.js';
import { firstCompactRowVertex, scanCompactRowBounds } from './compact-shell-decode.js';
import type { MeshData } from './types.js';

const boundsAccScratch = new Float64Array(6);
const firstVertScratch = new Float64Array(3);

/**
 * True when box `[b[base..base+2], b[base+3..base+5]]` lies wholly within or
 * wholly beyond `limit`, so its two corners are kept or left out as its vertices are.
 */
export function onOneSideAt(bounds: Float64Array, base: number, limit: number): boolean {
  const negLimit = -limit;
  let within = true;
  for (let axis = 0; axis < 3; axis++) {
    const lo = bounds[base + axis], hi = bounds[base + 3 + axis];
    if (lo >= limit || hi <= negLimit) return true;
    if (lo <= negLimit || hi >= limit) within = false;
  }
  return within;
}

/** Zero-allocation bounds scan over mixed plain + compact meshes matching `boundsView` + `scanBounds` bit-for-bit. */
export function scanBatchCompact(meshes: MeshData[], limit: number, limits: readonly number[]): BoundsScan {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let dropped = false;
  const negLimit = -limit;
  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    const ref = mesh.compact;
    if (ref) {
      const b = ref.payload.bounds;
      const base = ref.row * 6;
      const b0 = b[base], b1 = b[base + 1], b2 = b[base + 2];
      let cornersDo = true;
      for (let l = 0; l < limits.length; l++) {
        if (!onOneSideAt(b, base, limits[l])) { cornersDo = false; break; }
      }
      if (cornersDo) {
        // boundsView starts at relative +0. Adding the origin turns -0 into +0.
        const x0 = 0 + b0, y0 = 0 + b1, z0 = 0 + b2;
        if (x0 > negLimit && x0 < limit && y0 > negLimit && y0 < limit && z0 > negLimit && z0 < limit) {
          if (x0 < minX) minX = x0; if (x0 > maxX) maxX = x0;
          if (y0 < minY) minY = y0; if (y0 > maxY) maxY = y0;
          if (z0 < minZ) minZ = z0; if (z0 > maxZ) maxZ = z0;
        } else {
          dropped = true;
        }
        const x1 = b0 + Math.fround(b[base + 3] - b0);
        const y1 = b1 + Math.fround(b[base + 4] - b1);
        const z1 = b2 + Math.fround(b[base + 5] - b2);
        if (x1 > negLimit && x1 < limit && y1 > negLimit && y1 < limit && z1 > negLimit && z1 < limit) {
          if (x1 < minX) minX = x1; if (x1 > maxX) maxX = x1;
          if (y1 < minY) minY = y1; if (y1 > maxY) maxY = y1;
          if (z1 < minZ) minZ = z1; if (z1 > maxZ) maxZ = z1;
        } else {
          dropped = true;
        }
      } else {
        boundsAccScratch[0] = minX; boundsAccScratch[1] = minY; boundsAccScratch[2] = minZ;
        boundsAccScratch[3] = maxX; boundsAccScratch[4] = maxY; boundsAccScratch[5] = maxZ;
        if (scanCompactRowBounds(ref, b0, b1, b2, limit, boundsAccScratch)) dropped = true;
        minX = boundsAccScratch[0]; minY = boundsAccScratch[1]; minZ = boundsAccScratch[2];
        maxX = boundsAccScratch[3]; maxY = boundsAccScratch[4]; maxZ = boundsAccScratch[5];
      }
      continue;
    }
    const positions = mesh.positions;
    const o = mesh.origin;
    const ox = o ? o[0] : 0, oy = o ? o[1] : 0, oz = o ? o[2] : 0;
    const len = positions.length;
    for (let k = 0; k < len; k += 3) {
      const x = positions[k] + ox, y = positions[k + 1] + oy, z = positions[k + 2] + oz;
      if (x > negLimit && x < limit && y > negLimit && y < limit && z > negLimit && z < limit) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      } else {
        dropped = true;
      }
    }
  }
  return { bounds: { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } }, dropped };
}

/** Zero-allocation `localMeshMajority` equivalent over mixed plain + compact meshes. */
export function compactBatchMajority(meshes: MeshData[], limits: readonly number[], threshold: number): number {
  let lead = 0;
  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    const ref = mesh.compact;
    if (ref) {
      const b = ref.payload.bounds;
      const base = ref.row * 6;
      const b0 = b[base], b1 = b[base + 1], b2 = b[base + 2];
      let cornersDo = true;
      for (let l = 0; l < limits.length; l++) if (!onOneSideAt(b, base, limits[l])) { cornersDo = false; break; }
      let vx: number, vy: number, vz: number;
      if (cornersDo) { vx = b0; vy = b1; vz = b2; }
      else {
        if (!firstCompactRowVertex(ref, b0, b1, b2, firstVertScratch)) continue;
        vx = firstVertScratch[0]; vy = firstVertScratch[1]; vz = firstVertScratch[2];
        if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) continue;
      }
      // The stand-in's relative (0, 0, 0) is finite, so even a nonfinite origin casts a nonlocal vote.
      lead += Math.abs(vx) < threshold && Math.abs(vy) < threshold && Math.abs(vz) < threshold ? 1 : -1;
      continue;
    }
    const p = mesh.positions, o = mesh.origin;
    for (let k = 0; k + 2 < p.length; k += 3) {
      if (Number.isFinite(p[k]) && Number.isFinite(p[k + 1]) && Number.isFinite(p[k + 2])) {
        const within = Math.abs(p[k] + (o ? o[0] : 0)) < threshold
          && Math.abs(p[k + 1] + (o ? o[1] : 0)) < threshold && Math.abs(p[k + 2] + (o ? o[2] : 0)) < threshold;
        lead += within ? 1 : -1;
        break;
      }
    }
  }
  return lead;
}

/** Zero-allocation `inferWasmRtcApplied` equivalent over mixed plain + compact meshes. */
export function compactBatchInferLocal(meshes: MeshData[], limits: readonly number[], threshold: number): boolean {
  let small = 0, large = 0;
  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    const ref = mesh.compact;
    let vx: number, vy: number, vz: number;
    if (ref) {
      const b = ref.payload.bounds;
      const base = ref.row * 6;
      const b0 = b[base], b1 = b[base + 1], b2 = b[base + 2];
      let cornersDo = true;
      for (let l = 0; l < limits.length; l++) if (!onOneSideAt(b, base, limits[l])) { cornersDo = false; break; }
      if (cornersDo) { vx = b0; vy = b1; vz = b2; }
      else {
        if (!firstCompactRowVertex(ref, b0, b1, b2, firstVertScratch)) continue;
        vx = firstVertScratch[0]; vy = firstVertScratch[1]; vz = firstVertScratch[2];
      }
    } else {
      const p = mesh.positions, o = mesh.origin;
      if (p.length < 3) continue;
      vx = p[0] + (o ? o[0] : 0); vy = p[1] + (o ? o[1] : 0); vz = p[2] + (o ? o[2] : 0);
    }
    if (Math.max(Math.abs(vx), Math.abs(vy), Math.abs(vz)) < threshold) small++;
    else large++;
  }
  return small + large > 0 && small / (small + large) > 0.5;
}
