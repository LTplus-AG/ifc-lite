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
