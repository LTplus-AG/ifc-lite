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

/**
 * The user's per-element opacity for this frame (#13179). X-Ray owns
 * transparency while on (its focus stays solid, its context ghosts), and a
 * clash highlight keeps its own pair solid. Memoized so a frame allocates nothing.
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

/** One option builder for ordinary frames and owned captures (#6709). */
export function viewportRenderOptions(
  renderer: Renderer, p: UseAnimationLoopParams, continuous: boolean,
  throttleMs = 0, contributionCull?: RenderOptions['contributionCull'], lod?: RenderOptions['lod'],
): RenderOptions {
  const colors = renderer.getScene().getColorOverrides();
  const selection = preserveClashPaintInSelection(
    chartAwareRendererSelectionFromStore(p.selectedEntityIdRef.current, p.selectedEntityIdsRef.current, colors),
    p.clashHighlightColorsRef.current, colors,
  );
  const state = useViewerStore.getState();
  const held = isGeometryHeld(state);
  const visibleSelection = viewportSelection(state, selection.selectedId, selection.selectedIds);
  const clash = p.clashHighlightColorsRef.current;
  return {
    hiddenIds: p.hiddenEntitiesRef.current,
    isolatedIds: p.isolatedEntitiesRef.current,
    ghostExceptIds: p.ghostExceptEntitiesRef.current,
    transparencyOverrides: userTransparency(state.elementOpacity, p.ghostExceptEntitiesRef.current, clash),
    selectedId: visibleSelection.selectedId, selectedIds: visibleSelection.selectedIds,
    emphasizeOverrides: (clash?.size ?? 0) > 0,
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
