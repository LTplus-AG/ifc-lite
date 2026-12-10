/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Aggregation utilities for query command — quantity lookup, sorting,
 * and standard QTO maps.
 */

import { findPropertyInSets, findQuantityInSets } from '@ifc-lite/query';
import type { EntityRef } from '@ifc-lite/sdk';
import type {
  CliEntityLike, CliPropertyItem, CliPropertyQuantityBim, CliQuantityBim, CliQuantityItem,
} from './cli-bim-types.js';

/**
 * Standard IFC quantity set definitions — maps entity type to its standard Qto_ sets
 * and the quantities within each set. Used for disambiguation warnings.
 */
export const STANDARD_QTO_MAP: Record<string, Record<string, string[]>> = {
  IfcWall: {
    Qto_WallBaseQuantities: ['Length', 'Width', 'Height', 'GrossFootprintArea', 'NetFootprintArea', 'GrossSideArea', 'NetSideArea', 'GrossVolume', 'NetVolume'],
  },
  IfcSlab: {
    Qto_SlabBaseQuantities: ['Width', 'Length', 'Depth', 'Perimeter', 'GrossArea', 'NetArea', 'GrossVolume', 'NetVolume'],
  },
  IfcDoor: {
    Qto_DoorBaseQuantities: ['Width', 'Height', 'Perimeter', 'Area'],
  },
  IfcWindow: {
    Qto_WindowBaseQuantities: ['Width', 'Height', 'Perimeter', 'Area'],
  },
  IfcColumn: {
    Qto_ColumnBaseQuantities: ['Length', 'CrossSectionArea', 'OuterSurfaceArea', 'GrossSurfaceArea', 'NetSurfaceArea', 'GrossVolume', 'NetVolume', 'GrossWeight', 'NetWeight'],
  },
  IfcBeam: {
    Qto_BeamBaseQuantities: ['Length', 'CrossSectionArea', 'OuterSurfaceArea', 'GrossSurfaceArea', 'NetSurfaceArea', 'GrossVolume', 'NetVolume', 'GrossWeight', 'NetWeight'],
  },
  IfcSpace: {
    Qto_SpaceBaseQuantities: ['Height', 'FinishCeilingHeight', 'FinishFloorHeight', 'GrossPerimeter', 'NetPerimeter', 'GrossFloorArea', 'NetFloorArea', 'GrossWallArea', 'NetWallArea', 'GrossCeilingArea', 'NetCeilingArea', 'GrossVolume', 'NetVolume'],
  },
  IfcRoof: {
    Qto_RoofBaseQuantities: ['GrossArea', 'NetArea', 'ProjectedArea'],
  },
  IfcStair: {
    Qto_StairBaseQuantities: ['Length', 'GrossVolume', 'NetVolume'],
  },
  IfcRailing: {
    Qto_RailingBaseQuantities: ['Length'],
  },
  IfcMember: {
    Qto_MemberBaseQuantities: ['Length', 'CrossSectionArea', 'OuterSurfaceArea', 'GrossSurfaceArea', 'NetSurfaceArea', 'GrossVolume', 'NetVolume', 'GrossWeight', 'NetWeight'],
  },
  IfcPlate: {
    Qto_PlateBaseQuantities: ['Width', 'Length', 'Perimeter', 'GrossArea', 'NetArea', 'GrossVolume', 'NetVolume', 'GrossWeight', 'NetWeight'],
  },
  IfcCovering: {
    Qto_CoveringBaseQuantities: ['Width', 'Length', 'GrossArea', 'NetArea'],
  },
  IfcFooting: {
    Qto_FootingBaseQuantities: ['Length', 'Width', 'Height', 'CrossSectionArea', 'OuterSurfaceArea', 'GrossVolume', 'NetVolume', 'GrossWeight', 'NetWeight'],
  },
};

/**
 * Helper: get a quantity value for an entity by name (searching all qsets).
 */
export function getQuantityValue(bim: CliQuantityBim, ref: EntityRef, quantityName: string): number | null {
  const qsets = bim.quantities(ref);
  for (const qset of qsets) {
    for (const q of qset.quantities) {
      if (q.name === quantityName) {
        // `Number(x) || 0` only catches NaN (an unparseable value): an
        // extreme STEP REAL literal (e.g. 1.0E400) parses to Infinity
        // without erroring at the decode boundary, and `Number(Infinity) ||
        // 0` stays Infinity because Infinity is truthy. Left uncaught, that
        // one entity poisons every downstream sum/avg/min/max over the
        // whole result set. Number.isFinite catches NaN and both infinities
        // alike, so a present-but-non-finite value is treated the same as
        // the existing present-but-unparseable case: substituted with 0.
        const n = Number(q.value);
        return Number.isFinite(n) ? n : 0;
      }
    }
  }
  return null;
}

/** The numeric reductions `query --group-by`'s aggregation mode and `schedule --subtotals` share. */
export type NumericAggMode = 'sum' | 'avg' | 'min' | 'max';

/**
 * Reduce a list of numbers to a single sum/avg/min/max, skipping every
 * non-finite entry (`Infinity`, `-Infinity`, `NaN`) so one poisoned value can
 * neither dominate a min/max nor turn a sum into `NaN`. Returns `null` when no
 * finite value was seen (an empty list, or one that is all non-finite), which
 * the caller renders as a blank cell / `null` rather than a fabricated `0`.
 *
 * This is the single numeric core `query --group-by`'s aggregation mode
 * (`outputGroupBy` in `query-output.ts`) and `schedule --subtotals`
 * (`schedule-aggregate.ts`) share, so the two cannot drift from each other.
 *
 * It is NOT what protects the flat, ungrouped `query --sum/--avg/--min/--max`
 * (`outputSum`/`outputAggregation`) from a poisoned value — those read
 * straight from `getQuantityValue`, which already substitutes `0` for a
 * non-finite value at the source, before this function (or its caller) ever
 * sees it. `outputGroupBy` calls `getQuantityValue` too, so by the time its
 * values reach `aggregateFinite` here they have ALREADY been zeroed, not
 * dropped. `schedule-aggregate.ts`'s `computeValues` pre-filters the same
 * way with its own `cellToNumber` (also `Number.isFinite`-guarded) before
 * ever building the array passed in here. In both of today's call sites
 * this function's own `!Number.isFinite(v)` guard is consequently
 * unreachable in practice — a defence in depth, exercised directly by this
 * function's own unit tests, not currently by either caller's inputs.
 */
export function aggregateFinite(values: number[], mode: NumericAggMode): number | null {
  let sum = 0;
  let count = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    sum += v;
    count++;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (count === 0) return null;
  switch (mode) {
    case 'sum':
      return sum;
    case 'avg':
      return sum / count;
    case 'min':
      return min;
    case 'max':
      return max;
  }
}

/**
 * F7: Sort entities by quantity, attribute, or property value.
 * Supports: quantity names, entity attributes (name/type/globalId), PsetName.PropName
 */
export function sortEntities<T extends CliEntityLike>(
  entities: readonly T[],
  sortBy: string,
  descending: boolean,
  bim: CliPropertyQuantityBim,
): T[] {
  const ATTR_KEYS = ['name', 'type', 'globalId', 'globalid', 'description', 'objectType', 'objecttype'];
  const isAttr = ATTR_KEYS.includes(sortBy) || ATTR_KEYS.includes(sortBy.toLowerCase());
  const isDotted = sortBy.includes('.');

  return entities.slice().sort((a, b) => {
    let valA: unknown;
    let valB: unknown;

    if (isAttr) {
      // Sort by entity attribute (alphabetical)
      const lower = sortBy.toLowerCase();
      const key: keyof Pick<CliEntityLike, 'name' | 'type' | 'globalId' | 'description' | 'objectType'> =
        lower === 'globalid' ? 'globalId'
          : lower === 'objecttype' ? 'objectType'
          : lower === 'type' ? 'type'
          : lower === 'description' ? 'description'
          : 'name';
      valA = a[key] ?? '';
      valB = b[key] ?? '';
      const cmp = String(valA).localeCompare(String(valB));
      return descending ? -cmp : cmp;
    } else if (isDotted) {
      // Sort by PsetName.PropName
      const [psetName, propName] = sortBy.split('.', 2);
      const getVal = (e: T): unknown => {
        const props = bim.properties(e.ref);
        const prop = findPropertyInSets<CliPropertyItem>(props, psetName, propName);
        if (prop?.value != null) return prop.value;
        // Also check quantity sets
        const qsets = bim.quantities(e.ref);
        const qty = findQuantityInSets<CliQuantityItem>(qsets, psetName, propName);
        return qty?.value ?? null;
      };
      valA = getVal(a);
      valB = getVal(b);
      if (typeof valA === 'number' && typeof valB === 'number') {
        return descending ? valB - valA : valA - valB;
      }
      const cmp = String(valA ?? '').localeCompare(String(valB ?? ''));
      return descending ? -cmp : cmp;
    } else {
      // Sort by quantity name (numeric)
      const numA = getQuantityValue(bim, a.ref, sortBy) ?? 0;
      const numB = getQuantityValue(bim, b.ref, sortBy) ?? 0;
      return descending ? numB - numA : numA - numB;
    }
  });
}
