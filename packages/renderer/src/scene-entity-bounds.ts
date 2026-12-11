/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure object-space bounding-box and local-to-world placement transform
 * queries shared by flat meshes and GPU-instanced occurrences (#1474).
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { InstancedOccurrence, InstancedTemplateCpu } from './scene-instance-types.js';

export interface EntityLocalBounds {
  min: [number, number, number];
  max: [number, number, number];
}

/**
 * Compute an entity's object-space AABB (Y-up metres, un-rotated) by unioning
 * `localBounds` across flat mesh pieces or GPU-instanced occurrence templates.
 */
export function computeEntityLocalBounds(
  pieces: readonly MeshData[] | undefined,
  occurrences: readonly Pick<InstancedOccurrence, 'templateIndex'>[] | undefined,
  templates: readonly (Pick<InstancedTemplateCpu, 'localMin' | 'localMax'> | undefined)[],
): EntityLocalBounds | null {
  if (pieces && pieces.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let found = false;
    for (const piece of pieces) {
      const lb = piece.localBounds;
      if (!lb) continue;
      found = true;
      if (lb.min[0] < minX) minX = lb.min[0];
      if (lb.min[1] < minY) minY = lb.min[1];
      if (lb.min[2] < minZ) minZ = lb.min[2];
      if (lb.max[0] > maxX) maxX = lb.max[0];
      if (lb.max[1] > maxY) maxY = lb.max[1];
      if (lb.max[2] > maxZ) maxZ = lb.max[2];
    }
    return found ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
  }

  if (occurrences && occurrences.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let found = false;
    for (const occ of occurrences) {
      const tmpl = templates[occ.templateIndex];
      if (!tmpl || !Number.isFinite(tmpl.localMin[0])) continue;
      found = true;
      if (tmpl.localMin[0] < minX) minX = tmpl.localMin[0];
      if (tmpl.localMin[1] < minY) minY = tmpl.localMin[1];
      if (tmpl.localMin[2] < minZ) minZ = tmpl.localMin[2];
      if (tmpl.localMax[0] > maxX) maxX = tmpl.localMax[0];
      if (tmpl.localMax[1] > maxY) maxY = tmpl.localMax[1];
      if (tmpl.localMax[2] > maxZ) maxZ = tmpl.localMax[2];
    }
    return found ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
  }

  return null;
}

/**
 * Resolve an entity's row-major 4x4 local-to-world placement transform in f64
 * (Y-up metres) from either its flat mesh pieces or its first GPU instance record.
 */
export function computeEntityTransform(
  pieces: readonly MeshData[] | undefined,
  occurrences: readonly Pick<InstancedOccurrence, 'templateIndex' | 'byteOffset'>[] | undefined,
  templates: readonly (Pick<InstancedTemplateCpu, 'instanceData'> | undefined)[],
): Float64Array | null {
  if (pieces && pieces.length > 0) {
    for (const piece of pieces) {
      if (piece.localToWorld && piece.localToWorld.length === 16) {
        return new Float64Array(piece.localToWorld);
      }
    }
    return null;
  }

  if (occurrences && occurrences.length > 0) {
    const { templateIndex, byteOffset } = occurrences[0];
    const tmpl = templates[templateIndex];
    if (!tmpl) return null;
    const dv = new DataView(tmpl.instanceData);
    const row = new Float64Array(16);
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        row[r * 4 + c] = dv.getFloat32(byteOffset + (c * 4 + r) * 4, true);
      }
    }
    return row;
  }

  return null;
}
