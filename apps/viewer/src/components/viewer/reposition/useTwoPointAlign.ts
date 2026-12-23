/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The two-point align session (#11505): the mode flag, the four picked points,
 * and the apply/cancel commands. Owned by `RepositionRuntimeHost` next to the
 * pick role, published through the reposition runtime so the Local tab can show
 * it, and fed by `useRepositionPicking`'s `capture` hook so the existing pick
 * machinery (snapping, per-role model eligibility) is reused unchanged.
 */
import { useChanged } from '@/hooks/useChanged';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { resolve } from '@/i18n/registry';
import type { PlacementAnchor } from '@/lib/model-placement/state';
import { ALIGN_REFUSAL_KEYS, nextAlignStep, recordAlignPick, roleForAlignStep, solveAlignPoints,
  type AlignPoints, type AlignStep } from '@/lib/model-placement/two-point-align-session';
import type { TwoPointAlignResult } from '@/lib/model-placement/two-point-align';
import type { PickRole } from './useRepositionPicking';
import { StoredModelChangeRefused } from '@/lib/geometry-backing/stored-model-residency';
import { whenPlacementCommitted } from './placement-commit';

export interface TwoPointAlignSession {
  active: boolean;
  points: AlignPoints;
  /** The step awaiting a pick, null once all four are in. */
  step: AlignStep | null;
  /** Null until all four points are picked. */
  result: TwoPointAlignResult | null;
  /** True when a placement change cleared earlier picks. */
  cleared: boolean;
  start: () => void;
  cancel: () => void;
  repick: () => void;
  apply: () => void;
  /** Stable for the life of the host: the picking effect must not re-register
   * mid-gesture, or the click that finishes a pick would never be seen. */
  capture: (role: 'source' | 'target', anchor: PlacementAnchor) => PickRole;
}

/** What a picked point is on. A model opened again under its id is another one, even in the same place (#14787). */
function openedAs(modelId: string) {
  const model = useViewerStore.getState().models.get(modelId);
  return model && { store: model.ifcDataStore, loadedAt: model.loadedAt };
}
const placementMovedMeanwhile = () => new StoredModelChangeRefused(resolve('modelLoad.placementChanged'), 'moved');

interface Options {
  selected: readonly string[];
  reference: string;
  setRole: (role: PickRole) => void;
  setError: (message: string) => void;
}

export function useTwoPointAlign({ selected, reference, setRole, setError }: Options): TwoPointAlignSession {
  const { t } = useTranslation();
  const [active, setActive] = useState(false);
  const [points, setPoints] = useState<AlignPoints>({});
  const [cleared, setCleared] = useState(false);
  const pointsRef = useRef<AlignPoints>({});
  const activeRef = useRef(false);
  /** The apply that waits for a reopened model's shapes (#14787). It is withdrawn when its points no longer count. */
  const applyingRef = useRef<AbortController | null>(null);
  const revisionRef = useRef(0);
  /** The models the points were picked on, as they were then. */
  const pickedOnRef = useRef(new Map<string, ReturnType<typeof openedAs>>());
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const ensurePreview = useCallback(() => {
    const store = useViewerStore.getState();
    if (!store.modelPlacement.preview) store.openReposition(selectedRef.current);
  }, []);

  const commitPoints = useCallback((next: AlignPoints) => {
    applyingRef.current?.abort();
    applyingRef.current = null;
    pointsRef.current = next;
    if (!next.a) pickedOnRef.current.clear();
    revisionRef.current = useViewerStore.getState().modelPlacement.revision;
    setPoints(next);
  }, []);
  const modelsReplaced = useCallback(() => [...pickedOnRef.current].some(([id, then]) => {
    const now = openedAs(id);
    return now?.store !== then?.store || now?.loadedAt !== then?.loadedAt;
  }), []);
  const exit = useCallback(() => {
    activeRef.current = false;
    setActive(false); setCleared(false); setRole(null);
    commitPoints({});
  }, [commitPoints, setRole]);

  const start = useCallback(() => {
    if (selectedRef.current.length === 0 || !reference) return;
    // A pick needs a preview to exist (the picking hook gates on it); a pending
    // move preview is kept, and carried by the apply.
    try { ensurePreview(); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); return; }
    activeRef.current = true;
    setActive(true); setCleared(false); setError('');
    commitPoints({});
    setRole('source');
  }, [commitPoints, ensurePreview, reference, setError, setRole]);

  const repick = useCallback(() => { setCleared(false); commitPoints({}); setRole('source'); }, [commitPoints, setRole]);

  const capture = useCallback((role: 'source' | 'target', anchor: PlacementAnchor): PickRole => {
    const next = recordAlignPick(pointsRef.current, role, anchor.point);
    if (!next) return role;
    commitPoints(next);
    if (!pickedOnRef.current.has(anchor.modelId)) pickedOnRef.current.set(anchor.modelId, openedAs(anchor.modelId));
    setCleared(false);
    return roleForAlignStep(nextAlignStep(next));
  }, [commitPoints]);

  const result = useMemo(() => solveAlignPoints(points), [points]);

  const apply = useCallback(() => {
    const store = useViewerStore.getState();
    if (applyingRef.current || !activeRef.current || store.modelPlacement.revision !== revisionRef.current) return;
    try {
      const solved = solveAlignPoints(pointsRef.current);
      if (!solved) throw new Error('Pick all four points first.');
      if (!solved.ok) throw new Error(t(ALIGN_REFUSAL_KEYS[solved.reason]));
      const ids = selectedRef.current;
      const applying = new AbortController();
      const pending = store.alignModels(ids, solved.alignment, { signal: applying.signal, commit: (write) => {
        if (modelsReplaced()) throw placementMovedMeanwhile();
        write();
      } });
      if (pending) applyingRef.current = applying;
      const settled = () => { if (applyingRef.current === applying) applyingRef.current = null; };
      whenPlacementCommitted(pending, () => {
        settled();
        // Back to a fresh preview for the same models, as the move Apply does, unless the panel was closed while waiting.
        if (!pending || useViewerStore.getState().repositionOpen) store.openReposition(ids);
        setError('');
        exit();
      }, setError);
      // Refused, the picked points stay: nothing has moved, and the user can apply them again.
      pending?.catch(settled); // swallow-ok: whenPlacementCommitted shows the refusal
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  }, [exit, modelsReplaced, setError, t]);

  // A placement change after a pick (gizmo drag, nudge, undo) moves the models
  // the points were read off, so they no longer describe the scene: start over.
  useEffect(() => useViewerStore.subscribe((state, previous) => {
    const revision = state.modelPlacement.revision;
    if (revision === previous.modelPlacement.revision || revision === revisionRef.current
      || !activeRef.current || !state.repositionOpen) return;
    revisionRef.current = revision;
    // Committing a typed rotation or undoing placement ends the move preview.
    try { ensurePreview(); }
    catch (error) { exit(); setError(error instanceof Error ? error.message : String(error)); return; }
    if (pointsRef.current.a) { commitPoints({}); setCleared(true); setRole('source'); }
  }), [commitPoints, ensurePreview, exit, setError, setRole]);

  // The same when a model they were read off is closed or opened again: an apply that still waits is refused.
  useEffect(() => useViewerStore.subscribe((state, previous) => {
    if (state.models === previous.models || !activeRef.current || !modelsReplaced()) return;
    applyingRef.current?.abort(placementMovedMeanwhile());
    commitPoints({}); setCleared(true); setRole('source');
  }), [commitPoints, modelsReplaced, setRole]);

  // The picked points belong to the current moving models and reference.
  const selectionKey = JSON.stringify(selected);
  if (useChanged([selectionKey, reference]) && active) {
    activeRef.current = false;
    pointsRef.current = {};
    setActive(false); setCleared(false); setPoints({}); setRole(null);
  }
  useLayoutEffect(() => () => {
    activeRef.current = false;
    applyingRef.current?.abort(placementMovedMeanwhile());
    applyingRef.current = null;
    pointsRef.current = {};
    pickedOnRef.current.clear();
  }, [selectionKey, reference]);

  return { active, points, step: nextAlignStep(points), result, cleared, start, cancel: exit, repick, apply, capture };
}
