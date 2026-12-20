/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Restore-on-load for "save 2D drawing markup into the IFC model" (#4153):
 * when a model is parsed, populate `Drawing2DState`'s markup arrays from any
 * `DRAWING_MARKUP_OBJECTTYPE`-tagged `IfcAnnotation` entities it contains.
 *
 * ## The double-restore question (PR #4159's own localStorage restore)
 * #4159 (`useDrawing2DPersistence.ts`, `drawing2DSlice.persistence.ts`)
 * restores the SAME flat `measure2DResults`/`polygonArea2DResults`/
 * `textAnnotations2D`/`cloudAnnotations2D` fields from `localStorage`, keyed
 * by the loaded file's content hash. A model that is BOTH (a) the exact
 * bytes of a file the browser has a saved localStorage entry for, AND (b)
 * itself carries embedded markup annotations (only possible by re-opening a
 * file this feature previously saved into and then not re-exporting) has
 * two candidate sources for the same four arrays.
 *
 * An earlier version of this module resolved that with "never overwrite":
 * whichever source populated the (checked-empty) fields first wins. That
 * was wrong in two ways, not just undocumented. First, it was asymmetric in
 * fact, not just in the doc: `useDrawing2DPersistence`'s `applyHash` has
 * never had an emptiness check, so an IFC restore that happened to finish
 * first got silently clobbered the instant the localStorage hash resolved
 * — the exact opposite of "first wins". Second, even a SYMMETRIC emptiness
 * guard on both sides would still be a race: which restore's async work
 * resolves first depends on incidental timing (a hash computation vs. a
 * WASM parse), so the SAME code, same inputs, can pick either source
 * depending on nothing meaningful. And an emptiness check specifically
 * cannot even ask the right question — it cannot distinguish "no source
 * has restored yet" from "the authoritative source restored and correctly
 * produced an empty result" (e.g. the user deleted all their local markup
 * and that was saved).
 *
 * The rule this module now enforces: LOCALSTORAGE IS AUTHORITATIVE,
 * EXPLICITLY, NOT BY TIMING. A `localStorage` entry for this exact
 * full-content hash can only exist because a session in this browser
 * already had these exact bytes open — whatever that session drew (or
 * deleted) is therefore never staler than whatever is embedded in the file,
 * only possibly newer. `tryRestoreDrawingMarkup` below calls
 * `useDrawing2DPersistence.ts`'s `hasPersistedMarkupEntryFor` before ever
 * restoring the IFC's embedded markup: if that reports `'pending'` (the
 * hash hasn't resolved yet), this module WAITS, via
 * `onLocalStorageDecidedFor`, rather than racing it; if it reports `true`
 * (a saved entry with markup, or one that records absorbed embedded markup —
 * see `drawingMarkupRestorePrecedence.ts`'s `outranksEmbeddedMarkup`), this
 * restore backs off for good; only `false` (no such entry — never saved for
 * this file, an empty entry persisted by a display-option change before any
 * markup existed, or `localStorage` unavailable) lets the IFC-embedded markup
 * through. The outcome is a pure function of the saved entry, never of which
 * promise happened to settle first.
 *
 * A restore that applies records what it read as absorbed
 * (`drawing-markup-absorbed.ts`) before writing; "save markup to model"
 * replaces only absorbed embedded annotations, so markup this restore never
 * loaded (it backed off, or the user drew first) is never deleted by a save.
 *
 * `restoredForModel` additionally makes each model's restore attempt
 * run-once-until-emptied: a model this session already attempted (whether
 * it found markup or not) is not retried on every parse-cache notification
 * or remount, so drawing on a blank model and then having a LATER parse-cache
 * tick (e.g. a federated sibling model finishing its own parse) never
 * suddenly injects the model's embedded markup over what the user just drew.
 */

import { mergeRestoredMeasures, mergeRestoredDimensions } from '@/lib/export/drawing-annotation-restore';
import { canReadDrawingAnnotations, restorableDrawingAnnotationRecords, restoredDrawingAnnotations } from '@/lib/export/drawing-annotations';
import { useLoadWindowHold } from './loadWindow.js';
import { useEffect } from 'react';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import {
  hasEmbeddedDrawingMarkup,
  prepareDrawingMarkupScan,
  restoreDrawingMarkupFromModel,
  restoredEmbeddedMarkupIdentities,
} from '@/lib/drawing2d-markup/drawing-markup-restore';
import { absorbEmbeddedMarkup } from '@/lib/drawing2d-markup/drawing-markup-absorbed';
import { ensureParseFor, subscribeToParseCache } from './symbolic-parse-cache.js';
import { hasPersistedMarkupEntryFor, onLocalStorageDecidedFor } from './useDrawing2DPersistence.js';

/** Models this session has already attempted a restore for — see the module doc. */
const restoredForModel = new Map<string, WeakRef<File> | undefined>();

function markRestored(modelId: string): void {
  const source = useViewerStore.getState().models.get(modelId)?.sourceFile;
  restoredForModel.set(modelId, source ? new WeakRef(source) : undefined);
}

/**
 * Models currently waiting on #4159's localStorage precedence decision —
 * see `tryRestoreDrawingMarkup`. Prevents piling up a redundant
 * `onLocalStorageDecidedFor` listener per parse-cache notification while
 * still pending. Keyed to the listener's OWN unsubscribe function (rather
 * than a bare `Set`) so `cancelPendingRestoreWaitFor` below can actually
 * remove a stale listener from `useDrawing2DPersistence.ts`'s
 * `decidedListeners` map instead of just forgetting we registered one — see
 * that function's doc for why a stale listener is worth removing at all.
 */
const awaitingLocalStorageDecision = new Map<string, () => void>();

/**
 * Cancel `modelId`'s in-flight wait on localStorage's precedence decision,
 * if one is registered — call when it is no longer needed: the model was
 * switched away from (its `useDrawingMarkupRestoreOnLoad` effect is
 * cleaning up) or its `dataStore` changed out from under it. Without this,
 * an `onLocalStorageDecidedFor` listener registered for a model that is
 * switched away from while its hash is still resolving stays in
 * `decidedListeners` until that promise finally settles, then fires and
 * no-ops against `tryRestoreDrawingMarkup`'s own `activeModelId` guard — a
 * real listener leak, just a self-clearing one bounded by however long the
 * hash takes.
 *
 * Safe to drop: cancelling here never loses a legitimate pending restore.
 * `tryRestoreDrawingMarkup` already refuses to write for any model that
 * is not the active one, so a restore for a model that has been switched
 * away from cannot happen anyway until that model is active again — and
 * revisiting the model re-runs `useDrawingMarkupRestoreOnLoad`'s effect,
 * which calls `tryRestoreDrawingMarkup(activeModelId)` again immediately,
 * re-registering a fresh listener if the hash is still pending then. This
 * is the same reasoning `restoredForModel` already leans on for a fully
 * concluded restore; this just applies it to one still in flight.
 */
function cancelPendingRestoreWaitFor(modelId: string): void {
  const unsubscribe = awaitingLocalStorageDecision.get(modelId);
  if (!unsubscribe) return;
  awaitingLocalStorageDecision.delete(modelId);
  unsubscribe();
}

function markupFieldsEmpty(): boolean {
  const s = useViewerStore.getState();
  return (
    s.measure2DResults.length === 0 &&
    s.polygonArea2DResults.length === 0 &&
    s.textAnnotations2D.length === 0 &&
    s.cloudAnnotations2D.length === 0 &&
    s.dimensions2D.length === 0 && s.tagAnnotations2D.length === 0
  );
}

/**
 * Attempt to restore `modelId`'s embedded markup. Safe to call repeatedly —
 * a no-op once this model has been attempted, once another source has
 * populated the fields, or once the model is no longer the active one.
 * Exported (rather than kept as a hook-internal closure) so tests can call
 * it bare, without mounting the hook through React — the flat-field
 * overwrite this guards against is exactly the kind of synchronous-store
 * race `act()` batching would mask.
 */
export function tryRestoreDrawingMarkup(modelId: string, requestParse = false): void {
  if (restoredForModel.has(modelId)
    && restoredForModel.get(modelId)?.deref() === useViewerStore.getState().models.get(modelId)?.sourceFile) return;
  if (useViewerStore.getState().activeModelId !== modelId) return;
  const state = useViewerStore.getState();
  const store = state.models.get(modelId)?.ifcDataStore ?? (modelId === 'legacy' ? state.ifcDataStore : null);
  // Do not mark a loading model attempted or request a parse until it is readable.
  if (!canReadDrawingAnnotations(store)) return;
  if (!markupFieldsEmpty()) {
    // Something else (a user drawing) already populated this model's
    // fields — never overwrite it.
    markRestored(modelId);
    return;
  }

  // Explicit precedence over #4159's localStorage restore (see module
  // doc): never guess from array emptiness alone, ask whether a saved
  // entry exists for this exact file.
  const persisted = hasPersistedMarkupEntryFor(modelId);
  if (persisted === 'pending') {
    // #9621: precedence gates the WRITE, not a candidate's worker request.
    // With overlays hidden this hook is the only parse producer. Keep it
    // parallel with the hash, while still skipping provably blank sources.
    if (requestParse && hasEmbeddedDrawingMarkup(store, state.getMutationView(modelId) ?? undefined)) {
      ensureParseFor([{ store, mutationView: state.getMutationView(modelId) ?? undefined }]);
    }
    if (!awaitingLocalStorageDecision.has(modelId)) {
      const unsubscribe = onLocalStorageDecidedFor(modelId, () => {
        awaitingLocalStorageDecision.delete(modelId);
        tryRestoreDrawingMarkup(modelId, requestParse);
      });
      awaitingLocalStorageDecision.set(modelId, unsubscribe);
    }
    return;
  }
  if (persisted) {
    // A localStorage entry for this exact file holds a markup decision —
    // it always wins over the IFC's embedded markup. Back off for good.
    markRestored(modelId);
    return;
  }

  const annotations = restoredDrawingAnnotations(store, modelId, state.getMutationView(modelId) ?? undefined);
  if (!hasEmbeddedDrawingMarkup(store, state.getMutationView(modelId) ?? undefined)) {
    markRestored(modelId);
    if (annotations) {
      absorbEmbeddedMarkup(modelId, restorableDrawingAnnotationRecords(store, state.getMutationView(modelId) ?? undefined).map(record => record.identity));
      const { paperScale, ...fields } = annotations;
      useViewerStore.setState({ ...fields, drawing2DDisplayOptions: { ...state.drawing2DDisplayOptions, scale: paperScale }, dimension2DUndo: [], dimension2DRedo: [] });
    }
    return;
  }
  const result = restoreDrawingMarkupFromModel(modelId);
  if (!result) {
    if (requestParse) ensureParseFor([{ store, mutationView: state.getMutationView(modelId) ?? undefined }]);
    return; // retry on parse publication or RTC readiness
  }

  markRestored(modelId);
  const total =
    result.measure2DResults.length +
    result.polygonArea2DResults.length +
    result.textAnnotations2D.length +
    result.cloudAnnotations2D.length +
    result.dimensions2D.length +
    (annotations ? annotations.measure2DResults.length + annotations.dimensions2D.length + annotations.tagAnnotations2D.length : 0);
  if (total === 0) return;

  // Re-check immediately before writing: resolving `result` above is
  // synchronous, but another subscriber to the SAME store notification that
  // triggered this call may have already run its own write.
  if (!markupFieldsEmpty() || useViewerStore.getState().activeModelId !== modelId) return;

  // Before the write: the save subscription persists the set with it.
  absorbEmbeddedMarkup(modelId, restoredEmbeddedMarkupIdentities(modelId, result));
  if (annotations) absorbEmbeddedMarkup(modelId, restorableDrawingAnnotationRecords(store, state.getMutationView(modelId) ?? undefined).map(record => record.identity));
  useViewerStore.setState({
    measure2DResults: mergeRestoredMeasures(result.measure2DResults, annotations?.measure2DResults ?? []),
    polygonArea2DResults: result.polygonArea2DResults,
    textAnnotations2D: result.textAnnotations2D,
    cloudAnnotations2D: result.cloudAnnotations2D,
    dimensions2D: mergeRestoredDimensions(result.dimensions2D, annotations?.dimensions2D ?? []),
    ...(annotations ? { tagAnnotations2D: annotations.tagAnnotations2D, drawing2DPlane: annotations.drawing2DPlane,
      drawing2DDisplayOptions: { ...state.drawing2DDisplayOptions, scale: annotations.paperScale } } : {}),
    dimension2DUndo: [],
    dimension2DRedo: [],
  });
}

/** @internal test-only reset of the module-level restore-attempt tracking. */
export function __resetDrawingMarkupRestoreForTests(): void {
  restoredForModel.clear();
  awaitingLocalStorageDecision.clear();
}

/**
 * Mounted once, unconditionally, in `DrawingRuntimeHost` (#5492) — same
 * placement convention #4159's `useDrawing2DPersistence` documents for
 * itself, so restore runs as soon as a model loads even with no drawing view
 * on screen.
 */
export function useDrawingMarkupRestoreOnLoad(): void {
  const activeModelId = useViewerStore((s) => s.activeModelId);
  const dataStore = useViewerStore((s): IfcDataStore | undefined => {
    if (!s.activeModelId) return undefined;
    return s.models.get(s.activeModelId)?.ifcDataStore ?? (s.activeModelId === 'legacy' ? s.ifcDataStore ?? undefined : undefined);
  });
  // `ensureParseFor` deliberately does nothing while mesh RTC provenance is
  // pending. Subscribe to its publication so this effect retries instead of
  // waiting forever for a parse-cache notification that cannot yet exist.
  const rtcPublication = useViewerStore((s) => {
    if (!s.activeModelId) return null;
    const model = s.models.get(s.activeModelId);
    if (model) {
      return model.geometryResult?.coordinateInfo?.wasmRtcFrame ?? model.loadState ?? null;
    }
    if (s.activeModelId === 'legacy') {
      return s.geometryResult?.coordinateInfo?.wasmRtcFrame ?? s.loading;
    }
    return null;
  });

  // Restoring needs the symbolic parse, whose spatial key walks the model: wait
  // while this model loads (loadWindow.ts) instead of running inside its load.
  const restoreHeld = useLoadWindowHold().isHeld(activeModelId ?? 'legacy');

  useEffect(() => {
    if (!activeModelId || !dataStore || restoreHeld) return;
    const controller = new AbortController();
    let unsubscribeParseCache: (() => void) | undefined;
    const start = () => {
      if (controller.signal.aborted) return;
      tryRestoreDrawingMarkup(activeModelId, true);
      unsubscribeParseCache = subscribeToParseCache(() => tryRestoreDrawingMarkup(activeModelId, true));
    };
    // The first parse notification must not trigger a synchronous whole-file
    // read while the scan is pending. start() reads the latest cache and edits.
    const scan = dataStore.source?.byteLength > 1024 * 1024 && canReadDrawingAnnotations(dataStore)
      && markupFieldsEmpty()
      && hasPersistedMarkupEntryFor(activeModelId) !== true
      && !useViewerStore.getState().getMutationView(activeModelId)?.hasPendingChanges()
      ? prepareDrawingMarkupScan(dataStore.source, controller.signal) : undefined;
    if (scan) {
      void scan.then(start).catch((error: unknown) => {
        console.warn('[Drawing markup] Restore failed', error);
      });
    } else {
      start();
    }
    return () => {
      controller.abort();
      unsubscribeParseCache?.();
      // This model is no longer the one this effect is watching (switched
      // away from, or unmounted) — drop its in-flight localStorage-decision
      // wait, if any. See `cancelPendingRestoreWaitFor`'s doc for why this
      // cannot drop a restore that still needs to happen: revisiting the
      // model re-runs this effect, which calls `tryRestoreDrawingMarkup`
      // again immediately and re-registers a fresh wait if still pending.
      cancelPendingRestoreWaitFor(activeModelId);
    };
  }, [activeModelId, dataStore, restoreHeld, rtcPublication]);
}
