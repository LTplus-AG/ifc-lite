/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { isFeatureEnabled } from '../../lib/features/index.js';
import type { StateCreator } from 'zustand';
import type { ViewerState } from '../index.js';
import { transientMutationDenialReason } from '../mutation-permission.js';
import { defineSliceTeardown } from '../teardown.js';
import { beginPlacement, cancelPlacement, commitPlacement, emptyPlacementState, previewPlacement,
  rebasePlacementPivots, replayPlacement, resetPlacements, retainLoadedPlacements, placementFor, importPlacements,
  rotatePlacements, type PlacementAnchor, type PlacementState } from '../../lib/model-placement/state.js';
import { equalRotation, ZERO_ROTATION, type ModelRotation } from '../../lib/model-placement/rotation.js';
import { alignPlacements } from '../../lib/model-placement/two-point-align-apply.js';
import type { TwoPointAlignment } from '../../lib/model-placement/two-point-align.js';
import { drawnModels, pointSince } from '../../lib/model-placement/drawn-models.js';
import { modelRotationBaker } from '../../lib/model-placement/rotation-bake.js';
import { rotationRefusal } from '../../lib/model-placement/rotation-refusal.js';
import { loadingPlacementRefusal } from '../../lib/model-placement/loading-refusal.js';
import { staleMeasurementIds } from '../../lib/model-placement/spatial-invalidation.js';
import { constrainTranslation, equalTranslation, finiteTranslation, fromRenderTranslation, subtractTranslation,
  ZERO_TRANSLATION, type Translation, type MoveConstraint } from '../../lib/model-placement/translation.js';
import type { Vec3 } from '@ifc-lite/geometry';
import { PlacementManifestTargetError, type PlacementManifest, resolvePlacementManifest } from '../../lib/model-placement/manifest.js';
import { placementFrameKey } from '../../lib/model-placement/persistence.js';
import { StoredModelChangeRefused, withStoredModelsInMemory, type CommitGuard, type ViewerStoreAccess } from '../../lib/geometry-backing/stored-model-residency.js';
import { resolve as t } from '../../i18n/registry.js';

export interface ModelPlacementSlice {
  modelPlacement: PlacementState;
  repositionOpen: boolean;
  placementStaleMeasurements: ReadonlySet<string>;
  repositionNudge: number;
  openReposition: (modelIds?: readonly string[]) => void;
  closeReposition: () => void;
  previewModelTranslation: (delta: Translation) => void;
  setMoveConstraint: (constraint: MoveConstraint) => void;
  setMoveAnchor: (role: 'source' | 'target', anchor: PlacementAnchor) => void;
  applyModelTranslation: () => void;
  undoModelTranslation: () => void;
  redoModelTranslation: () => void;
  /* The four commands that can turn a model return a promise when one of them was reopened from its stored
   * copy: its shapes are read into memory first, then the command is committed in one step (#14787). It
   * rejects, with nothing changed, when that fails. For every other model they commit at once. The guard lets
   * the caller withdraw the command and ask again, directly before the commit, whether it may still happen. */
  resetModelTranslations: (ids: readonly string[], guard?: CommitGuard) => void | Promise<void>;
  /** Set the ABSOLUTE heading of the named models about the workspace vertical
   * axis through `rotation.pivot`, a workspace point. Undoes with the moves, on
   * the same stack. */
  setModelRotation: (ids: readonly string[], rotation: ModelRotation, guard?: CommitGuard) => void | Promise<void>;
  /** Seat the named models by a two-point align (#11505): turn by
   * `alignment.heading` about `alignment.pivot`, then move by `alignment.delta`,
   * as ONE undoable command. Composes with an existing heading. */
  alignModels: (ids: readonly string[], alignment: TwoPointAlignment, guard?: CommitGuard) => void | Promise<void>;
  setModelPositionLocked: (modelId: string, locked: boolean) => void;
  /**
   * Follow recorded pivots onto a new RTC anchor after the federation
   * convergence moved a model's render frame (`federationRtcRebase.ts`).
   * `deltas` are RENDER-frame (Y-up) vectors per moved model; the placement
   * state keeps engineering Z-up metres, so they are converted here rather
   * than teaching the frame code about workspace axes.
   */
  rebasePlacementFrame: (deltas: ReadonlyMap<string, Vec3>) => void;
  setRepositionNudge: (metres: number) => void;
  importModelPlacements: (manifest: PlacementManifest, bindings?: ReadonlyMap<string, string>, guard?: CommitGuard) => void | Promise<void>;
}

/** Invalidate stored survey placement receipts for any site-context model whose committed placement moved or rotated. */
function withInvalidatedContextReceipts(
  state: ViewerState,
  modelPlacement: PlacementState,
): Pick<ViewerState, 'modelPlacement'> & Partial<Pick<ViewerState, 'siteContextModels'>> {
  let nextSiteContext: Map<string, NonNullable<ReturnType<ViewerState['siteContextModels']['get']>>> | undefined;
  for (const [id, info] of state.siteContextModels) {
    if (!info.placementReceipt) continue;
    const before = placementFor(state.modelPlacement, id);
    const after = placementFor(modelPlacement, id);
    const movedOrRotated = !equalTranslation(after.translation, ZERO_TRANSLATION)
      || !equalRotation(after.rotation, ZERO_ROTATION);
    const changed = !equalTranslation(before.translation, after.translation)
      || !equalRotation(before.rotation, after.rotation);
    if (changed && movedOrRotated) {
      if (!nextSiteContext) nextSiteContext = new Map(state.siteContextModels);
      const { placementReceipt: _invalidated, ...rest } = info;
      nextSiteContext.set(id, rest);
    }
  }
  return nextSiteContext ? { modelPlacement, siteContextModels: nextSiteContext } : { modelPlacement };
}

/** The one gate of every command that changes a place. An open preview is committed or dropped by most of them, so its models count too. */
function refuseWhileLoading({ modelPlacement }: ViewerState, ids: Iterable<string>): void {
  const refusal = loadingPlacementRefusal(modelPlacement, [...ids, ...(modelPlacement.preview?.modelIds ?? [])]);
  if (refusal) throw new Error(refusal);
}

/** Undo or redo of a placement command, refused when it has a model that is still loading. */
function replayed(state: ViewerState, direction: 'undo' | 'redo') {
  refuseWhileLoading(state, state.modelPlacement[direction].at(-1)?.before.keys() ?? []);
  return withInvalidatedContextReceipts(state, replayPlacement(state.modelPlacement, direction));
}

/**
 * Commit the placements `next` computes. `next` runs again right before the commit, on the state it finds then, so an
 * edit made while a reopened model's shapes were read is refused or built upon like any other. What cannot be recomputed
 * is refused: a point given in a workspace that has moved since, and a pending move begun or changed meanwhile, which
 * the command would carry out or drop although the user is still at it. `next` is told that it had to wait.
 */
function commitTurn(
  api: ViewerStoreAccess, waiting: Set<WaitingTurn>, ids: Iterable<string>, guard: CommitGuard | undefined, next: (state: ViewerState, waited: boolean) => PlacementState, replaces = false,
): void | Promise<void> {
  const asked = api.getState(), first = next(asked, false);
  const turned = [...asked.models.keys()].filter((id) =>
    !equalRotation(placementFor(asked.modelPlacement, id).rotation, placementFor(first, id).rotation));
  let waited = false, frame = '';
  const compute = () => {
    if (turn.refused) throw turn.refused;
    const state = api.getState();
    if (replayedSince(asked, state)) throw replayedMeanwhile();
    if (!waited) { waited = true; frame = placementFrameKey(state); } // asked for the first time: about to wait
    else if (placementFrameKey(state) !== frame || pendingMoveOtherThan(asked.modelPlacement.preview, state)) throw placementMovedMeanwhile();
    return next(state, waited);
  };
  const overtaken = new AbortController(), turn: WaitingTurn = { ids: new Set(ids), replaces, overtaken };
  const signal = guard?.signal ? AbortSignal.any([guard.signal, overtaken.signal]) : overtaken.signal;
  const done = withStoredModelsInMemory(api, { modelIds: turn.ids, rewrites: turned, guard: { ...guard, signal }, check: () => { compute(); }, commit: () => {
    const state = api.getState();
    waiting.delete(turn); // from here on it cannot be overtaken any more
    api.setState(withInvalidatedContextReceipts(state, waited ? compute() : first));
  } });
  if (!done) return undefined;
  waiting.add(turn);
  return done.finally(() => { waiting.delete(turn); });
}

/** A command that waits for the shapes of a reopened model. */
interface WaitingTurn {
  ids: ReadonlySet<string>;
  /** It sets the whole place of its models, so it would wipe a move made while it waits. */
  replaces: boolean;
  overtaken: AbortController;
  /** Why it was overtaken. It may not be out of the queue yet. */
  refused?: Error;
}
/** Refuse the waiting commands that would undo what the user did since. Call directly before that is carried out. */
function overtake(waiting: ReadonlySet<WaitingTurn>, by: (turn: WaitingTurn) => boolean): void {
  const turns = [...waiting].filter(by);
  // All before the first is taken out: that lets the next one in the queue commit at once.
  for (const turn of turns) turn.refused = placementMovedMeanwhile();
  for (const turn of turns) turn.overtaken.abort(turn.refused);
}
/** Those that would wipe a move, or a lock, of one of `ids`. */
const wipes = (ids: readonly string[]) => (turn: WaitingTurn) => turn.replaces && ids.some((id) => turn.ids.has(id));
/** A preview nobody has moved or picked a point for yet is only the open panel. */
function pendingMoveOtherThan(asked: PlacementState['preview'], { modelPlacement: { preview } }: ViewerState): boolean {
  if (!preview || preview === asked) return false;
  // Still the same move, whose models have got their saved place meanwhile (`restorePlacements`).
  if (asked && preview.modelIds === asked.modelIds && preview.source === asked.source && preview.target === asked.target && equalTranslation(preview.delta, asked.delta)) return false;
  return Boolean(preview.source || preview.target || !equalTranslation(preview.delta, ZERO_TRANSLATION));
}
/**
 * Whether the user took back or did again a command of any kind since `then`: an edit, a reference or a move. The command
 * that waited would come on top of that as a new one, and clear what can be redone. Asked when it is about to be carried
 * out: a preview that is put back uses Undo as well, and restores the rest at once.
 */
function replayedSince(then: ViewerState, now: ViewerState): boolean {
  if (then.redoStacks === now.redoStacks && then.referenceRedo === now.referenceRedo && then.modelPlacement.redo === now.modelPlacement.redo) return false;
  const redoable = (state: ViewerState): unknown[] => [...state.modelPlacement.redo, ...(state.referenceRedo ?? []), ...[...state.redoStacks.values()].flat()];
  const before = new Set(redoable(then));
  if (redoable(now).some((command) => !before.has(command))) return true;
  return before.size > 0 && [...now.modelPlacement.undo, ...(now.referenceUndo ?? []), ...[...now.undoStacks.values()].flat()].some((command) => before.has(command));
}
const replayedMeanwhile = () => new StoredModelChangeRefused(t('modelLoad.replayedMeanwhile'), 'moved');
const placementMovedMeanwhile = () => new StoredModelChangeRefused(t('modelLoad.placementChanged'), 'moved');

export const createModelPlacementSlice: StateCreator<ViewerState, [], [], ModelPlacementSlice> = (set, get, api) => {
 const waiting = new Set<WaitingTurn>();
 /** Undo and Redo take the user back or forth: a turn that still waits would come on top of that, and clear what can be redone. */
 const replay = (direction: 'undo' | 'redo') => {
  if (transientMutationDenialReason()) return;
  const state = get();
  if (replayed(state, direction).modelPlacement === state.modelPlacement) return;
  // Empty modelIds make this synchronous. A refused replay rolls the store and vertices
  // back, but cannot un-abort a waiting turn, so only supersede those after success (#15335).
  const pending = new Set(waiting);
  void withStoredModelsInMemory(api, { modelIds: [], rewrites: [], commit: () => { set((now) => replayed(now, direction)); } });
  overtake(waiting, turn => pending.has(turn));
 };
 return {
  modelPlacement: emptyPlacementState(), repositionOpen: false, repositionNudge: 0.001, placementStaleMeasurements: new Set<string>(),
  importModelPlacements: (manifest, bindings, guard) => {
    const resolve = (state: ViewerState) => resolvePlacementManifest(manifest, state.models, placementFrameKey(state), bindings);
    return commitTurn(api, waiting, resolve(get()).keys(), guard, (state) => {
      const incoming = resolve(state);
      // Refused like an unlocked-model conflict: atomically, with the reason shown
      // by the import panel, rather than silently dropping the heading.
      // The same refusal the rotate command applies, so no path can record a
      // heading the bake would only partly carry out.
      const refusal = loadingPlacementRefusal(state.modelPlacement, incoming.keys())
        ?? rotationRefusal(state, [...incoming].filter(([, placement]) => placement.rotation.angle !== 0).map(([id]) => id));
      if (refusal) throw new PlacementManifestTargetError('rotation', refusal);
      return importPlacements(state.modelPlacement, incoming);
    }, true);
  },
  openReposition: (modelIds) => {
    if (!isFeatureEnabled('edit.placement')) return;
    const state = get();
    const ids = modelIds ?? (state.activeModelId ? [state.activeModelId] : [...state.models.keys()].slice(0, 1));
    refuseWhileLoading(state, ids);
    const modelPlacement = beginPlacement(state.modelPlacement, ids, new Set(state.models.keys()));
    state.setActiveTool('select', 'programmatic');
    set({ modelPlacement, repositionOpen: true });
  },
  closeReposition: () => set((state) => ({ repositionOpen: false, modelPlacement: cancelPlacement(state.modelPlacement) })),
  previewModelTranslation: (delta) => set((state) => ({ modelPlacement: previewPlacement(state.modelPlacement,
    constrainTranslation(delta, state.modelPlacement.preview?.constraint ?? 'free')) })),
  setMoveConstraint: (constraint) => set((state) => {
    const preview = state.modelPlacement.preview;
    if (!preview) return {};
    return { modelPlacement: { ...previewPlacement(state.modelPlacement, constrainTranslation(preview.delta, constraint)),
      preview: { ...preview, delta: constrainTranslation(preview.delta, constraint), constraint } } };
  }),
  setMoveAnchor: (role, anchor) => set((state) => {
    const preview = state.modelPlacement.preview;
    if (!preview) throw new Error('Start repositioning first.');
    if (!state.models.has(anchor.modelId) || !finiteTranslation(anchor.point)) throw new Error('The reference point is no longer available.');
    const moving = preview.before.has(anchor.modelId);
    if ((role === 'source' && !moving) || (role === 'target' && moving)) {
      throw new Error(role === 'source' ? 'Pick a point on a moving model.' : 'Pick a point on a fixed reference model.');
    }
    const next = { ...preview, [role]: { ...anchor, point: [...anchor.point] as Translation } };
    // A source re-picked during a preview is converted back to the committed frame.
    if (role === 'source') next.source = { ...anchor, point: subtractTranslation(anchor.point, preview.delta) };
    const delta = next.source && next.target
      ? constrainTranslation(subtractTranslation(next.target.point, next.source.point), next.constraint) : preview.delta;
    const checked = previewPlacement(state.modelPlacement, delta);
    return { modelPlacement: { ...checked, preview: { ...next, delta } } };
  }),
  // Neither this nor `setModelRotation` stamps a frame identity onto
  // `modelPlacement` (#4936): `placementFrameKey`/`placementFrameBaseKey`
  // (`persistence.ts`) recompute the frame fresh from live `state.models` on
  // every read, so there is nothing here to keep warm, and nothing that could
  // go stale under a later RTC convergence or a model leaving the federation.
  applyModelTranslation: () => {
    const apply = (state: ViewerState) => {
      refuseWhileLoading(state, []);
      return withInvalidatedContextReceipts(state, commitPlacement(state.modelPlacement));
    };
    const { modelPlacement } = get();
    if (apply(get()).modelPlacement.placements !== modelPlacement.placements) overtake(waiting, wipes(modelPlacement.preview?.modelIds ?? []));
    set(apply);
  },
  undoModelTranslation: () => replay('undo'),
  redoModelTranslation: () => replay('redo'),
  resetModelTranslations: (ids, guard) => commitTurn(api, waiting, ids, guard, (state) => {
    if (ids.some((id) => !state.models.has(id))) throw new Error('A selected model is no longer loaded.');
    refuseWhileLoading(state, ids);
    return resetPlacements(state.modelPlacement, ids);
  }, true),
  setModelRotation: (ids, rotation, guard) => {
    const drawn = drawnModels(get(), ids);
    return commitTurn(api, waiting, ids, guard, (state, waited) => {
      if (ids.some((id) => !state.models.has(id))) throw new Error('A selected model is no longer loaded.');
      refuseWhileLoading(state, ids);
      // A rotation is baked into flat mesh geometry. Pointclouds and GPU-instanced
      // occurrences are drawn from renderer data it never touches, so refuse
      // rather than turn part of the selection (see rotation-refusal.ts).
      const refusal = rotationRefusal(state, ids);
      if (refusal) throw new Error(refusal);
      const pivot = waited ? pointSince(rotation.pivot, drawn, state) : rotation.pivot;
      if (!pivot) throw placementMovedMeanwhile();
      return rotatePlacements(state.modelPlacement, ids, { ...rotation, pivot });
    });
  },
  alignModels: (ids, alignment, guard) => {
    // The four points were picked on the models as they were drawn then, the reference included: any placement or preview since may have moved one.
    const { revision } = get().modelPlacement;
    return commitTurn(api, waiting, ids, guard, (state, waited) => {
      if (waited && state.modelPlacement.revision !== revision) throw placementMovedMeanwhile();
      if (ids.some((id) => !state.models.has(id))) throw new Error('A selected model is no longer loaded.');
      refuseWhileLoading(state, ids);
      // The heading is baked like any other rotation, so the same refusal applies;
      // a pure move (heading 0) does not touch geometry.
      const refusal = alignment.heading === 0 ? null : rotationRefusal(state, ids);
      if (refusal) throw new Error(refusal);
      return alignPlacements(state.modelPlacement, ids, alignment);
    });
  },
  rebasePlacementFrame: (deltas) => set((state) => {
    const workspace = new Map([...deltas].map(([id, delta]) => [id, fromRenderTranslation(delta)] as const));
    const rebased = rebasePlacementPivots(state.modelPlacement, workspace);
    return rebased === state.modelPlacement ? {} : { modelPlacement: rebased };
  }),
  setModelPositionLocked: (modelId, locked) => { if (!get().models.has(modelId)) return;
   refuseWhileLoading(get(), [modelId]);
   overtake(waiting, wipes([modelId]));
   set((state) => {
    const base = state.modelPlacement.preview?.before.has(modelId) ? cancelPlacement(state.modelPlacement) : state.modelPlacement;
    const placements = new Map(base.placements);
    placements.set(modelId, { ...placementFor(base, modelId), locked });
    return { modelPlacement: { ...base, placements, revision: base.revision + 1 } };
   }); },
  setRepositionNudge: (metres) => {
    if (!Number.isFinite(metres) || metres <= 0) throw new Error('Nudge increment must be a positive distance.');
    set({ repositionNudge: metres });
  },
 };
};

export const modelPlacementTeardown = defineSliceTeardown('modelPlacementSlice',
  ['modelPlacement', 'repositionOpen', 'repositionNudge', 'placementStaleMeasurements'], {
    // The baselines go with the geometry they describe — nothing to restore
    // them onto once the models are gone, and they are geometry-sized.
    'session-reset': () => { modelRotationBaker.clear(); return { modelPlacement: emptyPlacementState(), repositionOpen: false, repositionNudge: 0.001, placementStaleMeasurements: new Set<string>() }; },
    'all-models-cleared': () => { modelRotationBaker.clear(); return { modelPlacement: emptyPlacementState(), repositionOpen: false, repositionNudge: 0.001, placementStaleMeasurements: new Set<string>() }; },
    'model-removed': (scope, state) => {
      modelRotationBaker.forget(scope.modelId);
      const stale = staleMeasurementIds(state);
      const stalePatch = stale.size > (state.placementStaleMeasurements?.size ?? 0)
        ? { placementStaleMeasurements: stale } : {};
      if (!state.modelPlacement) return stalePatch;
      const ids = new Set(state.models?.keys());
      ids.delete(scope.modelId);
      return { ...stalePatch, modelPlacement: retainLoadedPlacements(state.modelPlacement, ids),
        repositionOpen: ids.size > 0 && state.repositionOpen === true && !state.modelPlacement.preview?.modelIds.includes(scope.modelId) };
    },
  });
