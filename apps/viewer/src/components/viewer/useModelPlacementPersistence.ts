/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { resolve as translate } from '@/i18n/registry';
import { useCallback, useEffect, useRef } from 'react';
import { useViewerStore, type ViewerState } from '@/store';
import { toast } from '@/components/ui/toast';
import { followLoadingPivots, restoreWorkspacePlacements, preparePlacementSave, saveWorkspacePlacements, placementFrameKey, type LoadingPivot } from '@/lib/model-placement/persistence';
import { UnreadablePlacements } from '@/lib/model-placement/saved-placements';
import { clearPlacementRecovery, showPlacementRecovery, writePlacements } from './placementRecovery';
import { isLoading } from '@/lib/model-placement/old-records';
import type { ModelPlacement, PlacementState } from '@/lib/model-placement/state';
import { equalTranslation } from '@/lib/model-placement/translation';
import { subscribeModelLoadEnded } from '@/hooks/modelLoadEnd';
import { subscribeUnsavedPlacementNotice } from './unsavedPlacementNotice';

/** Whether `now` is `then` with its pivot in a workspace frame that moved, which no command does (`rebasePlacementPivots`). */
function onlyRebased(then: ModelPlacement, now: ModelPlacement, state: PlacementState, previous: PlacementState): boolean {
  return equalTranslation(then.translation, now.translation) && then.rotation.angle === now.rotation.angle && then.locked === now.locked &&
    state.undo.length === previous.undo.length && state.undo.at(-1)?.id === previous.undo.at(-1)?.id;
}

interface QueuedEdit {
  frame: string;
  source: string;
  place: ModelPlacement;
  saved: boolean;
}

export function useModelPlacementPersistence(): void {
  // Object identity distinguishes an automatic restore from a later explicit
  // move, lock, reset or import, including an edit subsequently undone.
  const automatic = useRef(new Map<string, ModelPlacement>());
  // A missing position in this same frame may have been discarded elsewhere. A new frame still needs its own copy.
  const restoredHere = useRef(new Set<string>());
  // The places this session has written for the frame it stands in, each with its record. Only a place that is neither one
  // of these nor `automatic` replaces what is saved: another tab, or this model in this frame, may have saved another
  // (#14889). One whose pivot `followed` the frame since replaces the record it was written as, and no other.
  const written = useRef(new Map<string, { place: ModelPlacement; record: string; followed?: true }>());
  // Adjacent snapshots share the outcome of the same edit, even after close clears the live marks.
  const queued = useRef(new Map<string, QueuedEdit>());
  const loading = useRef(new Map<string, LoadingPivot>());
  // Models whose load ended without a word on them, with their `loadedAt`: a record may be found only afterwards.
  const ended = useRef(new Map<string, number>());
  const restoring = useRef(false);
  const knownIdentities = useRef(new Map<string, string | undefined>());
  // The frame identity the last save/restore ran under. Compared against a
  // fresh `placementFrameKey(state)`, NOT against `placementFrameKey(previous)`:
  // an RTC convergence (`federationRtcRebase.ts`) rewrites each model's
  // `geometryResult.coordinateInfo` in place, so the previous store snapshot
  // already reads the NEW key and the two would never differ.
  const lastFrameKey = useRef<string | null>(null);
  const models = useViewerStore((state) => state.models);
  const anchor = useViewerStore((state) => state.anchorModelIdOverride);
  /** Notes the frame `state` stands in, and returns whether it is another one than before. */
  const enterFrame = useCallback((state: ViewerState): boolean => {
    const frame = placementFrameKey(state), changed = frame !== lastFrameKey.current;
    lastFrameKey.current = frame;
    if (changed) {
      written.current.clear();
      restoredHere.current.clear();
      clearPlacementRecovery();
    }
    return changed;
  }, []);
  const save = useCallback((state: ViewerState, discarded?: UnreadablePlacements) => {
    // The lock may be granted after a model closes. Keep the committed rows and the
    // information that distinguishes a local edit from a restored or already saved row.
    const pending = preparePlacementSave(state);
    const { placements, keys } = pending;
    const edits = new Map<string, QueuedEdit>();
    for (const { instanceId: id, sourceContentHash: source } of pending.manifest.models) {
      const place = placements.get(id);
      if (!source || !place) continue;
      const last = queued.current.get(id);
      edits.set(id, last?.frame === keys.frame && last.source === source && last.place === place
        ? last : { frame: keys.frame, source, place, saved: false });
    }
    queued.current = edits;
    const previous = new Map(written.current);
    const restored = new Map(automatic.current);
    const here = new Set(restoredHere.current);
    return (live: ViewerState) => {
      if (queued.current === edits) queued.current = new Map();
      const sameFrame = placementFrameKey(live) === keys.frame;
      const sameSource = (id: string) => sameFrame && edits.get(id)?.source === live.models.get(id)?.sourceContentHash;
      const asSaved = (id: string, record?: string) => {
        const place = placements.get(id);
        if (edits.get(id)?.saved && !(discarded && !record)) return true;
        const latest = sameSource(id) ? written.current.get(id) : undefined;
        const own = latest?.place === place ? latest : previous.get(id);
        if (discarded && !record && own?.place === place) {
          if (latest === own) written.current.delete(id);
          return false;
        }
        if (!record && !own && !here.has(id)) return false;
        return (own ? own.place : restored.get(id)) === place && !(own?.followed && own.record === record);
      };
      const saved = saveWorkspacePlacements(localStorage, live, asSaved, pending);
      if (sameFrame && saved.size) clearPlacementRecovery();
      for (const [id, record] of saved) {
        const edit = edits.get(id);
        if (!edit) continue;
        edit.saved = true;
        const { place } = edit;
        if (sameSource(id) && place === live.modelPlacement.placements.get(id)) {
          written.current.set(id, { place, record });
        }
      }
    };
  }, []);
  const recover = useCallback((problem: UnreadablePlacements) => showPlacementRecovery(problem, save), [save]);
  useEffect(() => {
    try {
      const state = useViewerStore.getState();
      enterFrame(state);
      const identityCompleted = [...state.models].some(([id, model]) => model.sourceContentHash &&
        knownIdentities.current.get(id) !== model.sourceContentHash && state.modelPlacement.placements.has(id));
      knownIdentities.current = new Map([...state.models].map(([id, model]) => [id, model.sourceContentHash]));
      const counts = new Map<string, number>();
      for (const model of state.models.values()) {
        if (model.sourceContentHash) counts.set(model.sourceContentHash, (counts.get(model.sourceContentHash) ?? 0) + 1);
      }
      const revoked = new Set<string>();
      for (const [id, placement] of automatic.current) {
        const fingerprint = state.models.get(id)?.sourceContentHash;
        if (state.modelPlacement.placements.get(id) !== placement || !fingerprint) automatic.current.delete(id);
        else if (counts.get(fingerprint) !== 1) { revoked.add(id); automatic.current.delete(id); }
      }
      for (const id of restoredHere.current) if (!state.models.has(id)) restoredHere.current.delete(id);
      if (!state.models.size) { clearPlacementRecovery(); return; }
      const restored = restoreWorkspacePlacements(localStorage, state, loading.current, ended.current, recover);
      if (restored.size === 0 && revoked.size === 0) {
        if (identityCompleted) writePlacements(save);
        return;
      }
      const placements = new Map([...state.modelPlacement.placements, ...restored]);
      for (const id of revoked) placements.delete(id);
      for (const [id, placement] of restored) { automatic.current.set(id, placement); restoredHere.current.add(id); written.current.delete(id); }
      const preview = state.modelPlacement.preview;
      // A move begun before starts from the place the model had then: applied, it would wipe the turn and the lock found here.
      const cancelPreview = preview && [...preview.modelIds, preview.source?.modelId, preview.target?.modelId]
        .some((id) => id !== undefined && (revoked.has(id) || restored.has(id)));
      restoring.current = true;
      try {
        // Does not touch `realignedFrameKey` (#4936): the frame identity is
        // recomputed fresh from live `state.models` on every
        // `placementFrameKey` read (`persistence.ts`), never cached here.
        useViewerStore.setState({ modelPlacement: { ...state.modelPlacement,
          placements, preview: cancelPreview ? null : preview,
          revision: state.modelPlacement.revision + 1 }, ...(cancelPreview ? { repositionOpen: false } : {}) });
      } finally { restoring.current = false; }
      if (identityCompleted) writePlacements(save);
    } catch (error) {
      if (error instanceof UnreadablePlacements) return recover(error);
      console.warn('[Reposition] Placement restore failed:', error);
      toast.error(translate('notices.placement.notRestored'));
    }
  }, [models, anchor, enterFrame, save, recover]);

  /** Keeps the headings of loading models where they belong. Whether one is to be saved, see `followLoadingPivots`. */
  const follow = useCallback((ended?: string): boolean => {
    const state = useViewerStore.getState();
    const { modelPlacement, save } = followLoadingPivots(loading.current, state, ended);
    if (modelPlacement === state.modelPlacement) return save;
    for (const [id, placement] of automatic.current) {
      const now = modelPlacement.placements.get(id);
      if (now && state.modelPlacement.placements.get(id) === placement) automatic.current.set(id, now);
    }
    restoring.current = true;
    try { useViewerStore.setState({ modelPlacement }); } finally { restoring.current = false; }
    return save;
  }, []);

  useEffect(() => {
    const stopNotice = subscribeUnsavedPlacementNotice();
    // A load that ends without a word on the model, such as a refused one, must not leave its place unchangeable.
    const stopEnded = subscribeModelLoadEnded((id) => {
      const model = useViewerStore.getState().models.get(id);
      if (model && isLoading(model)) ended.current.set(id, model.loadedAt);
      if (loading.current.has(id)) follow(id);
    });
    const stopStore = useViewerStore.subscribe((changed, previous) => {
      for (const id of ended.current.keys()) if (!changed.models.has(id)) ended.current.delete(id);
      // Restoration must not rewrite the saved source record (especially while
      // duplicate instances make automatic binding ambiguous).
      if (restoring.current) return;
      // Before anything is saved, and in the same step as the load that made a model's frame known: by the model's record,
      // or by geometry that is shown before its record has it.
      const readElsewhere = loading.current.size > 0
        && (changed.models !== previous.models || changed.geometryResult !== previous.geometryResult) && follow();
      const state = useViewerStore.getState();
      for (const [id, placement] of automatic.current) {
        const now = state.modelPlacement.placements.get(id);
        if (now === placement) continue;
        if (now && onlyRebased(placement, now, state.modelPlacement, previous.modelPlacement)) automatic.current.set(id, now);
        else automatic.current.delete(id);
      }
      for (const [id, own] of written.current) {
        const now = state.modelPlacement.placements.get(id);
        if (now === own.place) continue;
        if (now && onlyRebased(own.place, now, state.modelPlacement, previous.modelPlacement)) written.current.set(id, { ...own, place: now, followed: true });
        else written.current.delete(id);
      }
      if (!state.models.size) return;
      // A convergence that re-anchors the frame (`rebasePlacementFrame` then
      // `updateModel`) may leave translation-only `placements` untouched by
      // identity, and the old key has no restore fallback: save under the new
      // key whenever the identity moved and there is something to save. The
      // `models` guard otherwise stays, so a plain model load (no identity
      // change) does not write until the restore effect has run.
      const frameChanged = enterFrame(state);
      if (!readElsewhere && (frameChanged
        ? !state.modelPlacement.placements.size && state.modelPlacement.realignedFrameKey === previous.modelPlacement.realignedFrameKey
        : state.models !== previous.models ||
          (state.modelPlacement.placements === previous.modelPlacement.placements &&
            state.modelPlacement.realignedFrameKey === previous.modelPlacement.realignedFrameKey))) return;
      writePlacements(save);
    });
    return () => { stopNotice(); stopEnded(); stopStore(); clearPlacementRecovery(); };
  }, [follow, enterFrame, save]);
}
