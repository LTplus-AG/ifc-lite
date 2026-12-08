/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Length labels for IfcAnnotation DIMENSION linework (#13078).
 *
 * Bonsai writes a dimension as a bare curve and computes its value when it
 * draws. Each segment of such a curve becomes a {@link Dimension2D} with offset
 * 0 whose text is the segment length in the project length unit, so the canvas
 * and every export place the label through the shared `dimensionGraphics`.
 * The writers draw only the text: the line is the annotation's own.
 */

import { extractAllEntityAttributes, type IfcDataStore } from '@ifc-lite/parser';
import { getIfcLengthUnitScale } from '@/lib/geo/effective-georef';
import type { Dimension2D } from '@/store/slices/drawing2DDimensions';

interface Pt { x: number; y: number }

/** A drawn segment and the express id of the entity that authored it. */
export interface OwnedSegment {
  owner: number | undefined;
  start: Pt;
  end: Pt;
}

/**
 * Bonsai on IFC4 names the kind in `ObjectType` (IFC4 `IfcAnnotation` has no
 * `PredefinedType`). It is not a column of the client store, so each annotation
 * is read once. IFC4X3's `PredefinedType` is not named by the reader yet (#13101).
 */
function dimensionAnnotationTest(store: IfcDataStore): (id: number) => boolean {
  const memo = new Map<number, boolean>();
  return (id) => {
    let hit = memo.get(id);
    if (hit === undefined) {
      hit = store.entities.getTypeName(id) === 'IfcAnnotation' && extractAllEntityAttributes(store, id)
        .some(({ name, value }) => name === 'ObjectType' && String(value).trim().toUpperCase() === 'DIMENSION');
      memo.set(id, hit);
    }
    return hit;
  };
}

/** A length in metres in the project length unit, to the nearest millimetre: `4262` for mm, `4.262` for m. */
export function formatProjectLength(metres: number, lengthUnitScale: number): string {
  const scale = Number.isFinite(lengthUnitScale) && lengthUnitScale > 0 ? lengthUnitScale : 1;
  const decimals = Math.min(6, Math.max(0, Math.ceil(Math.log10(scale / 0.001) - 1e-9)));
  return (metres / scale).toFixed(decimals);
}

/** Order-independent key at 0.1 mm, so a segment carried by both the drawing and the overlay is labelled once. */
function segmentKey(a: Pt, b: Pt): string {
  const p = `${Math.round(a.x * 1e4)},${Math.round(a.y * 1e4)}`;
  const q = `${Math.round(b.x * 1e4)},${Math.round(b.y * 1e4)}`;
  return p < q ? `${p}|${q}` : `${q}|${p}`;
}

/** One label per distinct segment of a DIMENSION annotation, in drawing metres. */
export function ifcDimensionLabels(store: IfcDataStore | null | undefined, segments: Iterable<OwnedSegment>): Dimension2D[] {
  if (!store) return [];
  const isDimension = dimensionAnnotationTest(store);
  const unitScale = getIfcLengthUnitScale(store);
  const seen = new Set<string>();
  const labels: Dimension2D[] = [];
  for (const { owner, start: a, end: b } of segments) {
    if (owner === undefined || !isDimension(owner)) continue;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!Number.isFinite(length) || length <= 0) continue;
    const key = segmentKey(a, b);
    if (seen.has(key)) continue;
    seen.add(key);
    labels.push({
      id: `ifc-dimension:${owner}:${labels.length}`,
      a, b, offset: 0, orientation: 'aligned',
      text: formatProjectLength(length, unitScale),
    });
  }
  return labels;
}

/** The segments of the drawing's own IfcAnnotation lines (symbolic plan mode). */
export function* drawingAnnotationSegments(lines: Iterable<{ line: { start: Pt; end: Pt }; entityId?: number; ifcType?: string }>): Iterable<OwnedSegment> {
  for (const { line, entityId, ifcType } of lines) {
    if (ifcType === 'IfcAnnotation') yield { owner: entityId, start: line.start, end: line.end };
  }
}
