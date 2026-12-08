/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Lazy source-cached IFC annotation/grid extraction. Workspace placement is
 * composed for 3D overlays and 2D drawings without changing parsed source data. */

import { placedSymbols } from '@/lib/model-placement/placed-symbols';
import { useEffect, useMemo, useState } from 'react';
import { meshedFillItems } from './symbolic-meshed-fills.js';
import type { DrawingLine2D } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { useShallow } from 'zustand/react/shallow';
import {
  useSymbolicActiveStores,
  type SymbolicActiveStore,
} from './useSymbolicActiveStores.js';
import {
  debugEnabled,
  type AnnotationFill2D,
  type AnnotationText2D,
  type AnnotationsForStorey,
} from '../lib/overlay-parse/symbolic-parse.js';
import { ensureParseFor, getDisplayParseFor, storeHasParse, subscribeToParseCache } from './symbolic-parse-cache.js';
import { modelLoadSettled, runAfterModelSettled } from '../lib/perf/afterLoad.js';
import { useOverlayChannelGate } from './useOverlayChannelGate.js';
import {
  buildSymbolicLineChannels,
  type SymbolicLineChannels,
  type SymbolicLineChannelsEntry,
} from './symbolic-line-channels.js';
import {
  buildSymbolicRichChannels,
  EMPTY_RICH_CHANNELS,
  type AnnotationFill3D,
  type AnnotationText3D,
  type SymbolicRichChannels,
  type SymbolicRichChannelsEntry,
} from './symbolic-rich-channels.js';

export type { AnnotationsForStorey, AnnotationText2D, AnnotationFill2D };
export { polylineToSegments, circleToSegments } from '../lib/overlay-parse/symbolic-parse.js';

/**
 * Lift 2D annotation lines (renderer XZ space) to a flat Float32Array of
 * 3D line-list vertices `[x1, y, z1, x2, y, z2, …]`. The Y coordinate is
 * the annotation's storey elevation in world space, so the resulting
 * lines render at the right floor when drawn through the renderer's
 * world-space line pipeline.
 *
 * Exported for unit testing.
 */
export function liftTo3DLineList(
  lines: DrawingLine2D[],
  y: number,
  out: number[],
  isHidden?: (ownerId: number) => boolean,
  owners?: number[],
  toGlobalId?: (ownerId: number) => number,
): void {
  for (const line of lines) {
    if (isHidden && line.ownerId !== undefined && isHidden(line.ownerId)) continue;
    owners?.push(line.ownerId === undefined ? 0 : (toGlobalId?.(line.ownerId) ?? line.ownerId));
    out.push(line.line.start.x, y, line.line.start.y);
    out.push(line.line.end.x,   y, line.line.end.y);
  }
}

/** Source-cached annotation lines, lifted into the renderer’s anchored frame. */
const EMPTY_F32 = new Float32Array(0);

/** One active model's data store plus the identity needed to map a parsed
 *  primitive's LOCAL express id to the federated global id the visibility
 *  sets are keyed by. `idOffset` is 0 for the legacy single-model path. */
/** Trigger parse for the active stores when `enabled`, tick on completion. */
function useAnnotationParseTrigger(enabled: boolean, stores: SymbolicActiveStore[]): number {
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    // A store's FIRST parse is its model's 'overlay-parse' after-load job (idle, after its own load
    // settled), also when first seen after the settle (a cache hit publishes and settles in one commit).
    // A parsed store (an edit or re-key) re-parses at once; the render keeps its last parse meanwhile.
    const state = useViewerStore.getState();
    const now: Array<Pick<SymbolicActiveStore, 'store' | 'mutationView'>> = [];
    const cancels: Array<() => void> = [];
    for (const { store, mutationView, modelId: id } of stores) {
      const modelId = id === 'legacy' ? null : id;
      if (storeHasParse(store) && modelLoadSettled(state, modelId)) now.push({ store, mutationView });
      else cancels.push(runAfterModelSettled({ job: 'overlay-parse', modelId, store }, () => Promise.allSettled(ensureParseFor([{ store, mutationView }]))));
    }
    if (now.length > 0) ensureParseFor(now);
    const unsubscribe = subscribeToParseCache(() => setVersion((v) => v + 1));
    return () => { for (const cancel of cancels) cancel(); unsubscribe(); };
  }, [enabled, stores]);

  return version;
}

/** Visibility follows meshes, including isolation (#8767). The old #1480
 * exception assumed annotations were absent from the spatial hierarchy.
 * The parser includes every contained element in byStorey, so storey solo
 * keeps its annotations; uncontained annotations drop just like meshes.
 * Grid references honour hides and lenses, but bypass isolation. */
type SymbolicVisibility = { hidden?: ReadonlySet<number> | null; isolated?: ReadonlySet<number> | null };
const EMPTY_OWNER_IDS: ReadonlySet<number> = new Set();
const NO_HIDES = { global: EMPTY_OWNER_IDS, lens: EMPTY_OWNER_IDS };

interface HiddenOwnerSets {
  global: ReadonlySet<number>;
  lens: ReadonlySet<number>;
}

function useHiddenOwnerSets(visibility?: SymbolicVisibility): HiddenOwnerSets {
  return useViewerStore(
    useShallow((s) => ({
      global: visibility?.hidden === undefined ? s.hiddenEntities : visibility.hidden ?? EMPTY_OWNER_IDS,
      lens: s.lensHiddenIds,
    })),
  );
}

/** Build a per-store predicate: is this annotation owner (LOCAL express id)
 *  currently hidden or outside isolation? Undefined when neither applies. */
function makeHiddenOwnerPredicate(
  entry: SymbolicActiveStore,
  sets: HiddenOwnerSets,
  isolated?: ReadonlySet<number> | null,
): ((ownerId: number) => boolean) | undefined {
  if (sets.global.size === 0 && sets.lens.size === 0 && isolated == null) return undefined;
  const offset = entry.idOffset;
  return (ownerId: number): boolean => {
    const globalId = ownerId + offset;
    return sets.global.has(globalId) || sets.lens.has(globalId) || (isolated != null && !isolated.has(globalId));
  };
}

/** Resolve the world-space Y for a storey bucket.
 *
 * `null` elevation means the storey carried no value in the parsed metadata
 * (rare but happens in older authoring tools that leave
 * `IfcBuildingStorey.Elevation` blank and bake the Z into the placements);
 * fall back to the caller's `fallbackY` (typically the model's mid-Y). A
 * real ground floor at 0.0 keeps its authored 0 instead of being remapped.
 */
export function resolveBucketY(elevation: number | null, fallbackY: number): number {
  return elevation === null ? fallbackY : elevation;
}

/** CPU elevation band for grid lines/bubbles (#862). Annotation clipping
 *  is handled by the renderer's section planes, not this grid-only band.
 *  When disabled, grid buckets lift at every storey elevation. */
export interface SectionClipForGrid {
  enabled: boolean;
  /** World coord on the cut axis (e.g. world-Y for axis='down'). */
  posWorld: number;
  /** Half-thickness of the visible band around the cut, world units. */
  viewDepth: number;
  /** Cut axis. Only `'down'` performs vertical clipping; other axes pass through unfiltered (grid lines are vertical and don't project meaningfully onto elevation cuts). */
  axis: 'down' | 'front' | 'side';
}

// `buildSymbolicRichChannels` (the pure text/fill merge) and the
// `AnnotationText3D` / `AnnotationFill3D` shapes it produces live in
// `symbolic-rich-channels.ts` — split out for the same two reasons as the line
// channels above, and so the grid section-clip band it applies has a seam a
// test can reach with no worker, no parse cache and no React (issue #3393).
// Re-exported narrowly: `SymbolicRichChannels` names the return type of the
// hook below, and `AnnotationText3D` / `AnnotationFill3D` keep this import
// path working for the callers that already used it (today only
// `useSymbolicAnnotations.gridBubbleExtent.test.tsx`; `Viewport.tsx` consumes
// the shapes structurally without naming them). The builder and its entry type
// have no consumer here and are imported from their own module instead.
export { type AnnotationFill3D, type AnnotationText3D, type SymbolicRichChannels };

export function useSymbolicAnnotations(params: {
  /** Enable IfcAnnotation lift (the existing default behaviour). */
  enabled: boolean;
  visibility?: SymbolicVisibility;
  /**
   * Enable IfcGrid lift. Independent of `enabled` so a user can hide
   * annotations while keeping grids, or vice versa (issue #862).
   * Defaults to `enabled` so existing call sites that don't set it
   * keep the legacy combined behaviour.
   */
  gridEnabled?: boolean;
  /** Section clipping for grids only — see [`SectionClipForGrid`]. */
  gridSectionClip?: SectionClipForGrid;
  /** World Y to use for annotations with no resolvable storey. Defaults to 0. */
  fallbackY?: number;
}): SymbolicLineChannels {
  const { gridSectionClip, fallbackY = 0, visibility } = params;
  const { annotation: enabled, grid: effectiveGridEnabled } =
    useOverlayChannelGate(params.enabled, params.gridEnabled ?? params.enabled);
  const stores = useSymbolicActiveStores();
  const hiddenSets = useHiddenOwnerSets(visibility);
  // Trigger parse if EITHER subset is enabled — the parse pass is shared.
  const version = useAnnotationParseTrigger(enabled || effectiveGridEnabled, stores);
  const clipEnabled = !!gridSectionClip && gridSectionClip.enabled && gridSectionClip.axis === 'down';
  const clipPos = clipEnabled ? gridSectionClip!.posWorld : 0;
  const clipDepth = clipEnabled ? gridSectionClip!.viewDepth : 0;

  return useMemo(() => {
    if (!enabled && !effectiveGridEnabled) return { annotation: EMPTY_F32, grid: EMPTY_F32 };
    void version; // depend on parse-completion ticks

    // Per-entity hide: an annotation/grid owner hidden via the hierarchy, a
    // lens, or a federated per-model hide drops its overlay primitives.
    // Stores whose parse isn't cached yet drop out (logged below).
    const entries: SymbolicLineChannelsEntry[] = [];
    for (const entry of stores) {
      const cached = placedSymbols(getDisplayParseFor({ store: entry.store, mutationView: entry.mutationView }), entry.translation, fallbackY);
      if (cached) entries.push({ cached, toGlobalId: id => entry.idOffset === 0 ? id : useViewerStore.getState().toGlobalId(entry.modelId, id), isHidden: makeHiddenOwnerPredicate(entry, hiddenSets), isIsolatedOut: makeHiddenOwnerPredicate(entry, NO_HIDES, visibility?.isolated) });
      else if (debugEnabled()) console.log(`[annotations] store not yet ready: ${entry.modelId}`);
    }

    return buildSymbolicLineChannels(entries, {
      enabled,
      effectiveGridEnabled,
      clipEnabled,
      clipPos,
      clipDepth,
      fallbackY,
    });
  }, [enabled, effectiveGridEnabled, clipEnabled, clipPos, clipDepth, stores, hiddenSets, visibility, version, fallbackY]);
}

/**
 * Hook for the 2D Section panel: filters the shared parse cache to
 * annotations whose world position falls inside the section's view-range
 * on the cut axis, returning data in the Drawing2D coordinate frame.
 *
 * For `axis='down'` (floor plan), the parser's 2D coords already match
 * the drawing-2d coord frame directly (x = world x, y = world z, with
 * worldY = the cut axis). For elevation views (`axis='front'`,
 * `axis='side'`), this hook returns empty: most authored IFC annotations
 * are floor-plan symbols (dimensions, leaders, room labels) and don't
 * project meaningfully onto a vertical drawing without a separate
 * reorientation pass. Wiring those up cleanly is a follow-up.
 *
 * The section position is in world units (already converted from the
 * percentage `position` via `axisMin + (position / 100) * (axisMax - axisMin)`
 * by the caller — the Drawing panel's `useDrawingLayers` computes the same value to feed the
 * drawing generator).
 */
export interface DrawingAnnotationData {
  lines: DrawingLine2D[];
  texts: AnnotationText2D[];
  fills: AnnotationFill2D[];
}

const EMPTY_DRAWING_ANNOTATIONS: DrawingAnnotationData = {
  lines: [],
  texts: [],
  fills: [],
};

/**
 * Whether the Drawing panel should ask this hook for data at all.
 *
 * Pulled out of the call site as its own predicate (rather than an inline
 * `&&` chain) so the gate is unit-testable independent of the Drawing panel,
 * which imports `useIfc` → `ifcConfig.ts` → `import.meta.env` and is
 * consequently unrenderable under this repo's `tsx --test` runner
 * (`import.meta.env` is `undefined` outside a Vite build).
 *
 * The section's own class-level Visibility toggles gate every other route
 * into the drawing — the cut mesh filter and the construction-projection
 * profile filter both read `typeVisibility` via `isTypeVisible` (#2060). The
 * symbolic annotation overlay used to be the one exception: it read only
 * `showIfcAnnotations` (the per-drawing "show this overlay" toggle) and
 * `status`, so turning the class-level IfcAnnotation toggle off in the 3D
 * viewport — which hides IfcAnnotation there via `typeVisibilityFilter.ts`
 * — left the symbolic overlay drawing anyway (issue #2121).
 */
export function symbolicAnnotationsOverlayEnabled(
  showIfcAnnotations: boolean,
  drawingStatus: string,
  ifcAnnotationsClassVisible: boolean,
): boolean {
  return showIfcAnnotations && drawingStatus === 'ready' && ifcAnnotationsClassVisible;
}

export function useSymbolicAnnotationsForDrawing(params: {
  enabled: boolean;
  axis: 'down' | 'front' | 'side';
  /** Section plane world-coord position along the cut axis. */
  sectionPosWorld: number;
  /** View depth in world units (typically half the model extent on the cut axis). */
  viewDepth: number;
  flipped: boolean;
  /** Fallback world Y for annotations with no resolvable storey. */
  fallbackY?: number;
  /** The store whose grid the drawing draws itself (`Drawing2D.gridSymbols`, #12776). */ gridDrawnFor?: object | null;
}): DrawingAnnotationData {
  const { enabled, axis, sectionPosWorld, viewDepth, flipped, fallbackY = 0, gridDrawnFor = null } = params;
  const stores = useSymbolicActiveStores();
  const version = useAnnotationParseTrigger(enabled, stores);

  return useMemo(() => {
    if (!enabled) return EMPTY_DRAWING_ANNOTATIONS;
    // Only floor plans (axis='down') are supported on this pass. Annotations
    // for elevations/sections need a coord-reorientation pass that is not
    // worth building until there's a real authored elevation symbol to test
    // against. Returning empty quietly keeps the toggle a no-op there.
    if (axis !== 'down') return EMPTY_DRAWING_ANNOTATIONS;
    void version;

    // Section view range in world Y.
    //
    // For a floor-plan cut at axis='down' the camera looks DOWN through the
    // cut. "In front of the camera" is therefore the side BELOW the cut —
    // where the floor and authored dimensions sit (IFC convention places
    // dimension annotations at the storey's floor elevation, not at the
    // cut height). The user's complaint: with the slab on the +normal
    // side, you had to scrub the section DOWN into the floor before
    // anything showed, and then the dimensions appeared one storey BELOW
    // the cut. Mirror that — keep the slab on the −normal side for the
    // unflipped down section, and flip it for the reflected-ceiling case.
    //
    // Note this DIVERGES from `profile-projector.isInProjectionRange`,
    // which projects above the cut by default. Annotations live with the
    // storey floor, the projection lives with the upper-storey volume —
    // they're naturally on opposite sides of the cut plane.
    //
    // Tolerance lets annotations authored exactly on the cut plane (e.g.
    // a storey at Z=0 with a section right at the storey datum) survive.
    const TOL = 1e-3;
    const rangeMin = (flipped ? sectionPosWorld : sectionPosWorld - viewDepth) - TOL;
    const rangeMax = (flipped ? sectionPosWorld + viewDepth : sectionPosWorld) + TOL;

    const lines: DrawingLine2D[] = [];
    const texts: AnnotationText2D[] = [];
    const fills: AnnotationFill2D[] = [];

    // The drawing-2d cutter negates the 2D U axis on flipped cardinal cuts
    // (see `projectTo2D` in @ifc-lite/drawing-2d/math.ts and `flipU` in the
    // GPU cutter). Annotation primitives come out of WASM in the cutter's
    // UNFLIPPED basis, so on a flipped section they'd sit beside the model
    // (mirrored across X=0) instead of on top of it — exactly the
    // "dimensions floating to the right of the floor plan" symptom. Mirror
    // X for lines/texts/fills here so they line up with the section cut
    // output drawn underneath. Y stays put (the cutter only flips U).
    const pushLine = flipped
      ? (ln: DrawingLine2D) => lines.push({
          line: {
            start: { x: -ln.line.start.x, y: ln.line.start.y },
            end:   { x: -ln.line.end.x,   y: ln.line.end.y   },
          },
          category: ln.category,
        })
      : (ln: DrawingLine2D) => lines.push(ln);
    const pushText = flipped
      ? (t: AnnotationText2D) => texts.push({ ...t, x: -t.x, dirX: -t.dirX })
      : (t: AnnotationText2D) => texts.push(t);
    const pushFill = flipped
      ? (f: AnnotationFill2D) => {
          const src = f.points;
          const dst = new Float32Array(src.length);
          for (let i = 0; i < src.length; i += 2) {
            dst[i]     = -src[i];
            dst[i + 1] =  src[i + 1];
          }
          fills.push({ ...f, points: dst });
        }
      : (f: AnnotationFill2D) => fills.push(f);

    for (const entry of stores) {
      const cached = placedSymbols(getDisplayParseFor({ store: entry.store, mutationView: entry.mutationView }), entry.translation, fallbackY);
      if (!cached) continue;

      // Drawing-2D pulls BOTH annotation and grid buckets (issue #862 split them at parse
      // time so the 3D viewport can clip them separately), the grid only while the
      // drawing does not draw it itself (#12776).
      const collectBucket = (bucket: AnnotationsForStorey) => {
        const bucketY = resolveBucketY(bucket.storeyElevation, fallbackY);
        if (bucketY < rangeMin || bucketY > rangeMax) return;
        for (const ln of bucket.lines) pushLine(ln);
        for (const t of bucket.texts) pushText(t);
        for (const f of bucket.fills) pushFill(f);
      };
      for (const bucket of cached.byStorey.values()) collectBucket(bucket);
      for (const bucket of entry.store !== gridDrawnFor ? cached.gridByStorey.values() : []) collectBucket(bucket);

      // Loose annotations have no resolvable storey — include them if the
      // fallback Y lands in the view range. That keeps malformed exports
      // (e.g. 3DEXPERIENCE files with orphaned storeys) usable when the
      // user is looking at the storey the fallback resolves to.
      if (fallbackY >= rangeMin && fallbackY <= rangeMax) {
        for (const ln of cached.loose) pushLine(ln);
        for (const t of cached.looseTexts) pushText(t);
        for (const f of cached.looseFills) pushFill(f);
        if (entry.store !== gridDrawnFor) for (const ln of cached.gridLoose) pushLine(ln);
        if (entry.store !== gridDrawnFor) for (const t of cached.gridLooseTexts) pushText(t);
        if (entry.store !== gridDrawnFor) for (const f of cached.gridLooseFills) pushFill(f);
      }
    }

    if (lines.length === 0 && texts.length === 0 && fills.length === 0) {
      return EMPTY_DRAWING_ANNOTATIONS;
    }
    return { lines, texts, fills };
  }, [enabled, axis, sectionPosWorld, viewDepth, flipped, fallbackY, gridDrawnFor, stores, version]);
}

/**
 * Hook for the WebGPU text + fill pipelines. Returns 3D-lifted texts and
 * fills for every active model. Shares the parse cache with
 * `useSymbolicAnnotations` so toggling on text+fill rendering after the
 * line overlay is already up costs no extra parse work.
 */
export function useSymbolicAnnotationsRichData(params: {
  enabled: boolean;
  visibility?: SymbolicVisibility;
  /** Lift grid-bubble texts + fills. Independent of `enabled` (issue #862).
   *  Defaults to `enabled` for legacy callers. */
  gridEnabled?: boolean;
  /** Section clipping for grid texts/fills only — same semantics as
   *  [`useSymbolicAnnotations`]. */
  gridSectionClip?: SectionClipForGrid;
  fallbackY?: number;
}): SymbolicRichChannels {
  const { gridSectionClip, fallbackY = 0, visibility } = params;
  const { annotation: enabled, grid: effectiveGridEnabled } =
    useOverlayChannelGate(params.enabled, params.gridEnabled ?? params.enabled);
  const stores = useSymbolicActiveStores();
  const hiddenSets = useHiddenOwnerSets(visibility);
  const theme = useViewerStore((s) => s.theme); // label ink (#5388)
  const version = useAnnotationParseTrigger(enabled || effectiveGridEnabled, stores);
  const clipEnabled = !!gridSectionClip && gridSectionClip.enabled && gridSectionClip.axis === 'down';
  const clipPos = clipEnabled ? gridSectionClip!.posWorld : 0;
  const clipDepth = clipEnabled ? gridSectionClip!.viewDepth : 0;

  return useMemo(() => {
    if (!enabled && !effectiveGridEnabled) return EMPTY_RICH_CHANNELS;
    void version; // depend on parse-completion ticks

    // Per-entity hide: drop text/fills whose owning annotation is hidden.
    // Stores whose parse isn't cached yet drop out.
    const entries: SymbolicRichChannelsEntry[] = [];
    for (const entry of stores) {
      const cached = placedSymbols(getDisplayParseFor({ store: entry.store, mutationView: entry.mutationView }), entry.translation, fallbackY);
      if (cached) entries.push({ cached, toGlobalId: id => entry.idOffset === 0 ? id : useViewerStore.getState().toGlobalId(entry.modelId, id), isHidden: makeHiddenOwnerPredicate(entry, hiddenSets), isIsolatedOut: makeHiddenOwnerPredicate(entry, NO_HIDES, visibility?.isolated), isMeshedFill: meshedFillItems(entry.meshes, id => entry.idOffset === 0 ? id : useViewerStore.getState().toGlobalId(entry.modelId, id)) });
    }

    return buildSymbolicRichChannels(entries, {
      enabled,
      effectiveGridEnabled,
      clipEnabled,
      clipPos,
      clipDepth,
      fallbackY,
      theme,
    });
  }, [enabled, effectiveGridEnabled, clipEnabled, clipPos, clipDepth, stores, hiddenSets, visibility, version, fallbackY, theme]);
}
