/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import {
  clashElementCache,
  clashElementCachePlacementIsCurrent,
  clashElementIdentity,
} from '@/lib/clash/element-cache';
import { levelShiftSince, shiftedClashBounds, shiftedPositions } from '@/lib/clash/level-shift';
import { useViewerStore } from '@/store';
import { applyLevelDisplayMode } from '@/store/levelDisplay';
import type { ClashFocusMode } from '@/store/slices/clashSlice';
import { type Clash, type ClashElementRef } from '@ifc-lite/clash';
import { contactClusters } from '@ifc-lite/clash/contact';
import { buildClashPairColors, CLASH_COLOR_A } from '@/lib/clash/clash-colors';
import { clashFramingBounds } from '@/lib/clash/clash-framing';
import { contactLineList } from '@/lib/clash/contact-lines';
import { computeClashIntersectionSolid } from '@/lib/clash/intersection-solid';
import { paintClashOverLens } from '@/lib/clash/clash-overlay-paint';
import { focusClashGroup } from '@/lib/clash/group-focus';
import { releaseOwnedClashVisibility } from '@/lib/clash/visibility-ownership';
import { clashRefModelIsCurrent } from '@/lib/clash/federation-identity';
import {
  assertClashPairCurrent,
  captureClashPairGuard,
  needsStoredOperand,
  resolveClashElementOnDemand,
  resolveClashPairWithStoredShapes,
  type ResolvedFocusGeometry,
} from '@/lib/clash/clash-focus-resolve';
import { ModelShapesChangedError, ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { storedShapesDisplaced } from '@/lib/geometry-backing/stored-shapes-frame';

function geometryMatches(live: ResolvedFocusGeometry, cached: ResolvedFocusGeometry | null): boolean {
  if (!cached || live.positions.length !== cached.positions.length || live.indices.length !== cached.indices.length) return false;
  for (let i = 0; i < live.indices.length; i++) if (live.indices[i] !== cached.indices[i]) return false;
  for (let i = 0; i < live.positions.length; i++) if (Math.abs(live.positions[i] - cached.positions[i]) > 1e-5) return false;
  return true;
}
interface SelectionRef {
  modelId: string;
  expressId: number;
}
export const CLASH_SUPERSEDED_MESSAGE =
  'The model data was replaced since this clash run, so these results no longer match it. Re-run detection.';
export const CLASH_MODEL_UNLOADED_MESSAGE =
  'A model these clash results reference is no longer loaded, so its rows cannot be opened. Load it again, or re-run detection.';
export const CLASH_REF_UNRESOLVED_MESSAGE =
  'Some clash rows reference elements that are no longer in the model they were found in, so those rows cannot be opened.';
export function createClashFocus(options: {
  installClashIsolation: (ids: Set<number>) => void;
  installClashGhost: (ids: Set<number>) => void;
  computeSolid?: typeof computeClashIntersectionSolid;
}) {
  const { installClashIsolation, installClashGhost, computeSolid = computeClashIntersectionSolid } = options;
  const refOf = (ref: ClashElementRef): SelectionRef | null => {
    const state = useViewerStore.getState();
    const loaded = state.models.has(ref.model);
    if (!clashRefModelIsCurrent(state.clashRawResult, ref.model, state.models)) {
      const message = loaded ? CLASH_SUPERSEDED_MESSAGE : CLASH_MODEL_UNLOADED_MESSAGE;
      if (state.clashError !== message) state.setClashError(message, loaded ? 'stale' : 'unavailable');
      return null;
    }
    if (loaded) {
      const resolved = state.resolveGlobalIdInModel(ref.model, ref.ref);
      if (!resolved && state.clashError !== CLASH_REF_UNRESOLVED_MESSAGE) {
        state.setClashError(CLASH_REF_UNRESOLVED_MESSAGE, 'unavailable');
      }
      return resolved;
    }
    const resolved = state.fromGlobalId(ref.ref);
    if (!resolved && state.clashError !== CLASH_MODEL_UNLOADED_MESSAGE) state.setClashError(CLASH_MODEL_UNLOADED_MESSAGE, 'unavailable');
    return resolved;
  };
  const applyFocusMode = (globalIds: number[], mode: ClashFocusMode): void => {
    // A storey or class filter hides elements on its own channel, so in every
    // mode it could leave out the pair the camera frames (#13864). Exploded hides
    // nothing and stays on: the solid and lines are cut from the lifted geometry.
    const shown = useViewerStore.getState();
    if (shown.levelDisplayMode === 'solo') applyLevelDisplayMode('stacked');
    else if (shown.selectedStoreys.size > 0) shown.clearStoreySelection();
    if (shown.classFilter !== null) shown.clearClassFilter();
    if (mode === 'isolate') installClashIsolation(new Set(globalIds));
    else if (mode === 'ghost') installClashGhost(new Set(globalIds));
    else {
      // The clashing elements must always be visible, so Highlight clears every
      // isolation and X-ray, whoever installed it (#13864).
      const state = useViewerStore.getState();
      state.clearIsolation();
      state.clearGhost();
      state.setClashVisibilityOwned(null);
    }
  };
  /** `signal`: a capture that owns this focus; its cancellation drops the pending framing. */
  const focusClashes = (clashes: readonly Clash[], mode: ClashFocusMode = 'highlight', signal?: AbortSignal) =>
    focusClashGroup(clashes, refOf, applyFocusMode, mode, signal);
  const focusClash = (clash: Clash, mode: ClashFocusMode = 'highlight'): boolean => {
    const state = useViewerStore.getState();
    const a = refOf(clash.a);
    const b = refOf(clash.b);
    const refs = [a, b].filter((r): r is SelectionRef => r !== null);
    if (refs.length === 0) return false;
    const globalIds: number[] = [];
    if (a) globalIds.push(clash.a.ref);
    if (b) globalIds.push(clash.b.ref);
    state.clearEntitySelection();
    state.setSelectedEntityIds([...globalIds].reverse());
    state.addEntitiesToSelection([...refs].reverse());
    const colors = buildClashPairColors(a ? clash.a.ref : null, b ? clash.b.ref : null);
    state.setClashHighlightColors(colors);
    let contactDrawn = false;
    // What the run stored stays where detection found it when the storeys are
    // exploded or stacked since, so it moves by the difference (#14575).
    const shiftOf = levelShiftSince(state.clashRawResult, state);
    const bounds = clash.bounds ? shiftedClashBounds(clash.bounds, shiftOf(clash.a), shiftOf(clash.b)) : null;
    const keptCopy = (ref: ClashElementRef): ResolvedFocusGeometry | null => {
      const kept = clashElementCache.current.get(clashElementIdentity(ref));
      return kept ? { key: kept.key, positions: shiftedPositions(kept.positions, shiftOf(ref)), indices: kept.indices } : null;
    };
    // The pair as shown now comes first, the copies a main-thread run keeps second.
    // Both shapes come from one source: one of them may predate a model edit.
    // A mesh whose CPU buffers were released reads as empty and does not count.
    const hasShape = (shape: ResolvedFocusGeometry | null): shape is ResolvedFocusGeometry =>
      Boolean(shape && shape.positions.length > 0 && shape.indices.length > 0);
    const syncA = a ? resolveClashElementOnDemand(clash.a) : null;
    const syncB = b ? resolveClashElementOnDemand(clash.b) : null;
    const hasLiveA = hasShape(syncA);
    const hasLiveB = hasShape(syncB);
    const pairFrom = (read: (ref: ClashElementRef) => ResolvedFocusGeometry | null) => {
      const pair = [a && read(clash.a), b && read(clash.b)] as const;
      return pair.every((shape) => shape?.positions.length && shape.indices.length) ? pair : null;
    };
    const needsStoredA = Boolean(a && needsStoredOperand(state, clash.a, syncA));
    const needsStoredB = Boolean(b && needsStoredOperand(state, clash.b, syncB));
    const storedMissing = Boolean(a && b && (needsStoredA || needsStoredB));
    const isDeletedStored = (ref: ClashElementRef, needsStored: boolean): boolean => {
      if (!needsStored) return false;
      const localId = state.resolveGlobalIdInModel(ref.model, ref.ref)?.expressId ?? ref.ref;
      return Boolean(state.getMutationView(ref.model)?.isDeleted(localId));
    };
    const canUseCache = (): boolean => {
      if (!clashElementCachePlacementIsCurrent(state)) return false;
      const modelA = needsStoredA ? state.models.get(clash.a.model) : undefined;
      const modelB = needsStoredB ? state.models.get(clash.b.model) : undefined;
      if ((modelA && storedShapesDisplaced(state, modelA)) || (modelB && storedShapesDisplaced(state, modelB))) return false;
      if (hasLiveA && !geometryMatches(syncA, keptCopy(clash.a))) return false;
      if (hasLiveB && !geometryMatches(syncB, keptCopy(clash.b))) return false;
      if (storedMissing && (hasLiveA || hasLiveB)) {
        // Live operand matches the cached copy: keep the historical cache pair only
        // when the stored partner was deleted (OPFS readback would filter it out).
        return isDeletedStored(clash.a, needsStoredA) || isDeletedStored(clash.b, needsStoredB);
      }
      return true;
    };
    const [elA, elB] = (hasLiveA && hasLiveB)
      ? [syncA, syncB] as const
      : (canUseCache() ? pairFrom(keptCopy) : null) ?? [];

    const drawContactLines = (first: ResolvedFocusGeometry, second: ResolvedFocusGeometry): boolean => {
      const current = useViewerStore.getState();
      try {
        const clusters = contactClusters(
          { id: first.key, positions: first.positions, indices: first.indices },
          { id: second.key, positions: second.positions, indices: second.indices },
          { epsilon: Math.max(current.clashTolerance, 0.002) },
        );
        const vertices = contactLineList(clusters);
        if (vertices.length >= 6) {
          current.setClashContactLines({ vertices });
          current.setClashOverlapBox(null);
          return true;
        }
      } catch (error) {
        console.warn('[clash] Contact interface unavailable; displaying native overlap bounds.', error);
      }
      return false;
    };

    if (elA && elB) contactDrawn = drawContactLines(elA, elB);
    if (!contactDrawn) {
      state.setClashContactLines(null);
      state.setClashOverlapBox(bounds);
    }
    applyFocusMode(globalIds, mode);
    paintClashOverLens(colors);
    state.setClashSelectedId(clash.id);
    const framing = bounds ? clashFramingBounds(bounds) : null;
    requestAnimationFrame(() => {
      const cb = useViewerStore.getState().cameraCallbacks;
      if (framing && cb.frameClashRegion) {
        cb.frameClashRegion(
          { x: framing.min[0], y: framing.min[1], z: framing.min[2] },
          { x: framing.max[0], y: framing.max[1], z: framing.max[2] },
        );
      } else {
        cb.frameSelection?.();
      }
    });
    const storedCoordModels = new Set<string>();
    if (!(elA && elB)) {
      if (needsStoredA) storedCoordModels.add(clash.a.model);
      if (needsStoredB) storedCoordModels.add(clash.b.model);
    }
    const guard = captureClashPairGuard(clash.a, clash.b, storedCoordModels);
    const mySolidRequestSeq = useViewerStore.getState().clashSolidRequestSeq;
    const isStillCurrent = () => {
      const s = useViewerStore.getState();
      return s.clashSolidRequestSeq === mySolidRequestSeq && s.clashSelectedId === clash.id;
    };
    const reportStalePair = (error: unknown) => {
      if (!isStillCurrent()) return;
      const s = useViewerStore.getState();
      s.setClashContactLines(null);
      s.setClashSolidUnavailable('empty-operand', 0, 0);
      if (error instanceof ModelShapesUnreadableError) {
        s.setClashError(error.message, error instanceof ModelShapesChangedError ? 'stale' : 'unavailable');
      }
    };
    const computeSolidFor = (first: ResolvedFocusGeometry, second: ResolvedFocusGeometry) => {
      computeSolid(first.positions, first.indices, second.positions, second.indices)
        .then((result) => {
          if (!isStillCurrent()) return;
          try {
            assertClashPairCurrent(guard);
          } catch (error) {
            reportStalePair(error);
            return;
          }
          const s = useViewerStore.getState();
          if (result.isSolid) {
            // The solid sits inside the pair, so the pair must be see-through
            // for it to read. Keep the chosen mode for everything else (#13864):
            // Ghost ghosts the rest of the scene, as before; Isolate and
            // Highlight leave their visibility alone. In every mode the pair is
            // recorded so the frame draws it tinted and see-through.
            s.setClashSolid(
              { positions: result.positions, indices: result.indices }, result.volumeM3,
              new Set(globalIds),
            );
            if (mode === 'ghost') installClashGhost(new Set<number>());
            // Keep the pair's two clash colours: drawn see-through, they still
            // tell which two elements clash, with the solid inside them.
            s.setClashHighlightColors(colors);
            paintClashOverLens(colors);
            s.setClashContactLines(null);
            s.setClashOverlapBox(null);
          } else {
            s.setClashSolidUnavailable(result.reason, result.thicknessM, result.requiredM);
          }
        })
        .catch(() => {
          if (!isStillCurrent()) return;
          try {
            assertClashPairCurrent(guard);
          } catch (error) {
            reportStalePair(error);
            return;
          }
          useViewerStore.getState().setClashSolidUnavailable('compute-error', 0, 0);
        });
    };

    state.setClashSolidComputing();
    if (elA && elB) {
      computeSolidFor(elA, elB);
    } else {
      const pendingPair = a && b
        ? resolveClashPairWithStoredShapes(clash.a, clash.b, syncA, syncB, guard, isStillCurrent)
        : null;
      if (pendingPair) {
        pendingPair.then((resolved) => {
          if (!isStillCurrent()) return;
          try {
            assertClashPairCurrent(guard);
          } catch (error) {
            reportStalePair(error);
            return;
          }
          if (!resolved) {
            useViewerStore.getState().setClashSolidUnavailable('empty-operand', 0, 0);
            return;
          }
          const [storedA, storedB] = resolved;
          drawContactLines(storedA, storedB);
          computeSolidFor(storedA, storedB);
        }).catch(reportStalePair);
      } else {
        state.setClashSolidUnavailable('empty-operand', 0, 0);
      }
    }
    return true;
  };
  const selectElement = (el: ClashElementRef, mode: ClashFocusMode = 'highlight'): boolean => {
    const state = useViewerStore.getState();
    const ref = refOf(el);
    if (!ref) return false;
    state.clearEntitySelection();
    state.setSelectedEntityIds([el.ref]);
    state.addEntitiesToSelection([ref]);
    const one = new Map<number, [number, number, number, number]>([[el.ref, CLASH_COLOR_A]]);
    state.setClashHighlightColors(one);
    state.setPendingColorUpdates(one);
    state.setClashOverlapBox(null);
    state.setClashContactLines(null);
    state.clearClashSolid();
    applyFocusMode([el.ref], mode);
    requestAnimationFrame(() => state.cameraCallbacks.frameSelection?.());
    return true;
  };
  const highlightAll = (): void => {
    const state = useViewerStore.getState();
    const current = state.clashResult;
    if (!current) return;
    const globalIds = new Set<number>();
    const refs: SelectionRef[] = [];
    const seenRefKey = new Set<string>();
    const modelCurrentCache = new Map<string, boolean>();
    const fastRefOf = (el: ClashElementRef): SelectionRef | null => {
      let valid = modelCurrentCache.get(el.model);
      if (valid === undefined) {
        valid = clashRefModelIsCurrent(state.clashRawResult, el.model, state.models);
        modelCurrentCache.set(el.model, valid);
      }
      if (!valid) return refOf(el);
      const resolved = state.models.has(el.model)
        ? state.resolveGlobalIdInModel(el.model, el.ref)
        : state.fromGlobalId(el.ref);
      return resolved ?? refOf(el);
    };
    for (const clash of current.clashes) {
      for (const el of [clash.a, clash.b]) {
        const key = `${el.model}\0${el.ref}`;
        if (seenRefKey.has(key)) continue;
        seenRefKey.add(key);
        const ref = fastRefOf(el);
        if (ref) {
          globalIds.add(el.ref);
          refs.push(ref);
        }
      }
    }
    if (globalIds.size === 0) return;
    releaseOwnedClashVisibility(state);
    const colors = new Map<number, [number, number, number, number]>();
    for (const id of globalIds) colors.set(id, CLASH_COLOR_A);
    const pending = state.lensAppliedColors?.size
      ? new Map<number, [number, number, number, number]>([...state.lensAppliedColors, ...colors])
      : colors;
    state.setSelectedEntityIds([...globalIds]);
    state.addEntitiesToSelection(refs);
    state.setClashHighlightColors(colors);
    state.setPendingColorUpdates(pending);
    state.setClashOverlapBox(null);
    state.setClashContactLines(null);
    state.clearClashSolid();
  };
  const clearHighlight = (): void => {
    const state = useViewerStore.getState();
    state.clearEntitySelection();
    state.clearIsolation();
    state.clearGhost();
    state.clearClashFocus();
    state.setPendingColorUpdates(state.lensAppliedColors ?? new Map());
  };
  return { focusClash, focusClashes, selectElement, highlightAll, clearHighlight };
}
