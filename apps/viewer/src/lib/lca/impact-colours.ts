/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Colour by impact: each element's summed impact for one indicator, binned
 * into quintiles of the elements that have one. An element with an
 * uncalculated share has its own legend colour, so a partial sum never reads
 * as a low one; an element outside the assessment (terrain, spaces) is
 * neutral grey, so its own colour does not read as a bin (#13657).
 */

import type { IndicatorKey, LcaResult } from '@ifc-lite/lca';
import type { ViewerState } from '@/store';
import { sharedMeshedIds } from '@/lib/object-count';
import type { OverlayLayer, RGBA } from '@/store/slices/overlaySlice';
import { LCA_OVERLAY_LAYER_ID } from '@/store/slices/lcaSlice';

export { LCA_OVERLAY_LAYER_ID };
/** Above lens colouring (50) and animation (100), below the flood check (150) and Gantt selection (200). */
const LCA_OVERLAY_PRIORITY = 140;

/** The impact-colour layer, published by the panel while it shows colours and by `lca.setColours`. */
export const lcaOverlayLayer = (colours: Map<number, RGBA>): OverlayLayer =>
  ({ id: LCA_OVERLAY_LAYER_ID, priority: LCA_OVERLAY_PRIORITY, hiddenIds: null, colorOverrides: colours });

/** Low to high, colour-blind safe (viridis stops). */
export const IMPACT_RAMP: readonly RGBA[] = [
  [0.27, 0.0, 0.33, 1],
  [0.23, 0.32, 0.55, 1],
  [0.13, 0.57, 0.55, 1],
  [0.37, 0.79, 0.38, 1],
  [0.99, 0.91, 0.14, 1],
];
/** At or below zero: credits (KBOB factors can be negative). */
export const CREDIT_COLOUR: RGBA = [0.55, 0.78, 0.95, 1];
/** Partly calculated: orange, outside the ramp and lighter or darker than its neighbours for colour-blind readers. */
export const UNQUANTIFIED_COLOUR: RGBA = [0.93, 0.42, 0.1, 1];
/** Outside the assessment: light grey, so it never matches a ramp bin. */
export const NOT_ASSESSED_COLOUR: RGBA = [0.86, 0.86, 0.86, 1];

/** Every element the viewer draws, in the overlay's id space: what colour by impact greys out when it has no row. */
export function renderedElementIds(s: Pick<ViewerState, 'models' | 'geometryResult'>): number[] {
  const results = s.models.size > 0 ? [...s.models.values()].map((m) => m.geometryResult) : [s.geometryResult];
  return results.flatMap((r) => (r ? [...sharedMeshedIds(r)] : []));
}

export interface ImpactColours {
  colours: Map<number, RGBA>;
  /** Upper bound of each ramp bin, in the indicator's unit. Empty with no positive totals. */
  thresholds: number[];
}

/** `rendered` are the drawn elements; those without a row get {@link NOT_ASSESSED_COLOUR}. */
export function impactColours(result: LcaResult, indicator: IndicatorKey, rendered: Iterable<number> = []): ImpactColours {
  const totals = new Map<number, number | null>();
  for (const row of result.rows) {
    const value = row.impacts?.[indicator].total;
    const prev = totals.get(row.elementId);
    // One uncalculated share makes the element's sum partial: grey, not a low bin.
    if (prev === null) continue;
    const sum = value === undefined ? null : (prev ?? 0) + value;
    // An overflowing sum has no bin either.
    totals.set(row.elementId, sum !== null && Number.isFinite(sum) ? sum : null);
  }
  const positive = [...totals.values()].filter((v): v is number => v !== null && v > 0).sort((a, b) => a - b);
  const thresholds = positive.length
    ? IMPACT_RAMP.map((_, i) => positive[Math.min(positive.length - 1, Math.ceil(((i + 1) * positive.length) / IMPACT_RAMP.length) - 1)])
    : [];
  const colours = new Map<number, RGBA>();
  for (const [id, value] of totals) {
    if (value === null) colours.set(id, UNQUANTIFIED_COLOUR);
    else if (value <= 0) colours.set(id, CREDIT_COLOUR);
    else colours.set(id, IMPACT_RAMP[thresholds.findIndex((t) => value <= t)]);
  }
  for (const id of rendered) if (!colours.has(id)) colours.set(id, NOT_ASSESSED_COLOUR);
  return { colours, thresholds };
}
