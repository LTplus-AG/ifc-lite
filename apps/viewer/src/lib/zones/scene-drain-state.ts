/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tracks store-side mesh edits, removals, and moves that have not yet drained
 * into the renderer's `Scene`, and bumps a monotonic revision whenever any
 * pending drain completes so zone assignments and cached splits invalidate
 * immediately (#14770).
 */

import { getGlobalRenderer } from '@/lib/renderer-ref';
import {
  registerApportionmentDrainStaleCheck,
  validEntry,
  type ZoneApportionmentCache,
  type ZoneApportionmentEntry,
  type ZoneSet,
} from '@/lib/zones';
import { useViewerStore, type ViewerState } from '@/store';

type PendingDrainFields = Partial<Pick<
  ViewerState,
  'pendingMeshEdits' | 'pendingMeshRemovals' | 'pendingMeshTranslations' | 'pendingMeshRotations'
>>;

let drainRevision = 0;
const drainListeners = new Set<() => void>();
const stalenessListeners = new Set<() => void>();
const apportionmentDrainRev = new WeakMap<ZoneApportionmentEntry, number>();

useViewerStore.subscribe((now, prev) => {
  const completed = (prev.pendingMeshEdits !== null && now.pendingMeshEdits === null)
    || (prev.pendingMeshRemovals !== null && now.pendingMeshRemovals === null)
    || (prev.pendingMeshTranslations !== null && now.pendingMeshTranslations === null)
    || (prev.pendingMeshRotations !== null && now.pendingMeshRotations === null);
  const pendingChanged = hasPendingSceneDrains(prev) !== hasPendingSceneDrains(now);
  if (completed) drainRevision += 1;
  if (now.zoneApportionment && now.zoneApportionment !== prev.zoneApportionment) {
    for (const entry of now.zoneApportionment.values()) {
      if (!apportionmentDrainRev.has(entry)) apportionmentDrainRev.set(entry, drainRevision);
    }
  }
  if (completed) {
    for (const listener of drainListeners) listener();
  }
  if (completed || pendingChanged) {
    for (const listener of stalenessListeners) listener();
  }
});

/** Monotonic revision bumped whenever pending mesh edits/removals/moves drain into the Scene. */
export function sceneDrainRevision(): number { return drainRevision; }

/** Subscribe to completed scene-drain transitions (for assignment flush once Scene holds the edits). */
export function subscribeSceneDrain(listener: () => void): () => void {
  drainListeners.add(listener);
  return () => { drainListeners.delete(listener); };
}

/** Subscribe to both pending-drain start and drain completion (for apportionment staleness readers). */
export function subscribeDrainStaleness(listener: () => void): () => void {
  stalenessListeners.add(listener);
  return () => { stalenessListeners.delete(listener); };
}

/** Whether any store-side mesh edits, removals, or moves have not yet drained into the Scene. */
export function hasPendingSceneDrains(state: PendingDrainFields): boolean {
  return Boolean(
    state.pendingMeshEdits
    || state.pendingMeshRemovals
    || state.pendingMeshTranslations
    || state.pendingMeshRotations,
  );
}

/** Stable snapshot key that changes when a scene move/edit is queued OR finishes draining. */
export function apportionmentDrainStateKey(state: PendingDrainFields = useViewerStore.getState()): string {
  return `${drainRevision}:${hasPendingSceneDrains(state) ? 1 : 0}`;
}

/** Stamp a freshly computed apportionment entry with the current scene-drain revision. */
export function stampApportionmentDrain(entry: ZoneApportionmentEntry): void {
  apportionmentDrainRev.set(entry, drainRevision);
}

/** True when a cached apportionment entry is invalidated by a pending or completed scene mesh drain. */
export function isApportionmentDrainStale(
  entry: ZoneApportionmentEntry,
  state: PendingDrainFields = useViewerStore.getState(),
): boolean {
  if (hasPendingSceneDrains(state)) return true;
  const stamped = apportionmentDrainRev.get(entry);
  return stamped !== undefined && stamped !== drainRevision;
}

/** Read a zone apportionment entry only when its zone revision matches and no scene drain invalidated it. */
export function validFreshEntry(
  cache: ZoneApportionmentCache,
  zoneSet: ZoneSet,
  state: PendingDrainFields = useViewerStore.getState(),
): ZoneApportionmentEntry | null {
  const entry = validEntry(cache, zoneSet);
  return entry && !isApportionmentDrainStale(entry, state) ? entry : null;
}

registerApportionmentDrainStaleCheck((entry) => isApportionmentDrainStale(entry));

/** Thrown when zone geometry moves or drains mid-run during a zone-volume list; tools/assistant keep the English message while UI panels translate it (#14770). */
export class ListZoneGeometryChangedError extends Error {
  constructor(message = 'Zone geometry changed during the list run. Discarded result.') {
    super(message);
    this.name = 'ListZoneGeometryChangedError';
  }
}

export interface SceneHandle {
  readonly renderer: unknown;
  readonly scene: unknown;
  readonly stableScene: boolean;
}

/** Capture the current mounted renderer/scene pair, noting whether `getScene()` returns a stable instance. */
export function captureSceneHandle(): SceneHandle {
  const renderer = getGlobalRenderer() ?? null;
  const scene = renderer?.getScene() ?? null;
  return { renderer, scene, stableScene: scene !== null && renderer?.getScene() === scene };
}

/** Verify the mounted renderer/scene still matches `before` (and is present when `requireScene` is set). */
export function sceneHandleMatches(before: SceneHandle, requireScene = false): boolean {
  const renderer = getGlobalRenderer() ?? null;
  const scene = renderer?.getScene() ?? null;
  if (requireScene && scene === null) return false;
  if (before.scene === null) return true;
  if (scene === null || renderer !== before.renderer) return false;
  return before.stableScene ? scene === before.scene : true;
}
