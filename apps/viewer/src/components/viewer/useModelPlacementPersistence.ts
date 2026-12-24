/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { resolve as translate } from '@/i18n/registry';
import { useCallback, useEffect, useRef } from 'react';
import { useViewerStore, type FederatedModel, type ViewerState } from '@/store';
import { toast } from '@/components/ui/toast';
import { followLoadingPivots, restoreWorkspacePlacements, saveWorkspacePlacements, placementFrameKey, type LoadingPivot } from '@/lib/model-placement/persistence';
import { pivotFrameOffset, pivotFrom } from '@/lib/model-placement/manifest';
import { restorePlacements, samePlacement, type ModelPlacement, type PlacementState } from '@/lib/model-placement/state';
import { equalTranslation } from '@/lib/model-placement/translation';
import { subscribeModelLoadEnded } from '@/hooks/modelLoadEnd';
import { isZeroRotation } from '@/lib/model-placement/rotation';
import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes';
import { StoredModelChangeRefused, withStoredModelsInMemory } from '@/lib/geometry-backing/stored-model-residency';
import type { IfcDataStore } from '@ifc-lite/parser';

const withoutPlacements = (state: PlacementState, ids: ReadonlySet<string>): PlacementState =>
  ({ ...state, placements: new Map([...state.placements].filter(([id]) => !ids.has(id))) });

/** Whether `now` is `then` with the pivot expressed in a workspace frame that moved, which no command does (`rebasePlacementPivots`). */
function onlyRebased(then: ModelPlacement, now: ModelPlacement, state: PlacementState, previous: PlacementState): boolean {
  return equalTranslation(then.translation, now.translation) && then.rotation.angle === now.rotation.angle &&
    then.locked === now.locked && state.undo.length === previous.undo.length && state.undo.at(-1)?.id === previous.undo.at(-1)?.id;
}

export function useModelPlacementPersistence(): void {
  // Object identity distinguishes an automatic restore from a later explicit
  // move, lock, reset or import, including an edit subsequently undone.
  const automatic = useRef(new Map<string, ModelPlacement>());
  const loading = useRef(new Map<string, LoadingPivot>());
  const restoring = useRef(false);
  // Reopened models whose saved heading waits for their shapes, or was refused: not asked for again (#14787). What is
  // saved for them stays saved meanwhile, whatever place they stand in. While one waits, only `turnReopened` restores it.
  const unapplied = useRef(new Map<string, { store: IfcDataStore; waiting: boolean }>());
  // Models that have another place saved for the frame the workspace has just changed to, and none from the user: the
  // restore below puts them there. Until then what is saved for them must not be replaced by where they stand (#14787).
  const savedElsewhere = useRef<ReadonlySet<string>>(new Set());
  const knownIdentities = useRef(new Map<string, string | undefined>());
  // The frame identity the last save/restore ran under. Compared against a
  // fresh `placementFrameKey(state)`, NOT against `placementFrameKey(previous)`:
  // an RTC convergence (`federationRtcRebase.ts`) rewrites each model's
  // `geometryResult.coordinateInfo` in place, so the previous store snapshot
  // already reads the NEW key and the two would never differ.
  const lastFrameKey = useRef<string | null>(null);
  const byUser = (state: ViewerState, id: string) => {
    const placement = state.modelPlacement.placements.get(id);
    return placement !== undefined && automatic.current.get(id) !== placement;
  };
  const save = (state: ViewerState) => saveWorkspacePlacements(localStorage, state,
    new Set([...unapplied.current.keys(), ...[...savedElsewhere.current].filter((id) => !byUser(state, id))]));
  /** The models whose saved place is not where they stand, unless the user put them there. */
  const findSavedElsewhere = (state: ViewerState): ReadonlySet<string> => {
    const { placements } = state.modelPlacement;
    const restoredOnly = new Set([...placements.keys()].filter((id) => !byUser(state, id)));
    try {
      const saved = restoreWorkspacePlacements(localStorage, { ...state, modelPlacement: withoutPlacements(state.modelPlacement, restoredOnly) });
      return new Set([...saved].filter(([id, place]) => { const now = placements.get(id); return !now || !samePlacement(now, place); }).map(([id]) => id));
    } catch { return new Set(); } // swallow-ok: nothing to keep in an unreadable record, and saving replaces it with a warning
  };
  /** Once a saved place was refused, a new one the user gives the model replaces it for good. Say so, and let it be saved. */
  const giveWayToUser = (state: ViewerState) => {
    for (const [id, { waiting }] of unapplied.current) {
      if (waiting || !state.modelPlacement.placements.has(id)) continue;
      unapplied.current.delete(id);
      toast.info(translate('modelLoad.savedPositionNotApplied', { model: state.models.get(id)?.name ?? '', reason: translate('modelLoad.savedPositionReplaced') }));
    }
  };
  /**
   * Put a reopened model in its saved place once its shapes are in memory, read afresh: the workspace may have changed.
   * A move the user applied meanwhile is added to it. A heading cannot come in between: it waits for the same shapes.
   * If the workspace frame has changed and nothing is saved for the new one, `asked` is carried over, as it would have
   * been had it been restored at once, with its pivot on the same point of the model.
   */
  const turnReopened = (id: string, { name, geometryResult }: FederatedModel, asked: ModelPlacement) => {
    const askedIn = lastFrameKey.current, pivotOffset = pivotFrameOffset({ geometryResult });
    const savedNow = (state: ViewerState, pivots?: Map<string, LoadingPivot>) => {
      const others = new Map([...state.modelPlacement.placements].filter(([other]) => other !== id));
      return restoreWorkspacePlacements(localStorage, { ...state, modelPlacement: { ...state.modelPlacement, placements: others } }, pivots).get(id);
    };
    /** After the workspace frame changed, the place saved for the new one may have no heading. */
    const needsNoShapes = () => {
      try { const saved = savedNow(useViewerStore.getState()); return saved !== undefined && isZeroRotation(saved.rotation); }
      catch { return false; } // swallow-ok: an unreadable record is not applied, which the caller tells the user
    };
    const restore = () => {
      const state = useViewerStore.getState(), moved = state.modelPlacement.placements.has(id);
      const saved = savedNow(state, loading.current), model = state.models.get(id);
      const carried = !saved && placementFrameKey(state) !== askedIn && [...state.models.values()].filter((one) => one.sourceContentHash === model?.sourceContentHash).length === 1;
      const placement = carried ? { translation: asked.translation, locked: asked.locked,
        rotation: { angle: asked.rotation.angle, pivot: pivotFrom({ rotation: asked.rotation, pivotOffset }, model) } } : saved;
      unapplied.current.delete(id);
      if (!placement) { if (moved) save(state); return; }
      if (!moved) automatic.current.set(id, placement);
      restoring.current = true;
      try {
        const modelPlacement = restorePlacements(state.modelPlacement, new Map([[id, placement]]));
        const moveEnded = state.modelPlacement.preview && !modelPlacement.preview;
        useViewerStore.setState({ modelPlacement, ...(moveEnded ? { repositionOpen: false } : {}) });
        if (moveEnded) toast.info(translate('modelLoad.savedPositionEndedMove', { model: name }));
      } finally { restoring.current = false; }
      if (moved || carried) save(useViewerStore.getState());
    };
    void Promise.resolve(withStoredModelsInMemory(useViewerStore, { modelIds: [id], rewrites: [id], commit: restore })).catch((error: unknown) => {
      if (error instanceof StoredModelChangeRefused && error.reason === 'closed') return;
      if (needsNoShapes()) { restore(); return; }
      console.warn('[Reposition] A saved heading was not applied:', error instanceof Error ? error.name : 'unknown error');
      const entry = unapplied.current.get(id), state = useViewerStore.getState();
      if (entry) entry.waiting = false;
      if (entry && state.modelPlacement.placements.has(id)) { giveWayToUser(state); save(state); return; }
      toast.error(translate('modelLoad.savedPositionNotApplied', { model: name, reason: error instanceof Error ? error.message : String(error) }));
    });
  };
  const models = useViewerStore((state) => state.models);
  const anchor = useViewerStore((state) => state.anchorModelIdOverride);
  const realigned = useViewerStore((state) => state.modelPlacement.realignedFrameKey);
  useEffect(() => {
    try {
      const state = useViewerStore.getState();
      const frame = placementFrameKey(state);
      if (lastFrameKey.current !== null && frame !== lastFrameKey.current) savedElsewhere.current = findSavedElsewhere(state);
      lastFrameKey.current = frame;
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
      // In another frame a place that was only restored gives way to the one saved for that frame, as if opened there.
      for (const id of savedElsewhere.current) if (automatic.current.delete(id)) { revoked.add(id); loading.current.delete(id); }
      const cleared = withoutPlacements(state.modelPlacement, revoked);
      const restored = restoreWorkspacePlacements(localStorage, { ...state, modelPlacement: cleared }, loading.current);
      savedElsewhere.current = new Set();
      for (const [id, { store }] of unapplied.current) if (state.models.get(id)?.ifcDataStore !== store) unapplied.current.delete(id);
      for (const [id, placement] of [...restored]) {
        const model = state.models.get(id), entry = unapplied.current.get(id);
        if (!entry?.waiting && (!model?.ifcDataStore || isZeroRotation(placement.rotation) || !keepsFlatMeshesStored(model))) {
          unapplied.current.delete(id); // restored right here: its shapes are in memory, or this place needs none
          continue;
        }
        restored.delete(id);
        if (entry || !model?.ifcDataStore) continue;
        unapplied.current.set(id, { store: model.ifcDataStore, waiting: true });
        turnReopened(id, model, placement);
      }
      if (restored.size === 0 && revoked.size === 0) {
        if (identityCompleted) save(state);
        return;
      }
      const next = restorePlacements(cleared, restored);
      for (const [id, placement] of restored) automatic.current.set(id, placement);
      const preview = state.modelPlacement.preview;
      // Nor may a move that was begun before the record was found replace a heading that cannot be changed yet.
      const cancelPreview = preview && (!next.preview || preview.modelIds.some((id) => revoked.has(id) || restored.get(id)?.unread) ||
        (preview.target && revoked.has(preview.target.modelId)));
      restoring.current = true;
      try {
        // Does not touch `realignedFrameKey` (#4936): the frame identity is
        // recomputed fresh from live `state.models` on every
        // `placementFrameKey` read (`persistence.ts`), never cached here.
        useViewerStore.setState({ modelPlacement: { ...next,
          preview: cancelPreview ? null : next.preview }, ...(cancelPreview ? { repositionOpen: false } : {}) });
      } finally { restoring.current = false; }
      if (identityCompleted) save(useViewerStore.getState());
    } catch (error) {
      console.warn('[Reposition] Placement restore failed:', error);
      toast.error(translate('notices.placement.notRestored'));
    }
  }, [models, anchor, realigned]);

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
    // A load that ends without a word on the model, such as a refused one, must not leave its place unchangeable.
    const stopEnded = subscribeModelLoadEnded((id) => { if (loading.current.has(id)) follow(id); });
    const stopStore = useViewerStore.subscribe((changed, previous) => {
      // Restoration must not rewrite the saved source record (especially while
      // duplicate instances make automatic binding ambiguous).
      if (restoring.current) return;
      // Before anything is saved, and in the same step as the load that made a model's frame known.
      const readElsewhere = loading.current.size > 0 && changed.models !== previous.models && follow();
      const state = useViewerStore.getState();
      for (const [id, placement] of automatic.current) {
        const now = state.modelPlacement.placements.get(id);
        if (now === placement) continue;
        if (now && onlyRebased(placement, now, state.modelPlacement, previous.modelPlacement)) automatic.current.set(id, now);
        else automatic.current.delete(id);
      }
      if (!state.models.size) return;
      // A convergence that re-anchors the frame (`rebasePlacementFrame` then
      // `updateModel`) may leave translation-only `placements` untouched by
      // identity, and the old key has no restore fallback: save under the new
      // key whenever the identity moved and there is something to save. The
      // `models` guard otherwise stays, so a plain model load (no identity
      // change) does not write until the restore effect has run.
      const frame = placementFrameKey(state);
      const frameChanged = frame !== lastFrameKey.current;
      lastFrameKey.current = frame;
      if (frameChanged) savedElsewhere.current = findSavedElsewhere(state);
      if (!readElsewhere && (frameChanged
        ? !state.modelPlacement.placements.size && state.modelPlacement.realignedFrameKey === previous.modelPlacement.realignedFrameKey
        : state.models !== previous.models ||
          (state.modelPlacement.placements === previous.modelPlacement.placements &&
            state.modelPlacement.realignedFrameKey === previous.modelPlacement.realignedFrameKey))) return;
      try { giveWayToUser(state); save(state); }
      catch (error) {
        console.warn('[Reposition] Placement persistence failed:', error);
        toast.error(translate('notices.placement.notSaved'));
      }
    });
    return () => { stopEnded(); stopStore(); };
  }, [follow]);
}
