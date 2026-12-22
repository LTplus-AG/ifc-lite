/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer, RenderOptions } from '@ifc-lite/renderer';
import type { UseAnimationLoopParams } from './useAnimationLoop';
import { useViewerStore } from '@/store';
import { chartAwareRendererSelectionFromStore } from '@/lib/charts/renderer-selection';
import { preserveClashPaintInSelection } from '@/lib/clash/renderer-selection';
import { sectionRenderClip } from '@/lib/section/section-render-clip';
import { sectionCapHighlight } from '@/lib/section/cap-highlight';
import { hoverOutlineTarget } from './useHoverOutline';
import { isGeometryHeld } from '@/lib/pick-gating';
import { isSceneSettled } from '@/lib/scene-settled';
import { viewportSelection } from './heldSelection.js';

let solidClash: { opacity: Map<number, number>; clash: ReadonlyMap<number, unknown>; kept: Map<number, number> | null } | null = null;
let cachedClashSel: {
  selectedId: number | null;
  selectedIds: Set<number>;
  clash: ReadonlyMap<number, readonly number[]> | null | undefined;
  applied: ReadonlyMap<number, readonly number[]> | null;
  result: { selectedId: number | null; selectedIds: Set<number> };
} | null = null;

/**
 * Apply clash paint stripping against either unflushed `pendingColorUpdates`
 * (closing the 1-frame pre-effect hydration window after `highlightAll`) or
 * the scene's applied color overrides, memoized in O(1) across orbit frames.
 */
export function resolveClashSelectionForFrame(
  base: { selectedId: number | null; selectedIds: Set<number> },
  clash: ReadonlyMap<number, readonly number[]> | null | undefined,
  sceneColors: ReadonlyMap<number, readonly number[]> | null,
  pendingColors: ReadonlyMap<number, readonly number[]> | null | undefined,
): { selectedId: number | null; selectedIds: Set<number> } {
  const applied = pendingColors != null ? pendingColors : sceneColors;
  if (!clash?.size || !applied?.size) {
    cachedClashSel = null;
    return base;
  }
  if (
    cachedClashSel
    && cachedClashSel.selectedId === base.selectedId
    && cachedClashSel.selectedIds === base.selectedIds
    && cachedClashSel.clash === clash
    && cachedClashSel.applied === applied
  ) {
    return cachedClashSel.result;
  }
  const result = preserveClashPaintInSelection(base, clash, applied);
  cachedClashSel = { selectedId: base.selectedId, selectedIds: base.selectedIds, clash, applied, result };
  return result;
}

/**
 * The user's per-element opacity for this frame (#13179). X-Ray owns
 * transparency while on (its focus stays solid, its context ghosts), and a
 * clash highlight keeps its own pair solid. Memoized on the input maps.
 */
function userTransparency(
  opacity: Map<number, number>, ghostExcept: ReadonlySet<number> | null | undefined, clash: ReadonlyMap<number, unknown> | null | undefined,
): Map<number, number> | null {
  if (opacity.size === 0 || ghostExcept != null || !clash?.size) {
    solidClash = null;
    return opacity.size === 0 || ghostExcept != null ? null : opacity;
  }
  if (solidClash?.opacity !== opacity || solidClash.clash !== clash) {
    const kept = new Map(opacity);
    for (const id of clash.keys()) kept.delete(id);
    solidClash = { opacity, clash, kept: kept.size > 0 ? kept : null };
  }
  return solidClash.kept;
}

/**
 * How see-through the clashing pair is drawn, in its two clash colours, while
 * its overlap solid shows. Picked by eye on beam × beam and wall × proxy
 * clashes: lower washes the two colours out, higher dims the solid behind a face.
 */
export const CLASH_SOLID_PAIR_ALPHA = 0.35;
let solidPair: {
  base: Map<number, number> | null; ids: ReadonlySet<number>; user: ReadonlyMap<number, number>; result: Map<number, number>;
} | null = null;

/**
 * Fade the clashing pair, and only the pair, so the overlap solid inside them
 * reads in every focus mode (#13864). A user's own lower opacity on a pair
 * member wins: it is read from `user` (the raw `elementOpacity`), because
 * `base` has already dropped clash-coloured ids and is null under X-Ray.
 * Memoized by reference so orbit frames allocate nothing.
 */
export function withClashSolidSeeThrough(
  base: Map<number, number> | null, ids: ReadonlySet<number> | null | undefined,
  user: ReadonlyMap<number, number>,
): Map<number, number> | null {
  if (!ids?.size) {
    solidPair = null;
    return base;
  }
  if (solidPair?.base === base && solidPair.ids === ids && solidPair.user === user) return solidPair.result;
  const result = new Map(base ?? []);
  for (const id of ids) result.set(id, Math.min(user.get(id) ?? 1, CLASH_SOLID_PAIR_ALPHA));
  solidPair = { base, ids, user, result };
  return result;
}

type FrameSelection = { selectedId: number | null; selectedIds: Set<number> };
let solidPairSelection: { selectedId: number | null; selectedIds: Set<number>; ids: ReadonlySet<number>; result: FrameSelection } | null = null;

/**
 * Take the clashing pair out of the FRAME's selection while its overlap solid
 * shows (#13864). The renderer draws selected elements opaque and last, exempt
 * from every fade, so a selected pair would cover the solid. The clash paint
 * usually does this already (`preserveClashPaintInSelection`), but only while
 * the applied colours match, which another painter (compare, SDK) breaks. The
 * store's selection, and with it the Inspector, is left alone. Memoized on the
 * two selection fields, because `base` itself is a new object every frame.
 */
export function withoutClashSolidPair(base: FrameSelection, ids: ReadonlySet<number> | null | undefined): FrameSelection {
  if (!ids?.size) {
    solidPairSelection = null;
    return base;
  }
  const { selectedId, selectedIds } = base;
  if (solidPairSelection?.selectedId === selectedId && solidPairSelection.selectedIds === selectedIds && solidPairSelection.ids === ids) {
    return solidPairSelection.result;
  }
  const result = {
    selectedId: selectedId != null && ids.has(selectedId) ? null : selectedId,
    selectedIds: new Set([...selectedIds].filter((id) => !ids.has(id))),
  };
  solidPairSelection = { selectedId, selectedIds, ids, result };
  return result;
}

/** One option builder for ordinary frames and owned captures (#6709). */
export function viewportRenderOptions(
  renderer: Renderer, p: UseAnimationLoopParams, continuous: boolean,
  throttleMs = 0, contributionCull?: RenderOptions['contributionCull'], lod?: RenderOptions['lod'],
): RenderOptions {
  const state = useViewerStore.getState();
  const colors = renderer.getScene().getColorOverrides();
  const selection = resolveClashSelectionForFrame(
    chartAwareRendererSelectionFromStore(p.selectedEntityIdRef.current, p.selectedEntityIdsRef.current, colors),
    p.clashHighlightColorsRef.current, colors, state.pendingColorUpdates,
  );
  const held = isGeometryHeld(state);
  const solidPairIds = state.clashSolidStatus === 'solid' ? state.clashSolidSeeThrough : null;
  const visibleSelection = withoutClashSolidPair(viewportSelection(state, selection.selectedId, selection.selectedIds), solidPairIds);
  const clash = p.clashHighlightColorsRef.current;
  return {
    hiddenIds: p.hiddenEntitiesRef.current,
    isolatedIds: p.isolatedEntitiesRef.current,
    ghostExceptIds: p.ghostExceptEntitiesRef.current,
    transparencyOverrides: withClashSolidSeeThrough(
      userTransparency(state.elementOpacity, p.ghostExceptEntitiesRef.current, clash),
      // In every mode: under Ghost the pair keeps its clash tint, which a ghost
      // alone would draw opaque, so it needs the alpha too.
      solidPairIds,
      state.elementOpacity,
    ),
    selectedId: visibleSelection.selectedId, selectedIds: visibleSelection.selectedIds,
    // Emphasis draws EVERY override unlit and opaque, so only while the clash
    // colours are the whole table: a lens under them must keep its own look (#13864).
    emphasizeOverrides: !!clash?.size && (colors?.size ?? 0) <= clash.size,
    selectedModelIndex: p.selectedModelIndexRef.current,
    clearColor: p.clearColorRef.current,
    visualEnhancement: p.visualEnhancementRef.current,
    environment: p.environmentRef.current,
    sunShadows: p.sunShadowsRef.current ?? undefined,
    isInteracting: continuous, maxPixelRatio: continuous ? 1 : undefined,
    deferPostPasses: !isSceneSettled(state),
    interactionFrameIntervalMs: throttleMs || undefined, contributionCull, lod,
    buildingRotation: p.coordinateInfoRef.current?.buildingRotation,
    ...sectionRenderClip(state.sceneState.section.visible, p.sectionPlaneRef.current, p.sectionRangeRef.current, state.activeTool, state.inactiveSectionPlanes, p.sectionBoundsRef?.current),
    ...hoverOutlineTarget(),
    capHighlight: held ? null : sectionCapHighlight(state, selection.selectedId, selection.selectedIds, p.selectedModelIndexRef.current),
    terrainClipY: p.terrainClipYRef.current ?? undefined,
  };
}
