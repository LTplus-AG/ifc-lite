/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tracks store-side mesh edits, removals, and moves that have not yet drained
 * into the renderer's `Scene`, and bumps a monotonic revision whenever any
 * pending drain completes so zone assignments and cached splits invalidate
 * immediately (#14770).
 */

import type { ZoneApportionmentEntry } from '@/lib/zones/types';
import { useViewerStore, type ViewerState } from '@/store';

let drainRevision = 0;
const drainListeners = new Set<() => void>();
const apportionmentDrainRev = new WeakMap<ZoneApportionmentEntry, number>();

useViewerStore.subscribe((now, prev) => {
  if (
    (prev.pendingMeshEdits !== null && now.pendingMeshEdits === null)
    || (prev.pendingMeshRemovals !== null && now.pendingMeshRemovals === null)
    || (prev.pendingMeshTranslations !== null && now.pendingMeshTranslations === null)
    || (prev.pendingMeshRotations !== null && now.pendingMeshRotations === null)
  ) {
    drainRevision += 1;
    for (const listener of drainListeners) listener();
  }
});

/** Monotonic revision bumped whenever pending mesh edits/removals/moves drain into the Scene. */
export function sceneDrainRevision(): number { return drainRevision; }

/** Subscribe to completed scene-drain transitions. */
export function subscribeSceneDrain(listener: () => void): () => void {
  drainListeners.add(listener);
  return () => { drainListeners.delete(listener); };
}

/** Whether any store-side mesh edits, removals, or moves have not yet drained into the Scene. */
export function hasPendingSceneDrains(state: ViewerState): boolean {
  return state.pendingMeshEdits !== null
    || state.pendingMeshRemovals !== null
    || state.pendingMeshTranslations !== null
    || state.pendingMeshRotations !== null;
}

/** Stamp a freshly computed apportionment entry with the current scene-drain revision. */
export function stampApportionmentDrain(entry: ZoneApportionmentEntry): void {
  apportionmentDrainRev.set(entry, drainRevision);
}

/** True when a cached apportionment entry predates a subsequent scene mesh drain. */
export function isApportionmentDrainStale(entry: ZoneApportionmentEntry): boolean {
  const stamped = apportionmentDrainRev.get(entry);
  return stamped !== undefined && stamped !== drainRevision;
}
