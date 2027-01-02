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

import type { GeometryResult } from '@ifc-lite/geometry';
import { getInheritanceChainAcrossSchemas } from '@ifc-lite/parser';
import type { IndicatorKey, LcaResult } from '@ifc-lite/lca';
import { isSeededSnapshot, meshedIdsOf } from '@/lib/object-count';
import { isPhysicalObjectType } from '@/lib/physical-objects';
import type { StoredLook } from '@/lib/geometry-backing/stored-looks';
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

const ownLookByResult = new WeakMap<GeometryResult, ReadonlySet<number>>();
/**
 * A known class outside `isPhysicalObjectType` (a space, zone, opening,
 * annotation), where grey would read as an unassessed building element.
 * `IfcSite` often carries the terrain, and a class the schemas do not know
 * stays paintable. Read from the mesh, as class visibility reads it.
 */
function notPhysicalElement(ifcType: string | undefined): boolean {
  if (ifcType === undefined) return false;
  const upper = ifcType.toUpperCase();
  // `IfcProduct` is the ingest's placeholder for an IFCX mesh without a class.
  return upper !== 'IFCSITE' && upper !== 'IFCPRODUCT' && !isPhysicalObjectType(ifcType) && getInheritanceChainAcrossSchemas(upper).length > 0;
}

/** Elements that keep their own look: a see-through mesh (glass), where solid grey would hide what is behind, or {@link notPhysicalElement} at any alpha. */
const hasOwnLook = (m: StoredLook): boolean => m.color[3] < 1 || notPhysicalElement(m.ifcType);
function ownLookIds(result: GeometryResult): ReadonlySet<number> {
  let ids = ownLookByResult.get(result);
  if (!ids) {
    ownLookByResult.set(result, (ids = new Set(result.meshes.filter(hasOwnLook).map((m) => m.expressId))));
  }
  return ids;
}

/**
 * The drawn elements {@link NOT_ASSESSED_COLOUR} may paint: every opaque
 * one but a {@link notPhysicalElement}. Instanced-only geometry is opaque. A snapshot reopened without its meshes
 * (OPFS) says nothing else about see-through by itself, so of that only its instanced elements
 * are painted, and the others once their looks are known: `stored` (#14770).
 */
export function* opaqueDrawnIds(results: readonly (GeometryResult | null | undefined)[], stored: Iterable<StoredLook> = []): Generator<number> {
  // A snapshot's copy is not seeded, so it reads only the instanced evidence restored onto it.
  const known = results.filter((r): r is GeometryResult => !!r).map((r) => (isSeededSnapshot(r) ? { ...r } : r));
  const storedOwn = new Set<number>(), storedIds = new Set<number>();
  for (const look of stored) (hasOwnLook(look) ? storedOwn : storedIds).add(look.expressId);
  const ownLook = [storedOwn, ...known.map(ownLookIds)], drawn = meshedIdsOf(known);
  for (const id of drawn) if (!ownLook.some((t) => t.has(id))) yield id;
  for (const id of storedIds) if (!drawn.has(id) && !ownLook.some((t) => t.has(id))) yield id;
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
    // One uncalculated share makes the element's sum partial: its own colour, not a low bin.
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
