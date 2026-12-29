/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Drive the Exploded level-display offsets, and keep the Solo mode flag honest.
 *
 * `lib/level-targets.ts` (and its `@ifc-lite/create` storey-elevation and
 * spatial-group helpers) loads on demand the first time Exploded mode is
 * activated, keeping it off the cold viewer boot path.
 */

import { useEffect, useSyncExternalStore } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useViewerStore } from '@/store';
import { gpuParametricGlobalRevision, subscribeGpuParametricBlobs } from '@/store/gpuParametricQueue';
import { diffEntityLevelOffsets, type StoreyOffsets } from '@/lib/level-offsets';
import { readStoredForExploded } from '@/lib/geometry-backing/exploded-residency';
import { ensureLevelTargetsLoaded, useLevelTargetsModule } from '@/lib/level-targets.entry';
import { useMeshPreviews } from '@/lib/mesh-preview';
import type { AppliedEntityLevelOffsets } from '@/store/slices/levelDisplaySlice';

type LevelEntry = AppliedEntityLevelOffsets extends Map<string, infer E> ? E : never;

function sameLevelEntry(a: LevelEntry, b: LevelEntry): boolean {
  if (a === b) return true;
  if (a.store !== b.store || a.offsets.size !== b.offsets.size) return false;
  for (const [id, offset] of a.offsets) {
    if (b.offsets.get(id) !== offset || b.geometryRefs.get(id) !== a.geometryRefs.get(id)) return false;
  }
  return true;
}

function sameStoreyOffsets(a: ReadonlyMap<string, StoreyOffsets>, b: ReadonlyMap<string, StoreyOffsets>): boolean {
  if (a.size !== b.size) return false;
  for (const [modelId, offsets] of a) {
    const other = b.get(modelId);
    if (!other || other.size !== offsets.size) return false;
    for (const [storey, offset] of offsets) if (other.get(storey) !== offset) return false;
  }
  return true;
}

function sameEntityOffsets(a: AppliedEntityLevelOffsets, b: AppliedEntityLevelOffsets): boolean {
  if (a.size !== b.size) return false;
  for (const [modelId, entry] of a) {
    const other = b.get(modelId);
    if (!other || !sameLevelEntry(entry, other)) return false;
  }
  return true;
}

export function useLevelDisplayEffect(): void {
  const levelDisplayMode = useViewerStore((s) => s.levelDisplayMode);
  const explodedGap = useViewerStore((s) => s.explodedGap);
  const models = useViewerStore((s) => s.models);
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const appliedStoreyOffsets = useViewerStore((s) => s.appliedStoreyOffsets);
  const appliedEntityLevelOffsets = useViewerStore((s) => s.appliedEntityLevelOffsets);
  const setAppliedStoreyOffsets = useViewerStore((s) => s.setAppliedStoreyOffsets);
  const setAppliedEntityLevelOffsets = useViewerStore((s) => s.setAppliedEntityLevelOffsets);
  const queueLevelMoves = useViewerStore((s) => s.queueLevelMoves);
  const selectedStoreys = useViewerStore((s) => s.selectedStoreys);
  const setLevelDisplayMode = useViewerStore((s) => s.setLevelDisplayMode);
  const gpuParametricRev = useSyncExternalStore(subscribeGpuParametricBlobs, gpuParametricGlobalRevision);
  const levelTargets = useLevelTargetsModule();
  /** Entities the view draws a preview for and the file draws nothing for. */
  const previewed = useMeshPreviews(useShallow((s) => [...s.previews].filter(([, preview]) => preview.added).map(([id]) => id)));

  useEffect(() => {
    // Compute the target Exploded offsets per model. `target` is empty unless
    // Exploded is active — diffing against the previously-applied offsets then
    // reverts any lift (covers Stacked and Solo).
    if (levelDisplayMode === 'exploded' && !levelTargets) {
      ensureLevelTargetsLoaded();
      return;
    }
    const target: typeof appliedStoreyOffsets = new Map();
    const targetEntities: AppliedEntityLevelOffsets = new Map();
    const unread = new Set<string>();
    if (levelDisplayMode === 'exploded' && levelTargets) {
      for (const [modelId, { ifcDataStore }] of models) {
        const applied = appliedEntityLevelOffsets.get(modelId), storeys = appliedStoreyOffsets.get(modelId);
        const next = levelTargets.levelTargetOf(modelId, models, explodedGap, mutationViews.get(modelId), applied, previewed);
        if (next?.liftsStored) {
          // Lifting what is in memory alone would tear the model apart: it stands as it does until the rest is read (#14770).
          unread.add(modelId);
          if (applied && applied.store === ifcDataStore) {
            targetEntities.set(modelId, applied);
            if (storeys) target.set(modelId, storeys);
          }
          continue;
        }
        if (next && next.storeys.size > 0) target.set(modelId, next.storeys);
        if (next?.entry) targetEntities.set(modelId, next.entry);
      }
    }

    // Diff per entity: moving a product between storeys changes its target Y
    // even when neither storey's offset changed. A new store instance starts
    // from native geometry, so an old instance's applied offsets are ignored.
    const aggregated = new Map<number, [number, number, number]>();
    for (const [modelId, model] of models) {
      if (!model.ifcDataStore) continue;
      const previous = appliedEntityLevelOffsets.get(modelId);
      const nextEntry = targetEntities.get(modelId);
      if (previous && previous === nextEntry) continue; // nothing of this model changed
      const previousOffsets = new Map<number, number>();
      if (previous?.store === model.ifcDataStore) for (const [id, offset] of previous.offsets) {
        // Every renderer upload pre-lifts replacement geometry from this
        // snapshot, so identity changes do not reset the entity's applied Y.
        previousOffsets.set(id, offset);
      }
      const nextOffsets = nextEntry?.offsets ?? new Map<number, number>();
      for (const [id, delta] of diffEntityLevelOffsets(nextOffsets, previousOffsets)) {
        const existing = aggregated.get(id);
        if (existing) {
          aggregated.set(id, [existing[0] + delta[0], existing[1] + delta[1], existing[2] + delta[2]]);
        } else {
          aggregated.set(id, [delta[0], delta[1], delta[2]]);
        }
      }
    }
    if (aggregated.size > 0) {
      queueLevelMoves(aggregated, appliedEntityLevelOffsets);
    }
    // Write only a changed snapshot: `models` also changes on every geometry
    // update, and a fresh empty Map each time is a store notification (#6232).
    if (!sameStoreyOffsets(target, appliedStoreyOffsets)) setAppliedStoreyOffsets(target);
    if (!sameEntityOffsets(targetEntities, appliedEntityLevelOffsets)) setAppliedEntityLevelOffsets(targetEntities);
    readStoredForExploded(unread);
    // Applied offsets are intentionally not deps: the effect writes those
    // snapshots itself. The mutation revision does belong here, since views
    // are mutable and can retain their identity across edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [levelDisplayMode, explodedGap, models, mutationViews, mutationVersion, gpuParametricRev, previewed,
    queueLevelMoves, setAppliedStoreyOffsets, setAppliedEntityLevelOffsets, levelTargets]);

  // Guard: Solo is "a storey isolated via selectedStoreys". If that isolation
  // is dropped from anywhere else, Solo is no longer active — fall back to
  // Stacked so the mode flag matches what's on screen.
  useEffect(() => {
    if (levelDisplayMode === 'solo' && selectedStoreys.size === 0) {
      setLevelDisplayMode('stacked');
    }
  }, [levelDisplayMode, selectedStoreys, setLevelDisplayMode]);
}
