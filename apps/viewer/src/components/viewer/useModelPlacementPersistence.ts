/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { resolve as translate } from '@/i18n/registry';
import { useCallback, useEffect, useRef } from 'react';
import { useViewerStore, type ViewerState } from '@/store';
import { toast } from '@/components/ui/toast';
import { followLoadingPivots, restoreWorkspacePlacements, saveWorkspacePlacements, placementFrameKey, type LoadingPivot } from '@/lib/model-placement/persistence';
import { isLoading } from '@/lib/model-placement/old-records';
import { isZeroRotation, ZERO_ROTATION } from '@/lib/model-placement/rotation';
import { noteSavedTurn, savedTurnWasCutShort } from '@/lib/model-placement/saved-turn-attempt';
import type { ModelPlacement, PlacementState } from '@/lib/model-placement/state';
import { equalTranslation, ZERO_TRANSLATION } from '@/lib/model-placement/translation';
import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes';
import { StoredModelChangeRefused, withStoredModelsInMemory } from '@/lib/geometry-backing/stored-model-residency';
import { subscribeModelLoadEnded } from '@/hooks/modelLoadEnd';
import { subscribeUnsavedPlacementNotice } from './unsavedPlacementNotice';
import { isTurningModels } from './useModelRotationSync';

/** Whether `now` is `then` with its pivot in a workspace frame that moved, which no command does (`rebasePlacementPivots`). */
function onlyRebased(then: ModelPlacement, now: ModelPlacement, state: PlacementState, previous: PlacementState): boolean {
  return equalTranslation(then.translation, now.translation) && then.rotation.angle === now.rotation.angle && then.locked === now.locked &&
    state.undo.length === previous.undo.length && state.undo.at(-1)?.id === previous.undo.at(-1)?.id;
}

const noTurns = () => () => {};

/** The place of a model that stands as it was opened, because its saved heading is not in effect. Nothing is saved for it. */
const asOpened = (unread: 'loading' | 'failed'): ModelPlacement => ({ translation: ZERO_TRANSLATION, rotation: ZERO_ROTATION, locked: false, unread });

/** Whether the place saved for a model in the frame it stands in now, if any, only moves it. */
function savedWithoutHeading(id: string): boolean {
  const state = useViewerStore.getState(), placements = new Map(state.modelPlacement.placements);
  placements.delete(id); // a model that has a place is not looked up
  try {
    const saved = restoreWorkspacePlacements(localStorage, { ...state, modelPlacement: { ...state.modelPlacement, placements } }).get(id);
    return saved !== undefined && isZeroRotation(saved.rotation);
  } catch (error) {
    console.warn('[Reposition] The saved place was not read:', error);
    return false;
  }
}

/**
 * Restores and saves the places of the models. `subscribeTurns` turns their shapes on a change of the store. It comes
 * between the two parts of this: the heading of a loading model has to follow the model's frame before the shapes are
 * turned, and a turn that memory does not suffice for is taken back, so nothing is saved before it (#14787).
 */
export function useModelPlacementPersistence(subscribeTurns: () => () => void = noTurns): void {
  // Object identity distinguishes an automatic restore from a later explicit
  // move, lock, reset or import, including an edit subsequently undone.
  const automatic = useRef(new Map<string, ModelPlacement>());
  // The places this session has written for the frame it stands in, each with its record. Only a place that is neither one
  // of these nor `automatic` replaces what is saved: another tab, or this model in this frame, may have saved another
  // (#14889). One whose pivot `followed` the frame since replaces the record it was written as, and no other.
  const written = useRef(new Map<string, { place: ModelPlacement; record: string; followed?: true }>());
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
    if (changed) written.current.clear();
    return changed;
  }, []);
  const save = useCallback((state: ViewerState) => {
    const { placements } = state.modelPlacement;
    const asSaved = (id: string, record: string) => {
      const own = written.current.get(id);
      return (own ? own.place : automatic.current.get(id)) === placements.get(id) && !(own?.followed && own.record === record);
    };
    for (const [id, record] of saveWorkspacePlacements(localStorage, state, asSaved)) {
      const place = placements.get(id);
      if (place) written.current.set(id, { place, record });
    }
  }, []);
  /** Puts models in the places saved for them. `inCommit`: a failure is thrown, so that the commit it is part of is taken back. */
  const restore = useCallback((inCommit = false): void => {
    /**
     * A saved heading turns the model's shapes, and a reopened model's are still in its stored copy (#14787). They are
     * read first; until then the model stands as it was opened and its place cannot be changed. Then what is saved for
     * the frame of that moment is looked up again. If the frame has become another one and nothing is saved for it, the
     * model takes the place it was `found` in along, as a turned one does. If the read fails, its record stays for the
     * next opening.
     */
    const turnWhenRead = (id: string, waiting: ModelPlacement, found: ModelPlacement, foundIn = lastFrameKey.current): void => {
      const hash = useViewerStore.getState().models.get(id)?.sourceContentHash;
      const endNote = hash ? noteSavedTurn(hash, found) : undefined;
      const replaceWaiting = (by?: ModelPlacement): boolean => {
        const { modelPlacement } = useViewerStore.getState();
        if (modelPlacement.placements.get(id) !== waiting) return false;
        const placements = new Map(modelPlacement.placements);
        if (by) placements.set(id, by); else placements.delete(id);
        restoring.current = true;
        try { useViewerStore.setState({ modelPlacement: { ...modelPlacement, placements, revision: modelPlacement.revision + 1 } }); }
        finally { restoring.current = false; }
        return true;
      };
      // In a promise from the start: shapes that are in memory meanwhile are turned at once, and that can fail as well.
      void new Promise<void>((resolve) => resolve(withStoredModelsInMemory(useViewerStore, { modelIds: [id], rewrites: [id], commit: () => {
        if (!replaceWaiting()) return;
        restore(true);
        const { models, modelPlacement } = useViewerStore.getState();
        const alone = [...models.values()].filter((model) => model.sourceContentHash === hash).length === 1;
        if (lastFrameKey.current === foundIn || !hash || !alone || modelPlacement.placements.has(id)) return;
        // Not `restoring`: it is saved for the new frame. A stored model is moved to no frame before this read, so its pivot holds.
        useViewerStore.setState({ modelPlacement: { ...modelPlacement, placements: new Map(modelPlacement.placements).set(id, found), revision: modelPlacement.revision + 1 } });
      } }))).then(() => endNote?.(true), (error: unknown) => {
        endNote?.();
        // In the frame of now, a place without a heading may be saved for it: that one needs no shapes.
        if (lastFrameKey.current !== foundIn && savedWithoutHeading(id)) { if (replaceWaiting()) restore(); return; }
        const failed = asOpened('failed');
        if (replaceWaiting(failed)) {
          automatic.current.set(id, failed);
          loading.current.delete(id); // looked up again within the commit that was taken back
        }
        if (error instanceof StoredModelChangeRefused && error.reason === 'closed') return;
        console.warn('[Reposition] The shapes of a model with a saved heading were not read:', error);
        toast.error(error instanceof StoredModelChangeRefused ? error.message : translate('notices.placement.notRestored'));
      });
    };
    /** The tab was lost the last time this place was being applied: only the user tries it again. */
    const offerTurn = (id: string, place: ModelPlacement, found: ModelPlacement): void => {
      const foundIn = lastFrameKey.current, name = useViewerStore.getState().models.get(id)?.name ?? '';
      toast.error(translate('modelLoad.savedPositionHeldBack', { model: name }), `saved-position:${id}`, { label: translate('modelLoad.savedPositionApply'), onClick: () => {
        const { modelPlacement } = useViewerStore.getState();
        if (modelPlacement.placements.get(id) !== place) return; // closed, or put elsewhere by the user
        const waiting = asOpened('loading');
        automatic.current.set(id, waiting);
        restoring.current = true;
        try { useViewerStore.setState({ modelPlacement: { ...modelPlacement, placements: new Map(modelPlacement.placements).set(id, waiting), revision: modelPlacement.revision + 1 } }); }
        finally { restoring.current = false; }
        turnWhenRead(id, waiting, found, foundIn);
      } });
    };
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
      const restored = restoreWorkspacePlacements(localStorage, state, loading.current, ended.current);
      if (restored.size === 0 && revoked.size === 0) {
        if (identityCompleted) save(state);
        return;
      }
      const waiting: Array<[id: string, place: ModelPlacement, found: ModelPlacement]> = [], offered: typeof waiting = [];
      for (const [id, placement] of restored) {
        const model = state.models.get(id);
        if (!model || isZeroRotation(placement.rotation) || !keepsFlatMeshesStored(model)) continue;
        const heldBack = !!model.sourceContentHash && savedTurnWasCutShort(model.sourceContentHash, placement);
        const place = asOpened(heldBack ? 'failed' : 'loading');
        restored.set(id, place);
        (heldBack ? offered : waiting).push([id, place, placement]);
        loading.current.delete(id); // looked up again when its shapes are there
      }
      const preview = state.modelPlacement.preview;
      // A move begun before starts from the place the model had then: applied, it would wipe the turn and the lock found here.
      const cancelPreview = preview && [...preview.modelIds, preview.source?.modelId, preview.target?.modelId]
        .some((id) => id !== undefined && (revoked.has(id) || restored.has(id)));
      // Taken back whole when memory runs out while the shapes are turned, like every other change of a heading.
      const apply = () => withStoredModelsInMemory(useViewerStore, { modelIds: [], rewrites: [], commit: () => {
        const placements = new Map([...state.modelPlacement.placements, ...restored]);
        for (const id of revoked) placements.delete(id);
        // Does not touch `realignedFrameKey` (#4936): the frame identity is
        // recomputed fresh from live `state.models` on every
        // `placementFrameKey` read (`persistence.ts`), never cached here.
        useViewerStore.setState({ modelPlacement: { ...state.modelPlacement,
          placements, preview: cancelPreview ? null : preview,
          revision: state.modelPlacement.revision + 1 }, ...(cancelPreview ? { repositionOpen: false } : {}) });
      } });
      restoring.current = true;
      try { void apply(); } catch (error) {
        const turned = [...restored].filter(([, { rotation }]) => !isZeroRotation(rotation));
        if (inCommit || turned.length === 0) throw error;
        // The models stand as they were opened, and what is saved for them stays saved. The others only move.
        for (const [id] of turned) {
          restored.set(id, asOpened('failed'));
          loading.current.delete(id); // the end of its load would make this an ordinary place, which is saved
        }
        void apply();
        console.warn('[Reposition] A saved heading was not applied:', error);
        toast.error(translate('notices.placement.notRestored'));
      } finally { restoring.current = false; }
      for (const [id, placement] of restored) { automatic.current.set(id, placement); written.current.delete(id); }
      if (identityCompleted) save(useViewerStore.getState());
      for (const [id, place, found] of waiting) turnWhenRead(id, place, found);
      for (const entry of offered) offerTurn(...entry);
    } catch (error) {
      if (inCommit) throw error;
      console.warn('[Reposition] Placement restore failed:', error);
      toast.error(translate('notices.placement.notRestored'));
    }
  }, [enterFrame, save]);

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
    let readElsewhere = false;
    const stopFollowing = useViewerStore.subscribe((changed, previous) => {
      for (const id of ended.current.keys()) if (!changed.models.has(id)) ended.current.delete(id);
      // Restoration must not rewrite the saved source record (especially while
      // duplicate instances make automatic binding ambiguous).
      if (restoring.current) return;
      // Before anything is saved, and in the same step as the load that made a model's frame known: by the model's record,
      // or by geometry that is shown before its record has it.
      if (loading.current.size > 0 && (changed.models !== previous.models || changed.geometryResult !== previous.geometryResult) && follow()) readElsewhere = true;
    });
    const stopTurns = subscribeTurns();
    // Not the state the store hands over: a turn changes the store again before this hears of the first change, and by the
    // state in between, a heading set by the user would look like one that only followed its frame.
    let seen = useViewerStore.getState();
    const stopSaving = useViewerStore.subscribe(() => {
      if (isTurningModels()) return; // heard of again once they are turned
      const state = useViewerStore.getState(), previous = seen, readOtherwise = readElsewhere;
      seen = state;
      if (restoring.current) return;
      readElsewhere = false;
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
      if (!readOtherwise && (frameChanged
        ? !state.modelPlacement.placements.size && state.modelPlacement.realignedFrameKey === previous.modelPlacement.realignedFrameKey
        : state.models !== previous.models ||
          (state.modelPlacement.placements === previous.modelPlacement.placements &&
            state.modelPlacement.realignedFrameKey === previous.modelPlacement.realignedFrameKey))) return;
      try { save(state); }
      catch (error) {
        console.warn('[Reposition] Placement persistence failed:', error);
        toast.error(translate('notices.placement.notSaved'));
      }
    });
    return () => { stopNotice(); stopEnded(); stopFollowing(); stopTurns(); stopSaving(); };
  }, [follow, enterFrame, save, subscribeTurns]);
  // After the subscriptions, so that the shapes are turned within the commit that sets a saved heading.
  useEffect(() => restore(), [models, anchor, restore]);
}
