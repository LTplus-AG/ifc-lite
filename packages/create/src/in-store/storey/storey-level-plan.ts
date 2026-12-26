/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Plan a storey re-level (#9013): an elevation edit moves one storey, a
 * floor-to-floor edit moves every storey above by the same delta. Geometry
 * follows: everything a moved storey holds moves with it, and nothing else
 * moves.
 *
 * The plan is a placement tree problem. Each affected product has an INTENT,
 * the world-Z delta it must end up with: its storey's delta for contents of
 * a moved storey, zero for everything else that hangs from a moved
 * placement. Walking placements parents-first, each placement is written
 * with `intent − inherited`, where `inherited` is what its moved ancestors
 * already carry. So:
 *
 * - contents hanging from the storey placement (everything the viewer
 *   authors) need no write of their own;
 * - contents placed relative to the building or the world, common in
 *   third-party files, get their own root placement lifted;
 * - a product of another storey that hangs from a moved placement is
 *   compensated, so it stays where it is;
 * - a placement two products share with different intents is refused.
 *
 * Every write is a fresh point and axis placement (`storey-placement.ts`).
 */

import { effectiveReferencers } from '@ifc-lite/export';
import { StoreEditor } from '@ifc-lite/mutations';
import { walkPlacementChain } from '@ifc-lite/data';
import { refId, type Vec3 } from '../host-geometry-frame.js';
import { isPlaceholderFallbackStorey, sortedBuildingSiblings, splitCollapsedPairRefusal } from './storey-placement-order.js';
import {
  crossStoreyRefusal, siblingStoreys, walkStoreyContents, storeyNeighbour, storeyRecord, storeyTooLarge,
  STOREY_CONTENT_LIMIT, type StoreyInventory, type StoreyRecord,
} from './storey-model.js';
import { recordStoreyPlanningWork } from './storey-planning-diagnostics.js';
import { recordStoreyPlanAttachments } from './storey-plan-attachments.js';
import { storeyStateFingerprint } from './storey-fingerprint.js';
import { storeyPlanningInventory } from './storey-planning-inventory.js';
import { readPlacementLeaf, worldLiftInParent, type PlacementLeaf } from './storey-placement.js';
import { planStoreyDependents, type AttachedHeightChange, type StairRefit, type WallHeightChange } from './storey-dependents.js';
import type { RailingRefit } from '../railing-stair-refit.js';
import { writeStoreyLevelPlan } from './storey-level-write.js';
import { dryRunTransaction } from './storey-dry-run.js';
import {
  MIN_STOREY_SPACING, StoreyEditRefusedError, describeElevation, describeLength, type StoreyNotice, type StoreyRefusal,
} from './storey-validation.js';

export type StoreyLevelEdit =
  /** Move this storey to `Elevation` metres; storeys above stay where they are. */
  | { readonly kind: 'elevation'; readonly storeyId: number; readonly Elevation: number }
  /** Make this storey's floor-to-floor height `Height` metres; every storey above shifts. */
  | { readonly kind: 'floorHeight'; readonly storeyId: number; readonly Height: number };

export interface StoreyMove {
  readonly expressId: number;
  readonly Name: string;
  /** Metres. */
  readonly from: number;
  readonly to: number;
  /** IfcBuildingStorey.Elevation to write, file units. */
  readonly elevationAttribute: number;
}

export interface PlacementWrite {
  readonly leaf: PlacementLeaf;
  /** Offset in the parent's frame, file units. */
  readonly offset: Vec3;
  /** The products whose ObjectPlacement this is. */
  readonly owners: readonly number[];
}

/** A changed floor-to-floor gap, metres. Dependent elements (walls, stairs) read these. */
export interface SpacingChange {
  readonly lowerId: number;
  readonly upperId: number;
  readonly from: number;
  readonly to: number;
}

export interface StoreyLevelPlan {
  readonly edit: StoreyLevelEdit;
  readonly storeys: readonly StoreyMove[];
  readonly placements: readonly PlacementWrite[];
  /** Every product whose world position changes (for re-meshing), storeys excluded. */
  readonly moved: readonly number[];
  /** Products another storey owns that hang from a moved placement and are held in place. */
  readonly held: readonly number[];
  readonly spacing: readonly SpacingChange[];
  /** Walls attached to a storey above (or a slab) whose height follows it. */
  readonly walls: readonly WallHeightChange[];
  /** Columns, beams, members and curtain walls whose top follows their attachment (#9296). */
  readonly attached: readonly AttachedHeightChange[];
  /** Stairs refit so the top tread still lands on their storey. */
  readonly stairs: readonly StairRefit[];
  /** Railings that run up a refit stair, stretched with it. */
  readonly railings: readonly RailingRefit[];
  /** Elements a person counts as moving: openings and aggregated parts excluded. */
  readonly movedElementCount: number;
  readonly refusals: readonly StoreyRefusal[];
  readonly notices: readonly StoreyNotice[];
  /**
   * The reviewed state of what the writes start from: the moved storeys and
   * every written placement's chain (points, axes, directions). An edit to
   * any of them after review makes the plan stale.
   */
  readonly fingerprint: string;
}

const EPS = 1e-9;

function emptyPlan(edit: StoreyLevelEdit, refusals: StoreyRefusal[]): StoreyLevelPlan {
  return { edit, storeys: [], placements: [], moved: [], held: [], spacing: [], walls: [], attached: [], stairs: [], railings: [], movedElementCount: 0, refusals, notices: [], fingerprint: '' };
}

/** Neighbour checks for one storey shifted by `delta` metres to `target` Elevation. */
function neighbourRefusals(storey: StoreyRecord, target: number, below: StoreyRecord | null, above: StoreyRecord | null): StoreyRefusal[] {
  const refusals: StoreyRefusal[] = [];
  const delta = target - storey.elevation;
  const placedTarget = storey.placementElevation + delta;
  const check = (neighbour: StoreyRecord | null, gap: number, side: 'below' | 'above') => {
    if (!neighbour || gap >= MIN_STOREY_SPACING) return;
    const crossing = gap <= -MIN_STOREY_SPACING;
    const physicalGap = Math.abs(neighbour.placementElevation - storey.placementElevation);
    const elevDisagrees = storey.usesPlacementElevation
      && Math.abs((neighbour.placementElevation - storey.placementElevation) - (neighbour.elevation - storey.elevation)) > 1e-3;
    const crossingMessage = elevDisagrees
      ? `${storey.Name} shifted by ${describeLength(Math.abs(delta))} would pass ${neighbour.Name} ${side} it (current gap ${describeLength(physicalGap)})`
      : `${storey.Name} at ${describeElevation(target)} would pass ${neighbour.Name} (${describeElevation(neighbour.elevation)}) ${side} it`;
    refusals.push({
      code: crossing ? 'crossing' : 'spacing',
      message: crossing
        ? crossingMessage
        : `${storey.Name} at ${describeElevation(target)} would leave no height between it and ${neighbour.Name}`,
      params: { storey: storey.Name, neighbour: neighbour.Name, elevation: target, neighbourElevation: neighbour.elevation, side },
    });
  };
  check(below, below ? placedTarget - below.placementElevation : 0, 'below');
  check(above, above ? above.placementElevation - placedTarget : 0, 'above');
  return refusals;
}

/** The storey deltas (metres) an edit asks for, or the refusals that stop it. */
function storeyDeltas(inventory: StoreyInventory, edit: StoreyLevelEdit): Map<number, number> | StoreyRefusal[] {
  const storey = inventory.storeys.find((candidate) => candidate.expressId === edit.storeyId);
  if (!storey) return [{ code: 'notFound', message: `#${edit.storeyId} is not a live IfcBuildingStorey in this model` }];
  const below = storeyNeighbour(inventory, storey.expressId, -1);
  const above = storeyNeighbour(inventory, storey.expressId, 1);
  if (edit.kind === 'elevation') {
    if (!Number.isFinite(edit.Elevation)) return [{ code: 'invalidValue', message: 'Enter an elevation in metres' }];
    const refusals = neighbourRefusals(storey, edit.Elevation, below, above);
    return refusals.length ? refusals : new Map([[storey.expressId, edit.Elevation - storey.elevation]]);
  }
  if (storey.parentId === null) {
    return [{
      code: 'dependent', elementIds: [storey.expressId],
      message: `${storey.Name} is not aggregated under a building, so there is no sequence of storeys above it to shift; edit its elevation instead`,
      params: { storey: storey.Name },
    }];
  }
  if (!above) {
    return [{ code: 'topStorey', message: `${storey.Name} is the top storey: there is no storey above to measure its height to`, params: { storey: storey.Name } }];
  }
  if (!Number.isFinite(edit.Height)) return [{ code: 'invalidValue', message: 'Enter a height in metres' }];
  if (edit.Height < MIN_STOREY_SPACING) {
    return [{
      code: 'spacing',
      message: `A floor-to-floor height of ${describeLength(edit.Height)} would leave no height between ${storey.Name} and ${above.Name}`,
      params: { storey: storey.Name, neighbour: above.Name, height: edit.Height },
    }];
  }
  const delta = edit.Height - (above.placementElevation - storey.placementElevation);
  // Every strictly higher storey in the same building; equal-height peers and other buildings stay.
  const siblings = siblingStoreys(inventory, storey.expressId);
  return new Map(siblings.filter((moved) => moved.placementElevation > storey.placementElevation).map((moved) => [moved.expressId, delta]));
}

export interface StoreyLevelPlanOptions {
  /**
   * Run the complete write in a discarded draft so a late refusal (an opening
   * above a wall's new top, a waist that no longer fits) is reported by the
   * plan itself. Default true; the apply path re-plans inside its own
   * transaction and skips it.
   */
  readonly dryRun?: boolean;
}

export function planStoreyLevelEdit(inventory: StoreyInventory, edit: StoreyLevelEdit, options: StoreyLevelPlanOptions = {}): StoreyLevelPlan {
  const deltas = storeyDeltas(inventory, edit);
  if (Array.isArray(deltas)) return emptyPlan(edit, deltas);
  if ([...deltas.values()].every((delta) => Math.abs(delta) < EPS)) return emptyPlan(edit, []);
  const splitPair = splitCollapsedPairRefusal(inventory, deltas);
  if (splitPair) return emptyPlan(edit, [splitPair]);

  // Enforce the public walk budget before constructing any detailed index.
  for (const storeyId of deltas.keys()) if (!walkStoreyContents(inventory, storeyId)) {
    return emptyPlan(edit, [storeyTooLarge(storeyRecord(inventory, storeyId))]);
  }
  const { reader, scale } = inventory;
  const planning = storeyPlanningInventory(inventory);
  const inventoryProducts = planning.inventoryProducts;
  const detailed = new Set<number>();
  const storeyIds = new Set(inventory.storeys.map(storey => storey.expressId));
  const refusals: StoreyRefusal[] = [];
  /** World-Z delta each product must end with, file units. */
  const intent = new Map<number, number>();
  const contents = new Map<number, Set<number>>();
  /** Products whose storey keeps a shared placeholder placement, so they must lift directly. */
  const placeholderContents = new Set<number>();
  for (const [storeyId, delta] of deltas) {
    const record = storeyRecord(inventory, storeyId);
    const native = delta / scale;
    const keepPlaceholder = isPlaceholderFallbackStorey(record);
    intent.set(storeyId, keepPlaceholder ? 0 : native);
    const walked = planning.walks.get(storeyId);
    if (!walked || walked.contents.size > STOREY_CONTENT_LIMIT) return emptyPlan(edit, [storeyTooLarge(record)]);
    const held = walked.contents;
    // A product another storey contains, hosted here, comes apart unless its storey moves by as much.
    const apart = new Map([...walked.foreign].filter(([, own]) => Math.abs((deltas.get(own) ?? 0) - delta) > EPS));
    const split = crossStoreyRefusal(inventory, record, apart);
    if (split) refusals.push(split);
    contents.set(storeyId, held);
    for (const id of held) {
      if (!intent.has(id)) intent.set(id, native);
      if (keepPlaceholder) placeholderContents.add(id);
    }
  }

  const referencers = effectiveReferencers(inventory.store, inventory.view);
  const placementOf = (product: number): number | null => planning.index.get(product)?.placement ?? refId(reader.entity(product)?.attributes[5]);
  // The inventory retains the effective local/grid parent topology.
  const parentOf = (placement: number): number | null => planning.parents.get(placement) ?? null;
  const chainOf = (placement: number): readonly number[] => walkPlacementChain(placement, parentOf).ids;

  const nodeIntent = new Map<number, number>();
  const owners = new Map<number, number[]>();
  const conflicts = new Set<number>();
  const unplaced: number[] = [];
  const claim = (product: number) => {
    if (!storeyIds.has(product)) detailed.add(product);
    const target = intent.get(product)!;
    const placement = placementOf(product);
    if (placement === null) {
      const representation = reader.entity(product)?.attributes[6];
      if (Math.abs(target) > EPS && representation !== null && representation !== undefined) unplaced.push(product);
      return;
    }
    owners.set(placement, [...(owners.get(placement) ?? []), product]);
    const previous = nodeIntent.get(placement);
    if (previous !== undefined && Math.abs(previous - target) > EPS) conflicts.add(placement);
    nodeIntent.set(placement, previous ?? target);
  };
  for (const product of intent.keys()) {
    if (storeyIds.has(product) || placeholderContents.has(product) || planning.index.get(product)?.exceptional !== false) claim(product);
  }

  const written = new Map<number, number>();
  const solve = () => {
    written.clear();
    const order = [...nodeIntent.keys()].map((id) => ({ id, chain: chainOf(id) })).sort((a, b) => a.chain.length - b.chain.length);
    for (const { id, chain } of order) {
      let inherited = 0;
      for (const ancestor of chain.slice(1)) inherited += written.get(ancestor) ?? 0;
      const own = nodeIntent.get(id)! - inherited;
      if (Math.abs(own) > EPS) written.set(id, own);
    }
  };
  // Compensating a newly reached product can only add writes below it, so a
  // few rounds settle any real file; the bound keeps a pathological one finite.
  for (let round = 0; round < 8; round++) {
    solve();
    const reached = planning.reached([...written.keys()]);
    const fresh = reached.filter((product) => !intent.has(product));
    if (fresh.length === 0) break;
    for (const product of fresh) { intent.set(product, 0); claim(product); }
  }

  if (unplaced.length) {
    refusals.push({ code: 'unplaced', elementIds: unplaced, message: `${unplaced.length} element(s) have geometry but no placement, so they cannot move with the storey` });
  }
  if (conflicts.size) {
    const shared = [...conflicts].flatMap((placement) => owners.get(placement) ?? []);
    refusals.push({ code: 'sharedPlacement', elementIds: shared, message: `${shared.length} element(s) share one placement with elements on another storey, so moving one would move the other` });
  }

  const placements: PlacementWrite[] = [];
  const unreadable: number[] = [];
  for (const [placementId, delta] of written) {
    const leaf = readPlacementLeaf(reader, placementId);
    const offset = leaf ? worldLiftInParent(reader, leaf.parentId, delta) : null;
    if (!leaf || !offset) { unreadable.push(...(owners.get(placementId) ?? [placementId])); continue; }
    placements.push({ leaf, offset, owners: owners.get(placementId) ?? [] });
  }
  if (unreadable.length) {
    refusals.push({ code: 'unreadablePlacement', elementIds: unreadable, message: `${unreadable.length} element(s) have a placement that cannot be read, so they cannot be moved safely` });
  }

  const storeys: StoreyMove[] = [...deltas].map(([storeyId, delta]) => {
    const record = storeyRecord(inventory, storeyId);
    const base = record.elevationAttribute ?? record.elevation / scale;
    return { expressId: storeyId, Name: record.Name, from: record.elevation, to: record.elevation + delta, elevationAttribute: base + delta / scale };
  });
  const moved = [...intent].filter(([id, delta]) => Math.abs(delta) > EPS && !storeyIds.has(id)).map(([id]) => id);
  const held = [...intent].filter(([id, delta]) => Math.abs(delta) <= EPS && !storeyIds.has(id)).map(([id]) => id);
  let movedElementCount = 0;
  for (const storeyId of contents.keys()) movedElementCount += planning.counts.get(storeyId) ?? 0;

  for (const products of planning.dependentCandidates(inventory, deltas).values()) for (const id of products) detailed.add(id);
  const dependents = planStoreyDependents(inventory, deltas);
  refusals.push(...dependents.refusals);
  const plan: StoreyLevelPlan = {
    edit, storeys, placements, moved, held, spacing: spacingChanges(inventory, deltas),
    walls: dependents.walls, attached: dependents.attached, stairs: dependents.stairs, railings: dependents.railings,
    movedElementCount, refusals, notices: dependents.notices,
    // Resized elements, refit stairs and their railings are pinned as reviewed too.
    fingerprint: storeyStateFingerprint(
      reader, referencers,
      [
        ...deltas.keys(), ...dependents.walls.map((wall) => wall.wallId), ...dependents.attached.map((element) => element.elementId),
        ...dependents.stairs.flatMap((stair) => [stair.stairId, stair.flightId]), ...dependents.railings.map((railing) => railing.railingId),
      ],
      placements.map(({ leaf }) => leaf.placementId),
    ),
  };
  const refresh = planning.refreshCandidates(moved, dependents.walls.map(wall => wall.wallId));
  for (const id of refresh.keys()) detailed.add(id);
  recordStoreyPlanAttachments(plan, refresh);
  if (refusals.length === 0 && options.dryRun !== false) {
    const late = dryRunRefusal(inventory, plan);
    if (late) refusals.push(late);
  }
  recordStoreyPlanningWork(plan, { inventoryProducts, detailedProducts: detailed.size });
  return plan;
}

/** Write the plan into a draft that is never published; report what stopped it. */
function dryRunRefusal(inventory: StoreyInventory, plan: StoreyLevelPlan): StoreyRefusal | null {
  try {
    dryRunTransaction(inventory.view, (draft) => writeStoreyLevelPlan(inventory.store, new StoreEditor(inventory.store, draft), plan));
    return null;
  } catch (error) {
    if (error instanceof StoreyEditRefusedError && error.refusals[0]) return error.refusals[0];
    return { code: 'dependent', message: error instanceof Error ? error.message : String(error) };
  }
}

function spacingChanges(inventory: StoreyInventory, deltas: ReadonlyMap<number, number>): SpacingChange[] {
  const changes: SpacingChange[] = [];
  const at = (storey: StoreyRecord) => storey.placementElevation + (deltas.get(storey.expressId) ?? 0);
  // Only storeys of one building form a sequence; unaggregated ones have no gaps.
  const parents = new Set(inventory.storeys.map((storey) => storey.parentId).filter((id) => id !== null));
  for (const parentId of parents) {
    // Gaps are measured between consecutive storeys of one building.
    const storeys = sortedBuildingSiblings(inventory, parentId);
    for (let i = 0; i + 1 < storeys.length; i++) {
      const lower = storeys[i], upper = storeys[i + 1];
      const from = upper.placementElevation - lower.placementElevation, to = at(upper) - at(lower);
      if (Math.abs(to - from) > EPS) changes.push({ lowerId: lower.expressId, upperId: upper.expressId, from, to });
    }
  }
  return changes;
}
