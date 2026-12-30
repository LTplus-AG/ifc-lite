/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Wall joins in the viewer (#6232 B2): the store glue behind `wall.place`
 * (an L at every chained corner, a T where a wall ends on another's path) and
 * `wall.moveEndpoint` / wall resize (a dragged corner brings the walls joined
 * there along; every join that touches a moved wall is recomputed).
 *
 * The geometry and the IFC live in `@ifc-lite/create`
 * (`joinWallsInStore`, `reshapeWallsInStore`): pure, metres, storey-local.
 * Here they run inside `recordModellingEdit`, which is all-or-nothing and puts
 * every record written (rewritten bodies and axes, the relationship, the ones
 * it replaces) on the undo stack, so the surrounding transaction makes the
 * lot ONE step. Re-meshing is the caller's: the ids come back.
 *
 * Joins are authored in IFC2X3, IFC4 and IFC4X3 models (D2); an IFC5 / IFCX
 * model keeps its walls unjoined. In a shared room a joiner's wall joins the
 * walls drawn there, and ends on those of the file (`room-wall-joins.ts`).
 */

import { editRefusal } from '@/lib/edit-refusals';
import { refusalFrom, refused, type Refused, type Refusal } from '@/lib/refusal';
import {
  joinWallsInStore,
  readWallJoinRels,
  readWallJoinTarget,
  reshapeWallsInStore,
  resolveWallJoinAnchor,
  UnownedWallError,
  type WallReshape,
  type WallReshapeOptions,
} from '@ifc-lite/create';
import type { StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { ViewerState } from '../index.js';
import { modelUnavailable, mutationRefusal } from '../mutation-permission.js';
import { getModelLengthUnitScale } from '@/lib/length-unit-scale.js';
import { storeyWallAxes } from '@/lib/snap/sources/semantic-walls.js';
import { readModelEditTarget, recordModellingEdit, type ModellingStore } from './mutation-modelling-records.js';
import { isJoinedRoom, ownsRoomRecord, roomWallAxes } from './room-wall-joins.js';

/** Why a model cannot take wall joins at all, or null. */
export function wallJoinRefusal(state: ViewerState, modelId: string): Refusal | null {
  const dataStore = state.models.get(modelId)?.ifcDataStore;
  if (!dataStore) return modelUnavailable(modelId);
  const schema = String(dataStore.schemaVersion ?? 'IFC4').toUpperCase();
  if (schema === 'IFC5' || dataStore.sourceKind === 'tabular' || !dataStore.source || dataStore.source.byteLength === 0) {
    return editRefusal('editRefusal.wallJoinSchema');
  }
  return null;
}

export interface SkippedWallJoin {
  wallId: number;
  reason: string;
  /** The walls meet, but the join would change this wall of a shared file, which only its owner can. */
  sharedFile?: boolean;
}

export interface WallJoinPlacedOutcome {
  ok: true;
  /** The walls the new wall was joined to. */
  joined: number[];
  /** Candidates that did not join, with the reason (a fold-back, walls that do not meet). */
  skipped: SkippedWallJoin[];
}

export type WallJoinOutcome = WallJoinPlacedOutcome | Refused;

/** How far (metres) from a wall's axis a new wall's end may fall and still land ON that wall: a T. */
const PATH_SLACK = 0.001;
/** Walls further than this from an end are not looked at. */
const NEAR = 1;

interface Segment { a: readonly [number, number]; b: readonly [number, number] }

function distanceToSegment(p: readonly [number, number], { a, b }: Segment): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length2 = dx * dx + dy * dy;
  const t = length2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function applyWallJoins(
  draft: StoreEditor,
  dataStore: IfcDataStore,
  partners: ReadonlySet<number>,
  wallId: number,
): { joined: number[]; skipped: SkippedWallJoin[] } {
  const anchor = resolveWallJoinAnchor(dataStore, draft.getMutationView());
  const joined: number[] = [];
  const skipped: SkippedWallJoin[] = [];
  const options = isJoinedRoom(dataStore) ? { ownsRecord: (id: number) => ownsRoomRecord(dataStore, id) } : {};
  for (const partner of partners) {
    // A pair that does not meet (a fold-back, a wall in another frame) is refused before anything is written.
    try {
      joinWallsInStore(draft, dataStore, anchor, partner, wallId, options);
      joined.push(partner);
    } catch (error) {
      skipped.push({
        wallId: partner, reason: error instanceof Error ? error.message : String(error),
        ...(error instanceof UnownedWallError ? { sharedFile: true } : {}),
      });
    }
  }
  return { joined, skipped };
}

/**
 * Join a wall just placed to the walls it meets: `chain` (the walls before it
 * in the same chain, whose ends it starts from or closes on) and any other wall
 * of its storey that an end of it lands on. The new wall is the `b` side, so on
 * a tie the earlier wall runs through the corner.
 */
export function joinPlacedWallIn(
  store: ModellingStore,
  modelId: string,
  storeyId: number,
  wallId: number,
  chain: readonly number[],
): WallJoinOutcome {
  const state = store.getState();
  const dataStore = state.models.get(modelId)?.ifcDataStore;
  const room = !!dataStore && isJoinedRoom(dataStore);
  const refusal = mutationRefusal(state, modelId) ?? (room ? null : wallJoinRefusal(state, modelId));
  if (refusal) return refused(refusal);
  if (!dataStore) return refused(modelUnavailable(modelId));
  const view = state.mutationViews.get(modelId);
  const scale = getModelLengthUnitScale(dataStore);
  const placed = readWallJoinTarget(dataStore, view, wallId, scale);
  if (!placed) return refused(editRefusal('editRefusal.wallJoinBody', { id: String(wallId) }));

  // Chain neighbours first, then the walls an end of this one lands on.
  const partners = new Set<number>(chain.filter((id) => id !== wallId));
  const ends = [placed.wall.start, placed.wall.end];
  const axes = room ? roomWallAxes(state, dataStore, view, storeyId, placed, scale) : storeyWallAxes(dataStore, view, storeyId);
  for (const axis of axes) {
    if (axis.expressId === wallId || partners.has(axis.expressId)) continue;
    const near = ends.map((end) => distanceToSegment(end, axis));
    if (Math.min(...near) > NEAR) continue;
    const other = readWallJoinTarget(dataStore, view, axis.expressId, scale);
    if (!other) continue;
    const reach = (placed.wall.thickness + other.wall.thickness) / 2 + PATH_SLACK;
    if (Math.min(...near) <= reach) partners.add(axis.expressId);
  }
  if (partners.size === 0) return { ok: true, joined: [], skipped: [] };

  try {
    if (!view) {
      // Preview on an unregistered cold target so an all-skipped join or anchor refusal
      // never registers live edit state on an unedited model (#15068).
      const cold = readModelEditTarget(state, modelId);
      if (!cold) return refused(modelUnavailable(modelId));
      const preview = applyWallJoins(cold.editor, dataStore, partners, wallId);
      if (preview.joined.length === 0) return { ok: true, joined: [], skipped: preview.skipped };
    }
    const { joined, skipped } = recordModellingEdit(store, modelId, (_methods, draft) =>
      applyWallJoins(draft, dataStore, partners, wallId));
    return { ok: true, joined, skipped };
  } catch (error) {
    return refused(refusalFrom(error));
  }
}

export type WallReshapeOutcome =
  | { ok: true; /** Every wall whose geometry was written: the ones to re-mesh. */ walls: number[]; droppedJoins: number }
  | Refused;

/**
 * Give walls new axis ends (metres, storey-local) and keep the joins that
 * touch them current, as one recorded edit tagged `batchId`.
 */
export function reshapeWallsIn(
  store: ModellingStore,
  modelId: string,
  edits: readonly WallReshape[],
  options: WallReshapeOptions,
  batchId?: string,
): WallReshapeOutcome {
  const state = store.getState();
  const denial = mutationRefusal(state, modelId);
  if (denial) return refused(denial);
  const dataStore = state.models.get(modelId)?.ifcDataStore;
  if (!dataStore) return refused(modelUnavailable(modelId));
  try {
    if (!state.mutationViews.has(modelId)) {
      const cold = readModelEditTarget(state, modelId);
      if (!cold) return refused(modelUnavailable(modelId));
      const anchor = resolveWallJoinAnchor(dataStore, cold.view);
      reshapeWallsInStore(cold.editor, dataStore, anchor, edits, options);
    }
    const result = recordModellingEdit(store, modelId, (_methods, draft) => {
      const anchor = resolveWallJoinAnchor(dataStore, draft.getMutationView());
      return reshapeWallsInStore(draft, dataStore, anchor, edits, options);
    }, batchId);
    return { ok: true, walls: result.walls, droppedJoins: result.droppedRelIds.length };
  } catch (error) {
    return refused(refusalFrom(error));
  }
}

/** The walls joined to any of `wallIds` (not those themselves): the ones a change to `wallIds` re-cuts. */
export function joinedPartnersOf(state: ViewerState, modelId: string, wallIds: readonly number[]): number[] {
  const dataStore = state.models.get(modelId)?.ifcDataStore;
  if (!dataStore) return [];
  const view = state.mutationViews.get(modelId) ?? null;
  const own = new Set(wallIds);
  const partners = new Set<number>();
  for (const rel of readWallJoinRels(dataStore, view, own)) {
    for (const id of [rel.relatingId, rel.relatedId]) if (!own.has(id)) partners.add(id);
  }
  return [...partners];
}
