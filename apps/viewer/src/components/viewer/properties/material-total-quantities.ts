/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType } from '@ifc-lite/data';
import type { ProjectUnits } from '@ifc-lite/parser';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { resolveQuantityDisplay } from '@/lib/units/display';

/**
 * Pick a quantity value by candidate names (case-insensitive), else by type:
 * when nothing matches a candidate but the map (minus `deny`) is non-empty,
 * fall back to the alphabetically-first remaining name. That fallback exists
 * for vendor-specific quantity names (e.g. "PerimeterArea", "TopArea") that
 * carry a real value of the right type but never match the IFC-standard
 * candidate list — without it, such an element contributes nothing to the
 * total and its row is dropped from the panel even though the quantity was
 * there all along.
 *
 * The tiebreak is alphabetical rather than "whichever the map saw first":
 * map insertion order mirrors the order qsets/quantities were encountered
 * while scanning the element (itself downstream of on-demand-parse vs.
 * type-fallback ordering, see the panel's qset selection) — a happenstance of
 * traversal, not a meaningful choice. Sorting by name at least makes the
 * fallback reproducible independent of that traversal order.
 *
 * `deny` excludes names that are the right IFC *type* (e.g. `IfcQuantityArea`)
 * but not the right *kind* of value — `CrossSectionArea` is a section
 * property (profile area), not a surface extent, yet it type-checks as an
 * area and sorts alphabetically before every real surface-area name a beam
 * or column carries (`GrossSurfaceArea`, `NetSurfaceArea`, `OuterSurfaceArea`).
 * A name-blind alphabetical fallback would silently select it and report a
 * value up to two orders of magnitude too small. Skipping a denied name
 * still degrades to "no value" rather than a wrong one when it is the only
 * candidate present — the honest outcome PR #2777 traded away.
 */
function candidateRankMap(candidates: readonly string[]): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < candidates.length; i++) map.set(candidates[i], i);
  return map;
}

const VOLUME_CANDIDATE_RANKS = candidateRankMap(['netvolume', 'grossvolume', 'volume']);
// Most-specific first: the true extents (net/gross *surface* area) are tried
// before the generic "area" name, so a beam/column/member carrying a
// standard `NetSurfaceArea`/`OuterSurfaceArea` quantity resolves BY NAME and
// never reaches the by-type fallback at all (louistrue, PR #2777 review 2).
const AREA_CANDIDATE_RANKS = candidateRankMap([
  'netarea',
  'grossarea',
  'netsidearea',
  'grosssidearea',
  'netfloorarea',
  'grossfloorarea',
  'netsurfacearea',
  'grosssurfacearea',
  'outersurfacearea',
  'area',
]);
// `CrossSectionArea` (IfcBeam/IfcColumn/IfcMember/IfcFooting/IfcPile/duct
// and pipe segments' Qto_*BaseQuantities) is an `IfcQuantityArea` but a
// section/profile property, not an extent — the by-type fallback must never
// select it. See the module comment above.
const AREA_TYPE_FALLBACK_DENY: ReadonlySet<string> = new Set(['crosssectionarea']);
const WEIGHT_CANDIDATE_RANKS = candidateRankMap(['netweight', 'grossweight', 'weight']);

/**
 * Pick one value of each quantity kind (volume / area / weight) from an
 * element's (or its type's) qsets in a single zero-allocation pass: exact
 * candidate-priority match (last-wins on duplicate names) else alphabetically
 * first non-denied fallback name — the single rule all three kinds share.
 */
export function aggregateQuantitiesFromQsets(
  qsets: ReadonlyArray<{ quantities: ReadonlyArray<{ name: string; type: number; value: number }> }>,
): { volume?: number; area?: number; weight?: number } {
  let volRank = Number.POSITIVE_INFINITY;
  let volVal: number | undefined;
  let volFbName: string | undefined;
  let volFbVal: number | undefined;

  let areaRank = Number.POSITIVE_INFINITY;
  let areaVal: number | undefined;
  let areaFbName: string | undefined;
  let areaFbVal: number | undefined;

  let weightRank = Number.POSITIVE_INFINITY;
  let weightVal: number | undefined;
  let weightFbName: string | undefined;
  let weightFbVal: number | undefined;

  for (let i = 0; i < qsets.length; i++) {
    const quantities = qsets[i].quantities;
    for (let j = 0; j < quantities.length; j++) {
      const q = quantities[j];
      const type = q.type;
      if (type === QuantityType.Volume) {
        const key = q.name.toLowerCase();
        const rank = VOLUME_CANDIDATE_RANKS.get(key);
        if (rank !== undefined) {
          if (rank <= volRank) {
            volRank = rank;
            volVal = q.value;
          }
        } else if (volFbName === undefined || key <= volFbName) {
          volFbName = key;
          volFbVal = q.value;
        }
      } else if (type === QuantityType.Area) {
        const key = q.name.toLowerCase();
        const rank = AREA_CANDIDATE_RANKS.get(key);
        if (rank !== undefined) {
          if (rank <= areaRank) {
            areaRank = rank;
            areaVal = q.value;
          }
        } else if (!AREA_TYPE_FALLBACK_DENY.has(key) && (areaFbName === undefined || key <= areaFbName)) {
          areaFbName = key;
          areaFbVal = q.value;
        }
      } else if (type === QuantityType.Weight) {
        const key = q.name.toLowerCase();
        const rank = WEIGHT_CANDIDATE_RANKS.get(key);
        if (rank !== undefined) {
          if (rank <= weightRank) {
            weightRank = rank;
            weightVal = q.value;
          }
        } else if (weightFbName === undefined || key <= weightFbName) {
          weightFbName = key;
          weightFbVal = q.value;
        }
      }
    }
  }
  return {
    volume: volRank !== Number.POSITIVE_INFINITY ? volVal : volFbVal,
    area: areaRank !== Number.POSITIVE_INFINITY ? areaVal : areaFbVal,
    weight: weightRank !== Number.POSITIVE_INFINITY ? weightVal : weightFbVal,
  };
}

/** Format an aggregated quantity with magnitude-appropriate precision. */
export function formatMaterialNumber(locale: string, value: number): string {
  if (value === 0) return '0';
  if (Math.abs(value) >= 1000) return formatLocaleNumber(locale, value, { maximumFractionDigits: 0 });
  if (Math.abs(value) >= 1) return formatLocaleNumber(locale, value, { maximumFractionDigits: 2 });
  return formatLocaleNumber(locale, value, { maximumFractionDigits: 4 });
}
/** Render an aggregated total with its resolved unit (issue #1573 follow-up):
 *  the display-unit override when set, else the file's declared/SI-default
 *  unit — same resolution as the property/quantity cards below, just with
 *  `formatMaterialNumber`'s magnitude-adaptive precision instead of `formatConverted`
 *  so large totals stay readable. NOTE: the totals loop sums raw quantity
 *  values across `allStores` (materials of the same name are merged across the
 *  federation), but the unit label + any override conversion here use only the
 *  SELECTED store's declared units. For a single-store model that is exact; a
 *  federation whose stores declare different volume/area/mass units mixes raw
 *  values before this label is applied — a pre-existing concern (the block was
 *  previously hardcoded m³/m²/kg) that this label does not attempt to fix. */
export function formatTotal(
  locale: string,
  value: number,
  quantityType: number,
  projectUnits: ProjectUnits,
  overrides: Record<string, string>,
  projectUnitsAvailable: boolean,
): string {
  const disp = resolveQuantityDisplay(value, quantityType, projectUnits, overrides, undefined, projectUnitsAvailable);
  const shown = disp.converted ?? value;
  const formatted = formatMaterialNumber(locale, shown);
  return disp.unit ? `${formatted} ${disp.unit}` : formatted;
}
