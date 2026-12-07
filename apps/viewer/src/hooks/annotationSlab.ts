/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SymbolicDrawingLine } from '@/lib/overlay-parse/symbolic-drawing-lines.js';

/**
 * The view-depth slab for IfcAnnotation / IfcGridAxis symbolic lines: a line
 * of those types survives only when its world anchor lies within `depth` of
 * the section plane on the kept side. Every other line, and an annotation
 * with no world anchor, is kept (over-rendering beats silently dropping
 * authored dimensions).
 */
export function annotationSlab(
  plane: { custom?: { normal: [number, number, number]; distance: number } | null; flipped?: boolean },
  axis: string,
  position: number,
  depth: number,
): (line: SymbolicDrawingLine) => boolean {
  const normal: [number, number, number] = plane.custom
    ? plane.custom.normal
    : axis === 'x' ? [1, 0, 0]
    : axis === 'y' ? [0, 1, 0]
    : [0, 0, 1];
  const distance = plane.custom ? plane.custom.distance : position;
  return (line) => {
    if (line.ifcType !== 'IfcAnnotation' && line.ifcType !== 'IfcGridAxis') return true;
    const { worldX: wx, worldY: wy, worldZ: wz } = line;
    if (wx === undefined || wy === undefined || wz === undefined) return true;
    const signedDist = wx * normal[0] + wy * normal[1] + wz * normal[2] - distance;
    return plane.flipped ? signedDist >= 0 && signedDist <= depth : signedDist <= 0 && signedDist >= -depth;
  };
}

/**
 * Axis span for section-plane positioning. On a curve-only model with no meshes,
 * `shiftedBounds` collapses to a zero box at the origin, pinning every section
 * percentage to 0 and culling every annotation above Y = 0; derive the span from
 * the `IfcAnnotation` anchors instead (#12725).
 */
export function symbolicAxisRange(
  bounds: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
  axis: 'x' | 'y' | 'z',
  meshless: boolean,
  symbolicLines: readonly SymbolicDrawingLine[],
): [number, number] {
  const min = bounds.min[axis];
  const max = bounds.max[axis];
  if (!meshless || max > min) return [min, max];
  const coordKey = axis === 'x' ? 'worldX' : axis === 'y' ? 'worldY' : 'worldZ';
  let lo = Infinity;
  let hi = -Infinity;
  for (const line of symbolicLines) {
    if (line.ifcType !== 'IfcAnnotation') continue;
    const v = line[coordKey];
    if (v === undefined || !Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo <= hi ? [lo, hi] : [min, max];
}
