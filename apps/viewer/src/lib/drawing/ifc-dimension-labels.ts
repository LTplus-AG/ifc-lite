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

import { extractEntityAttributesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { getLegacyMutationView } from '@/sdk/adapters/model-compat';
import { getIfcLengthUnitScale } from '@/lib/geo/effective-georef';
import type { Dimension2D } from '@/store/slices/drawing2DDimensions';

interface Pt { x: number; y: number }

/** A drawn segment and the express id of the entity that authored it. */
export interface OwnedSegment {
  owner: number | undefined;
  start: Pt;
  end: Pt;
}

/** Per store, whether an express id is a DIMENSION annotation: each annotation's record is read once. */
const dimensionVerdicts = new WeakMap<IfcDataStore, Map<number, boolean>>();

/**
 * Bonsai on IFC4 names the kind in `ObjectType` (IFC4 `IfcAnnotation` has no
 * `PredefinedType`). A server-parsed store carries it as a column; a client
 * store does not, so its record is read. IFC4X3's `PredefinedType` is not
 * named by the attribute reader yet (#13101).
 */
function isDimensionAnnotation(store: IfcDataStore, id: number): boolean {
  let verdicts = dimensionVerdicts.get(store);
  if (!verdicts) dimensionVerdicts.set(store, verdicts = new Map());
  let hit = verdicts.get(id);
  if (hit === undefined) {
    hit = store.entities.getTypeName(id) === 'IfcAnnotation'
      && (store.entities.getObjectType(id) || extractEntityAttributesOnDemand(store, id).objectType).trim().toUpperCase() === 'DIMENSION';
    verdicts.set(id, hit);
  }
  return hit;
}

/** A length in metres in the project length unit, to the nearest millimetre: `4262` for mm, `4.262` for m. */
function formatProjectLength(metres: number, lengthUnitScale: number): string {
  const scale = Number.isFinite(lengthUnitScale) && lengthUnitScale > 0 ? lengthUnitScale : 1;
  const decimals = Math.min(6, Math.max(0, Math.ceil(Math.log10(scale / 0.001) - 1e-9)));
  return (metres / scale).toFixed(decimals);
}

/** Order-independent key at 0.1 mm, so a segment repeated within one annotation's curve is labelled once. */
function segmentKey(owner: number, a: Pt, b: Pt): string {
  const p = `${Math.round(a.x * 1e4)},${Math.round(a.y * 1e4)}`;
  const q = `${Math.round(b.x * 1e4)},${Math.round(b.y * 1e4)}`;
  return p < q ? `${owner}:${p}|${q}` : `${owner}:${q}|${p}`;
}

/** One label per distinct segment of a DIMENSION annotation, in drawing metres. */
export function ifcDimensionLabels(store: IfcDataStore | null | undefined, segments: readonly OwnedSegment[], view?: MutablePropertyView): Dimension2D[] {
  if (!store) return [];
  const unitScale = getIfcLengthUnitScale(store);
  const seen = new Set<string>();
  const effectiveVerdicts = new Map<number, boolean>();
  const labels: Dimension2D[] = [];
  for (const { owner, start: a, end: b } of segments) {
    if (owner === undefined) continue;
    let dimension = effectiveVerdicts.get(owner);
    if (dimension === undefined) {
      const objectType = view?.getAttributeMutationsForEntity(owner)
        .find(({ name }) => name === 'ObjectType')?.value;
      dimension = objectType === undefined
        ? isDimensionAnnotation(store, owner)
        : store.entities.getTypeName(owner) === 'IfcAnnotation' && objectType.trim().toUpperCase() === 'DIMENSION';
      effectiveVerdicts.set(owner, dimension);
    }
    if (!dimension) continue;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!Number.isFinite(length) || length <= 0) continue;
    const key = segmentKey(owner, a, b);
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

/**
 * The store the annotation line ids belong to. Symbolic plan lines and overlay
 * lines carry per-model express ids, so labels are drawn for one model only.
 */
export function dimensionLabelStore(modelCount: number, store: IfcDataStore | null | undefined): IfcDataStore | null {
  return modelCount > 1 ? null : store ?? null;
}

/** Edits belong to the same single source as the line ids. */
export function dimensionLabelMutationView(state: {
  models: ReadonlyMap<string, unknown>;
  mutationViews: ReadonlyMap<string, MutablePropertyView>;
}): MutablePropertyView | undefined {
  const modelId = state.models.keys().next().value;
  return modelId === undefined ? getLegacyMutationView(state.mutationViews) : state.mutationViews.get(modelId);
}

/** The segments of the drawing's own IfcAnnotation lines (symbolic plan mode) that are drawn. */
export function drawingAnnotationSegments(
  lines: readonly { line: { start: Pt; end: Pt }; entityId?: number; ifcType?: string; visibility?: string }[],
  showHiddenLines: boolean,
): OwnedSegment[] {
  return lines.filter((l) => l.ifcType === 'IfcAnnotation' && (showHiddenLines || l.visibility !== 'hidden'))
    .map((l) => ({ owner: l.entityId, start: l.line.start, end: l.line.end }));
}
