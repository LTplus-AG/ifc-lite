/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A cut, as the renderer's 3D cap overlay takes it. One conversion for every
 * plane's cap: the active plane's (from the Drawing) and the others' (#7545).
 */

import type { CutPolygon2D, DrawingLine2D } from '@ifc-lite/renderer';
import { cutOutlineRuns, type Drawing2D } from '@ifc-lite/drawing-2d';
import type { SectionPlane } from '@/store/types';
import { customPlaneCenter } from '@/store/slices/section-plane-center';

type Cut = Pick<Drawing2D, 'cutPolygons' | 'layerBaseCutPolygons' | 'lines'>;

function opaque(c: [number, number, number, number] | undefined): [number, number, number, number] | undefined {
  return c ? [c[0], c[1], c[2], 1] : undefined;
}

/** Whether a cut has anything to show: an open surface's cut is only lines (#8664). */
export function capOverlayHasContent(cut: Pick<Cut, 'cutPolygons' | 'lines'>): boolean {
  return cut.cutPolygons.length > 0 || cut.lines.some((line) => line.openSurfaceCut);
}

export function capOverlayInput(cut: Cut, showHiddenLines: boolean, fillMode: 'uniform' | 'element' = 'uniform'): { polygons: CutPolygon2D[]; lines: DrawingLine2D[] } {
  // Opaque base cross-sections FIRST (one per multi-material entity, built from the
  // watertight union so they always close). The overlay triangulates polygons in
  // array order into one draw, so these render BEHIND the per-layer colours below;
  // where a layer's cap could not be reconstructed the base keeps the cut solid
  // instead of see-through. Colourless → uniform opaque cap fill.
  //
  // A cut joined with a like neighbour (#13061) strokes its `outline` runs, not its rings, as the 2D drawing does, so
  // two walls of one build-up show no mitre. Its element's base, the union of its layers, would stroke the mitre
  // all the same: it is filled only, and its layers' outlines draw its edge.
  const joined = new Set(cut.cutPolygons.filter((cp) => cp.outline).map((cp) => `${cp.modelIndex}:${cp.entityId}`));
  const basePolygons: CutPolygon2D[] = (cut.layerBaseCutPolygons ?? []).map((cp) => ({
    polygon: cp.polygon,
    ifcType: cp.ifcType,
    expressId: cp.entityId,
    modelIndex: cp.modelIndex,
    ...(joined.has(`${cp.modelIndex}:${cp.entityId}`) ? { outline: [] } : {}),
  }));
  const layerPolygons: CutPolygon2D[] = cut.cutPolygons.map((cp) => ({
    polygon: cp.polygon,
    ifcType: cp.ifcType,
    expressId: cp.entityId,
    modelIndex: cp.modelIndex,
    // Per-layer material colour, so the cap matches the 3D build-up; undefined → uniform cap style.
    // "Element colour" fills every other polygon with its own source colour too, and keeps
    // every cap opaque: a translucent source (glass) would otherwise leave the cut see-through.
    color: fillMode === 'element' ? opaque(cp.color ?? cp.sourceColor) : cp.color,
    ...(cp.outline ? { outline: cutOutlineRuns(cp) } : {}),
  }));
  const lines: DrawingLine2D[] = cut.lines
    .filter((line) => showHiddenLines || line.visibility !== 'hidden')
    .map((line) => ({ line: line.line, category: line.category }));
  return { polygons: [...basePolygons, ...layerPolygons], lines };
}

/**
 * For a face-picked plane (#243) the basis the cutter projected with, so the cap
 * lifts back onto the actual plane. The origin is the pick point projected onto
 * the LIVE plane (`customPlaneCenter`): dragging only changes `distance`, and an
 * origin off the plane makes the lift drop the normal component.
 */
export function capOverlayBasis(custom: SectionPlane['custom']) {
  return custom
    ? { origin: customPlaneCenter(custom), tangent: custom.tangent, bitangent: custom.bitangent }
    : undefined;
}
