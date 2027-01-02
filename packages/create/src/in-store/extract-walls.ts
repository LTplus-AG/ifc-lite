/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pull every wall axis on a given storey from a parsed `IfcDataStore`
 * plus an optional overlay (`MutablePropertyView`-style new-entities
 * map). The resulting 2D segments feed `detectEnclosedAreas`.
 *
 * Two extraction strategies, tried in order:
 *
 *   1. **Axis representation** (preferred).
 *      `IfcShapeRepresentation` with `RepresentationIdentifier = 'Axis'`
 *      is the standard way authoring tools (Revit, ArchiCAD, etc.) ship
 *      a wall's centreline. Items are usually `IfcPolyline` (2 points →
 *      start, end) or `IfcTrimmedCurve` (treated as polyline endpoints).
 *      The endpoints are read in storey-local space, walked through the
 *      placement chain, and projected to the storey-floor plane.
 *
 *   2. **Body fallback — placement + IfcRectangleProfileDef.XDim**.
 *      Matches the convention emitted by `addWallToStore` /
 *      `IfcCreator.addIfcWall`: placement origin = wall Start,
 *      RefDirection = wall axis, profile XDim = wall length. Used for
 *      walls authored in the Model workspace or anything else that
 *      mirrors that shape.
 *
 * Walls that match neither shape are skipped with a recorded reason —
 * `WallExtractionResult.skipped[]` carries `{ wallId, reason }` so
 * callers (and the viewer's Room tool) can surface why a wall
 * didn't contribute to the planar graph.
 */

import {
  EntityExtractor,
  extractMaterialsOnDemand,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { writeExplicitDebug } from './stderr-log.js';
import type { Segment } from './auto-space-detect.js';
import { elementLengthUnitScale } from './element-length-unit.js';
import { safeLengthUnitScale } from './length-unit-scale.js';
import {
  storeyPlacementChain,
  type OverlayWallReader,
} from './placement-frame.js';
import {
  buildRelatingChildrenIndex,
  createOverlayLookup,
  effectiveMemberType,
  type OverlayLookup,
} from './spatial-children.js';
import {
  computeWallBodyThickness,
  extractWallAxisFromSource,
  gatherExtrudedFootprint,
  type WallExtractLogger,
  type WallSkipReason,
} from './extract-walls-footprint.js';
import { resolveEntityTypeName } from './extract-walls-representations.js';

export type { OverlayWallReader };
export { gatherExtrudedFootprint, resolveEntityTypeName };
// Moved to `space-footprints.ts` (rings, #6232 A4b); kept here for its callers.
export { existingSpaceFootprintsByStorey } from './space-footprints.js';

export interface WallSkip {
  wallId: number;
  reason: WallSkipReason;
}

export interface WallExtractionResult {
  segments: Segment[];
  /** Wall expressIds that contributed an axis segment. */
  contributingWallIds: number[];
  /**
   * Per-segment wall thickness in metres (parallel to `segments` /
   * `contributingWallIds`), from the wall's material layer set; `undefined`
   * when the wall carries no resolvable layer thickness. Used to inset the
   * centreline footprint to a net (inner-face) area.
   */
  wallThicknesses: (number | undefined)[];
  /** Walls dropped by the extractor, with the reason. */
  skipped: WallSkip[];
  /** Best-effort total wall count visible on the storey (existing + overlay). */
  considered: number;
  /**
   * Length-unit scale that was applied to the extracted segments
   * (e.g. `0.001` for a millimetre model). Reported so callers can
   * scale their snap tolerance / min area to match.
   */
  lengthUnitScale: number;
}

export interface ExtractWallSegmentsOptions {
  /**
   * When true, the extractor emits `console.debug` messages for the
   * containment scan + per-wall extraction step. Useful for diagnosing
   * "no enclosed regions detected" in the Room tool's Auto.
   */
  debug?: boolean;
  /**
   * Additional element types to treat as space dividers. Defaults to
   * the standard wall set; pass extras here to broaden coverage on
   * unusual models. Names are case-insensitive (`'IfcMember'` etc.).
   */
  extraDividerTypes?: string[];
}

/**
 * Element types treated as "wall-like" dividers by default. Extends
 * the obvious walls with curtain walls (often the only divider on a
 * storey full of glazing), virtual walls (used by IFC exports for
 * hypothetical room boundaries), and plates / members (used as
 * partition panels in some pre-fab workflows). Callers can extend
 * via `options.extraDividerTypes` for vendor-specific cases.
 */
const DEFAULT_DIVIDER_TYPES = new Set([
  'ifcwall',
  'ifcwallstandardcase',
  'ifcwallelementedcase',
  'ifccurtainwall',
  'ifcvirtualelement',
  'ifcplate',
  'ifcmember',
  'ifcrailing',
]);

export function isDefaultRoomDivider(type: string): boolean {
  return DEFAULT_DIVIDER_TYPES.has(type.toLowerCase());
}

export function extractWallSegmentsForStorey(
  store: IfcDataStore,
  storeyExpressId: number,
  overlay?: OverlayWallReader,
  options: ExtractWallSegmentsOptions = {},
): WallExtractionResult {
  const segments: Segment[] = [];
  const contributing: number[] = [];
  const wallThicknesses: (number | undefined)[] = [];
  const skipped: WallSkip[] = [];
  const debug = !!options.debug;
  const log = debug ? (...args: unknown[]) => writeExplicitDebug('[extract-walls]', ...args) : () => {};

  // Resolve the model's length unit so the segments we hand to the
  // detector are always in METRES — without this a millimetre model
  // would produce coords like (31614, 23345) and the panel's
  // metre-based snap tolerance would be effectively zero.
  // Deliberately NOT claiming the case is covered: extractLengthUnitScale
  // returns 1.0 in band rather than throwing, so a missing IFCPROJECT or
  // UnitsInContext, or a malformed unit declaration, never reaches
  // `safeLengthUnitScale`'s catch — it sees only a THROWN failure or a
  // non-finite/non-positive return. Those paths are no longer silent
  // (#2104: `warnUnknownUnit` in parser/src/unit-extractor.ts warns once
  // per model). Still NOT supported: telling "unknown" from "genuinely
  // metres" here — both arrive as 1.0, and a warning is not branchable.
  // That needs null from a function with 7+ callers; not done, anywhere.
  const fileScale = store.source
    ? safeLengthUnitScale(store.source, store.entityIndex, 'extractWallSegmentsForStorey') ?? 1.0
    : 1.0;
  // The storey's walls are in the unit of its own project (#14634).
  const lengthUnitScale = elementLengthUnitScale(store, storeyExpressId, fileScale);
  log(`length unit scale = ${lengthUnitScale} (raw → metres)`);

  if (!store.source) {
    log('no source bytes on data store — extraction cannot run');
    return { segments, contributingWallIds: contributing, wallThicknesses, skipped, considered: 0, lengthUnitScale: fileScale };
  }
  if (lengthUnitScale === null) {
    log('the length unit of the storey\'s project cannot be read');
    return { segments, contributingWallIds: contributing, wallThicknesses, skipped, considered: 0, lengthUnitScale: fileScale };
  }

  const dividerTypes = new Set(DEFAULT_DIVIDER_TYPES);
  if (options.extraDividerTypes) {
    for (const t of options.extraDividerTypes) dividerTypes.add(t.toLowerCase());
  }

  const extractor = new EntityExtractor(store.source);
  const lookup = createOverlayLookup(overlay);
  const dividerIds = collectDividerIdsOnStorey(store, extractor, lookup, storeyExpressId, dividerTypes, log);
  log(`storey #${storeyExpressId}: ${dividerIds.length} contained divider element(s)`);

  // Segments are emitted in the STOREY frame, so composition of each
  // element's PlacementRelTo chain stops as soon as it reaches the storey's
  // own placement chain. See `frameInStoreyFrame`.
  const storeyChain = storeyPlacementChain(store, extractor, overlay, storeyExpressId);

  for (const id of dividerIds) {
    // Created dividers have no source bytes; the overlay loop below reads them.
    if (lookup.createdType(id) !== undefined) continue;
    const result = extractWallAxisFromSource(store, extractor, overlay, id, storeyChain, log);
    if (result.segment) {
      segments.push(scaleSegment(result.segment, lengthUnitScale));
      contributing.push(id);
      wallThicknesses.push(
        computeWallBodyThickness(store, extractor, overlay, id, result.segment, storeyChain, lengthUnitScale)
          ?? wallThicknessFromMaterial(store, id),
      );
    } else {
      skipped.push({ wallId: id, reason: result.reason ?? 'no-axis-or-rect-profile' });
    }
  }

  let overlayCount = 0;
  if (overlay) {
    // Only the created dividers the spatial walk found on THIS storey: it
    // indexes overlay-created IfcRelContainedInSpatialStructure too, and every
    // authoring path writes one. Taking all of getNewEntities() made a wall
    // authored on one storey a room boundary on every storey (#5642).
    const onStorey = new Set(dividerIds);
    for (const ent of overlay.readNewEntities?.() ?? overlay.getNewEntities()) {
      if (!onStorey.has(ent.expressId)) continue;
      // Effective class: a created wall retyped away is not a divider (#5249).
      if (!dividerTypes.has((lookup.retypeOf(ent.expressId) ?? ent.type).toLowerCase())) continue;
      overlayCount++;
      const result = extractWallAxisFromSource(store, extractor, overlay, ent.expressId, storeyChain, log);
      if (result.segment) {
        // Overlay walls are authored via addWallToStore, which writes the
        // file's native length unit like the source (#6232): scale them too.
        segments.push(scaleSegment(result.segment, lengthUnitScale));
        contributing.push(ent.expressId);
        wallThicknesses.push(
          computeWallBodyThickness(store, extractor, overlay, ent.expressId, result.segment, storeyChain, lengthUnitScale),
        );
      } else {
        skipped.push({ wallId: ent.expressId, reason: result.reason ?? 'no-axis-or-rect-profile' });
      }
    }
    if (overlayCount > 0) log(`overlay walls considered: ${overlayCount}`);
  }

  if (debug) {
    log(`segments=${segments.length} contributing=${contributing.length} skipped=${skipped.length}`);
    if (skipped.length > 0) {
      const reasonCounts = skipped.reduce<Record<string, number>>((acc, s) => {
        acc[s.reason] = (acc[s.reason] ?? 0) + 1;
        return acc;
      }, {});
      log('skip reasons:', reasonCounts);
      log('first few skipped:', skipped.slice(0, 8));
    }
  }

  return {
    segments,
    contributingWallIds: contributing,
    wallThicknesses,
    skipped,
    // dividerIds already holds the created dividers on this storey (#5642).
    considered: dividerIds.length,
    lengthUnitScale,
  };
}

/**
 * Total thickness (metres) of a wall's material layer set, or `undefined` when
 * the wall has no resolvable layers. The material resolver already scales layer
 * thicknesses to metres, so no further unit conversion is applied.
 */
function wallThicknessFromMaterial(store: IfcDataStore, wallId: number): number | undefined {
  const info = extractMaterialsOnDemand(store, wallId);
  const layers = info?.layers;
  if (!layers || layers.length === 0) return undefined;
  let total = 0;
  for (const layer of layers) total += layer.thickness ?? 0;
  return total > 0 ? total : undefined;
}

function scaleSegment(seg: Segment, scale: number): Segment {
  if (scale === 1) return seg;
  return {
    a: [seg.a[0] * scale, seg.a[1] * scale],
    b: [seg.b[0] * scale, seg.b[1] * scale],
  };
}

function isDividerType(type: string, dividerTypes: Set<string>): boolean {
  return dividerTypes.has(type.toLowerCase());
}

function collectDividerIdsOnStorey(
  store: IfcDataStore,
  extractor: EntityExtractor,
  lookup: OverlayLookup,
  storeyId: number,
  dividerTypes: Set<string>,
  log: WallExtractLogger,
): number[] {
  const ids: number[] = [];
  const seen = new Set<number>();
  if (!store.source) return ids;

  // Build relating → related-children indices ONCE, then walk in O(1) per
  // parent. Previously each `descendAggregate` / `walkContainmentInto`
  // call walked every IfcRelAggregates / IfcRelContainedInSpatialStructure
  // entity in the file looking for one with the right relating id —
  // O(R·N) total in the number of rels and parents visited.
  const aggregateChildren = buildRelatingChildrenIndex(
    store, extractor, lookup, 'IFCRELAGGREGATES', 4, 5,
  );
  const containmentChildren = buildRelatingChildrenIndex(
    store, extractor, lookup, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', 5, 4,
  );

  const visitMember = (memberId: number) => {
    if (seen.has(memberId)) return;
    const memberType = effectiveMemberType(store, lookup, memberId);
    if (memberType && isDividerType(memberType, dividerTypes)) {
      seen.add(memberId);
      ids.push(memberId);
      return;
    }
    // Member is a sub-structure (IfcSpace, IfcBuildingPart, …);
    // descend through its IfcRelAggregates / contained children too.
    descendAggregate(memberId);
  };

  const descendAggregate = (parentId: number) => {
    // Avoid revisiting parents we've already walked (cycles are
    // theoretically possible in malformed IFC).
    if (seen.has(parentId)) return;
    seen.add(parentId);
    // Anything `IfcRelContainedInSpatialStructure`-anchored to this
    // sub-structure should still be reachable.
    const contained = containmentChildren.get(parentId);
    if (contained) for (const m of contained) visitMember(m);
    // And recurse through aggregation.
    const agg = aggregateChildren.get(parentId);
    if (agg) for (const c of agg) visitMember(c);
  };

  // Mark the storey itself as seen but DON'T push it (we want its
  // children, not the storey id).
  seen.add(storeyId);
  const storeyContained = containmentChildren.get(storeyId);
  if (storeyContained) for (const m of storeyContained) visitMember(m);

  // Some authoring tools attach elements via IfcRelAggregates to the
  // storey instead of containment (or in addition). Walk both
  // unconditionally to keep coverage broad.
  const storeyAgg = aggregateChildren.get(storeyId);
  if (storeyAgg) for (const c of storeyAgg) visitMember(c);

  log(`collected ${ids.length} divider candidate(s) — types: ${[...dividerTypes].join(', ')}`);
  return ids;
}
