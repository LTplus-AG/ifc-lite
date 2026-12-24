/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useEffect, useRef } from 'react';
import { useViewerStore, type ViewerState } from '@/store';
import { toast } from '@/components/ui/toast';
import { restoreWorkspacePlacements, saveWorkspacePlacements, placementFrameKey } from '@/lib/model-placement/persistence';
import { restorePlacements, samePlacement, type ModelPlacement, type PlacementState } from '@/lib/model-placement/state';
import { equalTranslation } from '@/lib/model-placement/translation';
import { placementInFrame, placementsInFrame } from '@/lib/model-placement/saved-pivots';
import { isZeroRotation } from '@/lib/model-placement/rotation';
import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes';
import { StoredModelChangeRefused, withStoredModelsInMemory } from '@/lib/geometry-backing/stored-model-residency';
import { resolve as t } from '@/i18n/registry';
import type { IfcDataStore } from '@ifc-lite/parser';

const withoutPlacements = (state: PlacementState, ids: ReadonlySet<string>): PlacementState =>
  ({ ...state, placements: new Map([...state.placements].filter(([id]) => !ids.has(id))) });

/** Whether `now` is `then` with the pivot expressed in a workspace frame that moved, which no command does (`rebasePlacementPivots`). */
function onlyRebased(then: ModelPlacement, now: ModelPlacement, state: PlacementState, previous: PlacementState): boolean {
  return equalTranslation(then.translation, now.translation) && then.rotation.angle === now.rotation.angle &&
    then.locked === now.locked && state.undo.length === previous.undo.length && state.undo.at(-1)?.id === previous.undo.at(-1)?.id;
}

/** What is saved for the models that have no place yet, as they stand now. */
const lookUp = (state: ViewerState) => placementsInFrame(restoreWorkspacePlacements(localStorage, state), state, 'model');

export function useModelPlacementPersistence(): void {
  // Object identity distinguishes an automatic restore from a later explicit
  // move, lock, reset or import, including an edit subsequently undone.
  const automatic = useRef(new Map<string, ModelPlacement>());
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
  const save = (state: ViewerState) => saveWorkspacePlacements(localStorage,
    { ...state, modelPlacement: { ...state.modelPlacement, placements: placementsInFrame(state.modelPlacement.placements, state, 'workspace') } },
    new Set([...unapplied.current.keys(), ...[...savedElsewhere.current].filter((id) => !byUser(state, id))]));
  /** The models whose saved place is not where they stand, unless the user put them there. */
  const findSavedElsewhere = (state: ViewerState): ReadonlySet<string> => {
    const { placements } = state.modelPlacement;
    const restoredOnly = new Set([...placements.keys()].filter((id) => !byUser(state, id)));
    try {
      const saved = lookUp({ ...state, modelPlacement: withoutPlacements(state.modelPlacement, restoredOnly) });
      return new Set([...saved].filter(([id, place]) => { const now = placements.get(id); return !now || !samePlacement(now, place); }).map(([id]) => id));
    } catch { return new Set(); } // swallow-ok: nothing to keep in an unreadable record, and saving replaces it with a warning
  };
  /** Once a saved place was refused, a new one the user gives the model replaces it for good. Say so, and let it be saved. */
  const giveWayToUser = (state: ViewerState) => {
    for (const [id, { waiting }] of unapplied.current) {
      if (waiting || !state.modelPlacement.placements.has(id)) continue;
      unapplied.current.delete(id);
      toast.info(t('modelLoad.savedPositionNotApplied', { model: state.models.get(id)?.name ?? '', reason: t('modelLoad.savedPositionReplaced') }));
    }
  };
  /**
   * Put a reopened model in its saved place once its shapes are in memory, read afresh: the workspace may have changed.
   * A move the user applied meanwhile is added to it. A heading cannot come in between: it waits for the same shapes.
   * If the workspace frame has changed and nothing is saved for the new one, `asked` is carried over, as it would have
   * been had it been restored at once, with its pivot on the same point of the model.
   */
  const turnReopened = (id: string, name: string, asked: ModelPlacement) => {
    const askedIn = lastFrameKey.current, stoodIn = useViewerStore.getState().models.get(id)?.geometryResult?.coordinateInfo;
    const savedNow = (state: ViewerState) => {
      const others = new Map([...state.modelPlacement.placements].filter(([other]) => other !== id));
      return lookUp({ ...state, modelPlacement: { ...state.modelPlacement, placements: others } }).get(id);
    };
    /** After the workspace frame changed, the place saved for the new one may have no heading. */
    const needsNoShapes = () => {
      try { const saved = savedNow(useViewerStore.getState()); return saved !== undefined && isZeroRotation(saved.rotation); }
      catch { return false; } // swallow-ok: an unreadable record is not applied, which the caller tells the user
    };
    const restore = () => {
      const state = useViewerStore.getState(), moved = state.modelPlacement.placements.has(id);
      const saved = savedNow(state), hash = state.models.get(id)?.sourceContentHash;
      const carried = !saved && placementFrameKey(state) !== askedIn && [...state.models.values()].filter((model) => model.sourceContentHash === hash).length === 1;
      const placement = carried ? placementInFrame(asked, stoodIn, state.models.get(id)?.geometryResult?.coordinateInfo) : saved;
      unapplied.current.delete(id);
      if (!placement) { if (moved) save(state); return; }
      if (!moved) automatic.current.set(id, placement);
      restoring.current = true;
      try {
        const modelPlacement = restorePlacements(state.modelPlacement, new Map([[id, placement]]));
        const moveEnded = state.modelPlacement.preview && !modelPlacement.preview;
        useViewerStore.setState({ modelPlacement, ...(moveEnded ? { repositionOpen: false } : {}) });
        if (moveEnded) toast.info(t('modelLoad.savedPositionEndedMove', { model: name }));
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
      toast.error(t('modelLoad.savedPositionNotApplied', { model: name, reason: error instanceof Error ? error.message : String(error) }));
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
      for (const id of savedElsewhere.current) if (automatic.current.delete(id)) revoked.add(id);
      const cleared = withoutPlacements(state.modelPlacement, revoked);
      const restored = lookUp({ ...state, modelPlacement: cleared });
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
        turnReopened(id, model.name, placement);
      }
      if (restored.size === 0 && revoked.size === 0) {
        if (identityCompleted) save(state);
        return;
      }
      const next = restorePlacements(cleared, restored);
      for (const [id, placement] of restored) automatic.current.set(id, placement);
      const preview = state.modelPlacement.preview;
      const cancelPreview = preview && (!next.preview || preview.modelIds.some((id) => revoked.has(id)) ||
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
      toast.error('Saved model placements could not be restored. You can import a placement manifest.');
    }
  }, [models, anchor, realigned]);

  useEffect(() => useViewerStore.subscribe((state, previous) => {
    // Restoration must not rewrite the saved source record (especially while
    // duplicate instances make automatic binding ambiguous).
    if (restoring.current) return;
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
    if (frameChanged
      ? !state.modelPlacement.placements.size && state.modelPlacement.realignedFrameKey === previous.modelPlacement.realignedFrameKey
      : state.models !== previous.models ||
        (state.modelPlacement.placements === previous.modelPlacement.placements &&
          state.modelPlacement.realignedFrameKey === previous.modelPlacement.realignedFrameKey)) return;
    try { giveWayToUser(state); save(state); }
    catch (error) {
      console.warn('[Reposition] Placement persistence failed:', error);
      toast.error('Model placement is active but could not be saved. Export a placement manifest to keep it.');
    }
  }), []);
}
