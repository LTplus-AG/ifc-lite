/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Wires `drawing2DSlice.persistence.ts` up to the live store (issue #4153).
 *
 * `drawing2DSlice.ts` is at its module-size budget, and the scoping key this
 * needs — a model content hash — is not known at slice-init time (no model
 * is loaded yet when the store is constructed).
 * So this lives as an external bridge instead of slice actions: this React
 * hook resolves the active model's content hash and restores its markup;
 * `drawingMarkupSave.ts` (split out at the same time, module-size budget)
 * owns the raw store subscription that saves on every change to the
 * persisted fields — mirroring "call from the slice initializer and on each
 * mutating action" without adding either to the slice itself. See that
 * module's doc for the save path's own two-bug history (#4159 Bug 2, Bug 4)
 * and why it derives its scoping hash synchronously rather than from a
 * variable this hook owns.
 *
 * Mounted once, unconditionally, in `DrawingRuntimeHost` (#5492), which has
 * no view of its own, so restore runs as soon as a model loads even with no
 * drawing view on screen.
 *
 * `dxfUnderlays` (issue #4153, reopened) rides the same resolved hash but is
 * NOT one of `drawingMarkupSave.ts`'s five committed fields — it is
 * IndexedDB-backed (`drawing2DSlice.dxfPersistence.ts`) and additively
 * restored by `dxfUnderlaySave.ts`'s `restoreDxfUnderlaysFor`, called from
 * `applyHash` below once the hash resolves. See that module's doc for why
 * its restore never clears or replaces the live array the way the markup
 * fields do.
 */

import { restoreElementTags } from '@/lib/drawing/tag-persistence';
import type { DrawingSheet } from '@ifc-lite/drawing-2d';
import type { GeometryResult } from '@ifc-lite/geometry';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useViewerStore } from '@/store';
import { getDefaultDrawing2DState } from '@/store/slices/drawing2DSlice.js';
import { FIRST_SECTION_PLANE_NAME } from '@/lib/section/section-plane-set';
import { restoredCutPosition } from '@/lib/section/section-distance';
import { rebaseDimensionHistory } from '@/store/slices/drawing2DDimensionHistory.js';
import { identifyLoadedPlacementSource } from '@/lib/model-placement/loaded-source-identity';
import { placementSourceIdentity } from '@/lib/model-placement/source-identity';
import { loadDrawing2DEntry, defaultMarkupPatch, suppressNextSaveFor, type PersistedDrawing2DEntry } from '@/store/slices/drawing2DSlice.persistence.js';
import { setCachedHash, notifyDecided } from './drawingMarkupRestorePrecedence.js';
import { absorbEmbeddedMarkup, absorbEmbeddedMarkupOnceReadable, forgetAbsorbedEmbeddedMarkup } from '@/lib/drawing2d-markup/drawing-markup-absorbed';
import { legacyEntryEmbeddedMarkupIdentities } from '@/lib/drawing2d-markup/drawing-markup-legacy-absorbed';
import {
  resetSaveState, beginRestore, endRestore, setRestoredSectionConfig, consumeRestoredSectionConfig,
  ensureSaveSubscription, subscribeModelActivations, modelActivationEpoch,
} from './drawingMarkupSave.js';
import { ensureSheetPersistence, hasUnsavedSheetEdit, settleSheetHash } from './sheetPersistence.js';
import {
  drawingPersistenceOnDemand as drawingKey,
  ensureDxfUnderlaySaveSubscription,
  restoreDxfUnderlaysFor,
  settleDxfUnderlayHash,
  waitForPendingDxfUnderlaySave,
} from './dxfUnderlaySave.js';
import type { DrawingKeyHost, UnionById } from './drawingPersistenceKey.js';

export { hasPersistedMarkupEntryFor, onLocalStorageDecidedFor } from './drawingMarkupRestorePrecedence.js';
export { notifyDrawing2DSectionConfig, saveGeneratedSectionConfig, consumeRestoredSectionConfig } from './drawingMarkupSave.js';

/**
 * The key resolver and the legacy-key move (#7035) are imported on demand
 * (`drawingKey`): this hook is in the viewer's eager bundle and they need not
 * be. What they use from modules that ARE eager is handed over, so importing
 * them does not pull those modules into chunks of their own.
 */
const keyHost: DrawingKeyHost = { identifyLoadedPlacementSource, placementSourceIdentity, hasUnsavedSheetEdit, waitForPendingDxfUnderlaySave };

/**
 * Resolves the active model's content hash and restores that model's
 * persisted markup into the store. The hash is the load's placement identity
 * (`FederatedModel.sourceContentHash`, a SHA-256 over every byte of the file
 * in 1 MiB chunks; see `drawingPersistenceKey.ts`, #7035), NOT the
 * window-sampled fingerprint `services/ifc-cache.ts` keys its geometry cache
 * on: that sampler is a deliberately O(1) cache-lookup key with a proven
 * blind spot (an edit landing between its sample windows is invisible to
 * it — see `@ifc-lite/cache`'s `source-fingerprint.ts`'s docs), safe there only because a
 * false key-hit is still gated by an mtime guard and a full-content
 * revalidation layer. Markup restore has no such second gate —
 * whatever this resolves to is used directly as the `localStorage` key — so
 * it must be an identity that cannot collide on two genuinely different
 * models, not merely a fast one. Restores defaults (i.e. does nothing — the
 * fields are already `[]`/defaults after `resetViewerState`) when nothing is
 * saved for the hash, or when there is no hash at all (no `sourceFile`, or
 * no digest available), which leaves that load non-persisted rather than
 * throwing.
 *
 * ## Precedence over #4170's IFC-embedded restore (`useDrawingMarkupRestoreOnLoad.ts`)
 * `applyHash` below writes unconditionally — no emptiness check — by
 * design: a `localStorage` entry, when one exists for this exact
 * full-content hash, is ALWAYS authoritative over whatever markup happens
 * to be embedded in the IFC bytes themselves, never merely "whichever
 * source got there first". Two reasons. First, the hash is the file's true
 * content — a `localStorage` entry keyed to it can only exist because a
 * session in THIS browser already had these exact bytes open; anything
 * that session then drew (or deleted) is necessarily at least as recent as
 * whatever was embedded in the file before that session started, so it is
 * never staler, only possibly newer. Second, and more important: a rule
 * that instead let "whichever restore's async work resolves first" decide
 * would make the SAME code produce different results across runs for the
 * SAME inputs, only because of incidental timing — a hash computation or a
 * WASM parse finishing a few milliseconds sooner or later. That is a race
 * even when neither outcome is technically "wrong" in isolation, and
 * `hasPersistedMarkupEntryFor`/`onLocalStorageDecidedFor` exist so the IFC
 * restore can wait for this decision instead of guessing from current
 * array contents (which can't tell "no source has run yet" apart from
 * "this source ran and correctly produced empty").
 */
export function useDrawing2DPersistence(): void {
  const activeModelId = useViewerStore((s) => s.activeModelId);
  const activeSourceFile = useViewerStore((s) => s.activeModelId ? s.models.get(s.activeModelId)?.sourceFile : undefined);
  const tokenRef = useRef(0);
  // Every activation restores, including a return to the same model before React rendered.
  const activation = useSyncExternalStore(subscribeModelActivations, modelActivationEpoch);

  useEffect(() => {
    ensureSaveSubscription();
    ensureDxfUnderlaySaveSubscription();
    ensureSheetPersistence();
  }, []);

  useEffect(() => {
    const token = ++tokenRef.current;
    const stillCurrent = () => tokenRef.current === token && useViewerStore.getState().activeModelId === activeModelId
      && useViewerStore.getState().models.get(activeModelId ?? '')?.sourceFile === activeSourceFile;

    if (!activeModelId) {
      resetSaveState();
      return;
    }

    // Bug 2 fix (#4159): clear the flat, federation-wide markup fields to
    // defaults THE MOMENT this model becomes active — before the async hash
    // lookup below, and before any saved entry for it is restored. Without
    // this, whatever the PREVIOUS active model left in these fields stays
    // live (and savable) under the new model's identity until the restore
    // below happens to overwrite it, which it may never do (a brand-new
    // file with nothing saved leaves the stale fields untouched forever).
    //
    // This `setState` is its own atomic patch, separate from
    // `setActiveModel`'s — `modelSlice.ts` already suppressed ITS
    // accompanying clear, but that mark is consumed the instant the save
    // subscription sees it (synchronously, inside `setActiveModel`'s own
    // `set()`, before this scheduled effect even runs). Left unmarked, THIS
    // clear would repeat #4159 Bug 4 on its own: an already-cached model
    // would have its real entry overwritten with empty data by this exact
    // call. Mark it again, immediately before the call that fires it.
    // #4159 review (cross-model sectionConfig contamination): mark this
    // model as "restore in flight" for the SAME reason the clear above is
    // marked via `suppressNextSaveFor` — until `applyHash` runs below,
    // `notifyDrawing2DSectionConfig` cannot tell a legitimate save for THIS
    // model apart from a stray one carrying a config computed for whichever
    // model was active before it. Cleared inside `applyHash`, once this
    // model's restore has actually concluded.
    beginRestore(activeModelId);
    suppressNextSaveFor(activeModelId);
    useViewerStore.setState(defaultMarkupPatch());
    // The cleared fields no longer hold any absorbed embedded markup; the
    // restores below add back what they put on screen.
    forgetAbsorbedEmbeddedMarkup(activeModelId);

    // `drawnMeanwhile` unites a stored list with the live one. The fields were
    // cleared when this model became active, so what the live lists hold at
    // restore time was drawn while the key was resolving (#7035: that can
    // last until the load ends when a legacy entry is being moved). The resolver
    // runs on every activation so late legacy writes are included too.
    // The same union keeps an entry with no markup decision (empty lists, no
    // absorbed set; `drawingMarkupRestorePrecedence.ts`) from erasing what the
    // embedded restore applied on a return with the hash already cached.
    const applyHash = (hash: string | null, skipDxfRestore = false, drawnMeanwhile: UnionById = (stored) => stored, fallback?: PersistedDrawing2DEntry) => {
      if (!stillCurrent()) return;
      endRestore(activeModelId);
      if (!hash) return;

      // dxfUnderlays (issue #4153, reopened) is classified 'preserved' by
      // `drawing2DSlice.markupTransition.ts` — never cleared or replaced on
      // a switch — so its restore is independent of whether THIS model has
      // a saved markup `entry` below, and is additive (see
      // `dxfUnderlaySave.ts`'s `restoreDxfUnderlaysFor`/`mergeDxfUnderlays`)
      // rather than a replace. Not awaited: it guards its own staleness via
      // `stillCurrent`, the same closure every other async step here uses.
      // The legacy-key move (#7035) starts only once that restore is done: it
      // adds to the live list, and the save that follows would replace the
      // identity key's own underlays if they were not in the list yet.
      const moveLegacy = () => {
        if (!activeSourceFile) return;
        drawingKey().then((key) => key.migrateLegacyDxfUnderlays(hash, activeModelId, activeSourceFile, stillCurrent, keyHost))
          .catch((err) => console.warn('[drawing2D] legacy DXF underlays not moved', err));
      };
      if (skipDxfRestore) moveLegacy();
      else void restoreDxfUnderlaysFor(hash, stillCurrent).then(moveLegacy, moveLegacy);

      const defaults = getDefaultDrawing2DState().drawing2DDisplayOptions;
      const entry = fallback ?? loadDrawing2DEntry(hash, defaults);
      if (!entry) {
        // Nothing stored to merge into: markup drawn while the restore held
        // saves off is still unsaved. A new list reference makes the save
        // subscription store the whole live markup now (#10076 review).
        const live = useViewerStore.getState();
        const drawn = [live.measure2DResults, live.polygonArea2DResults, live.textAnnotations2D,
          live.tagAnnotations2D, live.cloudAnnotations2D, live.dimensions2D].some((list) => list.length > 0);
        if (drawn) useViewerStore.setState({ measure2DResults: [...live.measure2DResults] });
        return;
      }

      setRestoredSectionConfig(activeModelId, entry.sectionConfig);
      // Before the write below, which the save subscription persists: this
      // entry's markup includes (or deliberately dropped) these embedded
      // annotations, so a save to the model may replace them. An entry written
      // before it recorded them absorbs what its embedded-origin items name.
      if (entry.absorbedEmbeddedMarkup) absorbEmbeddedMarkup(activeModelId, entry.absorbedEmbeddedMarkup);
      else absorbEmbeddedMarkupOnceReadable(activeModelId, () => legacyEntryEmbeddedMarkupIdentities(activeModelId, [
        entry.measure2DResults, entry.polygonArea2DResults, entry.textAnnotations2D, entry.cloudAnnotations2D, entry.dimensions2D,
      ]));
      const live = useViewerStore.getState();
      useViewerStore.setState({
        measure2DResults: drawnMeanwhile(entry.measure2DResults, live.measure2DResults),
        polygonArea2DResults: drawnMeanwhile(entry.polygonArea2DResults, live.polygonArea2DResults),
        textAnnotations2D: drawnMeanwhile(entry.textAnnotations2D, live.textAnnotations2D),
        tagAnnotations2D: drawnMeanwhile(restoreElementTags(entry.tagAnnotations2D, entry.ownerModelId, activeModelId), live.tagAnnotations2D),
        cloudAnnotations2D: drawnMeanwhile(entry.cloudAnnotations2D, live.cloudAnnotations2D),
        dimensions2D: drawnMeanwhile(entry.dimensions2D ?? [], live.dimensions2D),
        // History of what was drawn meanwhile now sits on top of the restored entries.
        dimension2DUndo: rebaseDimensionHistory(live.dimension2DUndo, (s) => drawnMeanwhile(entry.dimensions2D ?? [], s)),
        dimension2DRedo: rebaseDimensionHistory(live.dimension2DRedo, (s) => drawnMeanwhile(entry.dimensions2D ?? [], s)),
        drawing2DDisplayOptions: entry.drawing2DDisplayOptions,
      });
    };

    const sourceFile = activeSourceFile;
    const settleHash = (hash: string | null, fallback?: DrawingSheet) => {
      settleSheetHash(activeModelId, hash, sourceFile, fallback);
      return settleDxfUnderlayHash(activeModelId, hash);
    };
    const cacheHash = (hash: string | null, legacyMarkupKey?: string) => {
      if (useViewerStore.getState().models.get(activeModelId)?.sourceFile !== sourceFile) return false;
      setCachedHash(activeModelId, hash, legacyMarkupKey);
      return true;
    };
    // #7035: recheck legacy entries on every activation, including the same
    // File. The loaded identity and successful legacy digest already cache
    // their byte reads; another tab may have saved new legacy entries meanwhile.

    if (!sourceFile) {
      cacheHash(null);
      applyHash(null, settleHash(null));
      notifyDecided(activeModelId);
      return;
    }

    drawingKey()
      .then(async (key) => {
        const { key: hash, local } = await key.resolveDrawingPersistenceKey(activeModelId, sourceFile, keyHost);
        if (!cacheHash(hash, local?.legacyMarkupKey)) { settleSheetHash(activeModelId, hash, sourceFile, local?.sheet); return; }
        applyHash(hash, settleHash(hash, local?.sheet), key.unionById, local?.markup);
        notifyDecided(activeModelId);
      })
      .catch((err) => {
        console.warn('[drawing2D] failed to hash model for markup restore', err);
        if (!cacheHash(null)) {
          // The model may have closed while its File read was pending. Settle
          // that detached session as well so the persistence bridge can drop
          // its last strong references to the File and any embedded logos.
          settleSheetHash(activeModelId, null, sourceFile);
          return;
        }
        applyHash(null, settleHash(null));
        notifyDecided(activeModelId);
      });
  }, [activeModelId, activeSourceFile, activation]);
}

const AXIS_MAP_REVERSE: Record<'x' | 'y' | 'z', 'down' | 'front' | 'side'> = { y: 'down', z: 'front', x: 'side' };

/**
 * Consume the one-shot restored `SectionConfig` from persistence and write the
 * store `sectionPlane` (#4153 / #5893) so saved cuts restore on reload even
 * while `DrawingGenerationActive` stays dormant.
 */
export function useRestoredSectionPlane(
  geometryResult: GeometryResult | null | undefined,
  displayOptionsOverride?: unknown,
): void {
  const storeDisplayOptions = useViewerStore((s) => s.drawing2DDisplayOptions);
  const activeModelId = useViewerStore((s) => s.activeModelId);
  const displayOptions = displayOptionsOverride ?? storeDisplayOptions;
  useEffect(() => {
    const bounds = geometryResult?.coordinateInfo?.shiftedBounds;
    if (!bounds || !activeModelId) return;
    const restored = consumeRestoredSectionConfig(activeModelId);
    if (!restored) return;
    const { axis, position: worldPos, flipped, customPlane } = restored.plane;
    const position = restoredCutPosition(worldPos, bounds.min[axis], bounds.max[axis]);
    useViewerStore.setState((state) => ({
      sectionPlane: {
        ...state.sectionPlane,
        name: state.sectionPlane.name || FIRST_SECTION_PLANE_NAME,
        axis: AXIS_MAP_REVERSE[axis],
        position,
        flipped,
        enabled: true,
        custom: customPlane ? {
          normal: [customPlane.normal.x, customPlane.normal.y, customPlane.normal.z],
          distance: customPlane.distance,
          pickedAt: [customPlane.origin.x, customPlane.origin.y, customPlane.origin.z],
          tangent: [customPlane.tangent.x, customPlane.tangent.y, customPlane.tangent.z],
          bitangent: [customPlane.bitangent.x, customPlane.bitangent.y, customPlane.bitangent.z],
        } : undefined,
      },
    }));
  }, [geometryResult, displayOptions, activeModelId]);
}
