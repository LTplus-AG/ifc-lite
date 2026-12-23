/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How far an element moved up or down since a clash run read it (#14575).
 *
 * Exploded lifts whole storeys by moving their meshes in place, so everything a
 * run stored (`Clash.bounds`, the kept element copies) stays at the height the
 * run saw. The run therefore records the lift its geometry carried, and focus
 * moves what it reads from the run by the difference to the lift applied now.
 * Only lifted elements have an entry: in Stacked the record is empty.
 */

import type { AABB, ClashElementRef } from '@ifc-lite/clash';
import { currentLevelYForModels } from '@/lib/level-arrival';
import { hasOpfsFlatEntity } from '@/services/opfs-cache/opfs-analysis-backing';
import type { ViewerState } from '@/store';

type LevelState = Pick<ViewerState, 'models' | 'appliedEntityLevelOffsets'>;
type ShiftState = LevelState & Pick<ViewerState, 'appliedStoreyOffsets' | 'resolveGlobalIdInModel'>;

type Lift = ReadonlyMap<number, number>;
/** Runs still reading, keyed by federation identity. `applied` reaches stores and meshes, so it must not outlive the run. */
const readingLifts = new WeakMap<object, { lift: Lift; applied: LevelState['appliedEntityLevelOffsets'] }>();
/** Numbers only, as a result can outlive its models. Keyed by the settled run's federation identity, then by its result. */
const detectedLifts = new WeakMap<object, Lift>();

/** Record the lift of the geometry a run reads, from the `state` it started reading in. `native`: ids read back from storage, which holds no lift. */
export function rememberDetectedLift(run: object, state: LevelState, native: Iterable<number> = []): void {
  const lift = currentLevelYForModels(state.models, state.appliedEntityLevelOffsets);
  if (lift.size > 0) for (const id of native) lift.delete(id);
  readingLifts.set(run, { lift, applied: state.appliedEntityLevelOffsets });
}

/** Whether no storey has moved since the run started reading. */
export function detectedLiftHolds(run: object, state: LevelState): boolean {
  return readingLifts.get(run)?.applied === state.appliedEntityLevelOffsets;
}

/**
 * Call once the run has read its last geometry; without it the result gets no record. If a storey moved
 * meanwhile, what the run stored has no one height, so its record is dropped and focus takes it as it
 * stands. Every move installs a new Map, so one that was undone again counts too. Returns whether the
 * record holds.
 */
export function settleDetectedLift(run: object, state: LevelState): boolean {
  const read = readingLifts.get(run);
  readingLifts.delete(run);
  if (read?.applied !== state.appliedEntityLevelOffsets) return false;
  detectedLifts.set(run, read.lift);
  return true;
}

/** Hand the record from the run to the result it published. */
export function carryDetectedLift(run: object, result: object): void {
  const lift = detectedLifts.get(run);
  if (lift) detectedLifts.set(result, lift);
}

/** The Y each element moved since `result` was detected; 0 for a result with no record. */
export function levelShiftSince(result: object | null, state: ShiftState): (ref: ClashElementRef) => number {
  const detected = result ? detectedLifts.get(result) : undefined;
  if (!detected) return () => 0;
  const now = currentLevelYForModels(state.models, state.appliedEntityLevelOffsets);
  return (ref) => (now.get(ref.ref) ?? storeyLift(ref, state)) - (detected.get(ref.ref) ?? 0);
}

/**
 * An element whose mesh is gone has no applied lift of its own any more: it belongs where its storey is.
 * A model reopened from the browser cache has no flat meshes in memory either, but Exploded never lifts
 * those elements, so they stay at 0. That holds for a deleted one too: it was not lifted before.
 */
function storeyLift(ref: ClashElementRef, state: ShiftState): number {
  if (state.appliedEntityLevelOffsets.get(ref.model)?.geometryRefs.has(ref.ref)) return 0;
  const offsets = state.appliedStoreyOffsets.get(ref.model);
  const local = offsets && state.resolveGlobalIdInModel(ref.model, ref.ref)?.expressId;
  const store = state.models.get(ref.model)?.ifcDataStore;
  if (!offsets || local === undefined || !store || hasOpfsFlatEntity(store, local)) return 0;
  // @raw-entity-enumeration-ok a deleted element, the usual one without a mesh, is no longer in the live membership
  const storey = store.spatialHierarchy?.elementToStorey.get(local);
  return storey === undefined ? 0 : offsets.get(storey) ?? 0;
}

/** `bounds` where the pair is now. Two storeys that moved apart give a box that reaches both places. */
export function shiftedClashBounds(bounds: AABB, dyA: number, dyB: number): AABB {
  if (dyA === 0 && dyB === 0) return bounds;
  return {
    min: [bounds.min[0], bounds.min[1] + Math.min(dyA, dyB), bounds.min[2]],
    max: [bounds.max[0], bounds.max[1] + Math.max(dyA, dyB), bounds.max[2]],
  };
}

/** World-frame positions moved by `dy`; the input is left alone. */
export function shiftedPositions(positions: Float32Array, dy: number): Float32Array {
  if (dy === 0) return positions;
  const out = positions.slice();
  for (let i = 1; i < out.length; i += 3) out[i] += dy;
  return out;
}
