/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The selection / hover highlight of a section cap: the cut face of the
 * selected element is painted in the selection colour, so it is clear which part
 * of the cut belongs to what is selected (#7950). The cap polygons already carry
 * the element's `expressId`; the renderer recolours them from this map.
 */

import { capHighlightKey, type RenderOptions } from '@ifc-lite/renderer/core';
import type { ThemeMode } from '@/store/slices/uiSlice';
import { OVERLAY_PALETTES, tokenToRgba } from '@/lib/viewport-ui/overlay-theme';

type Rgba = readonly [number, number, number, number];

/** Section caps use the selection blue and a lighter hover wash in sRGB-direct. */
function capHighlightColors(theme: ThemeMode): { selection: Rgba; hover: Rgba } {
  const palette = OVERLAY_PALETTES[theme];
  return { selection: tokenToRgba(palette['highlight-primary']), hover: tokenToRgba(palette['highlight-muted']) };
}

interface CapHighlightState {
  theme: ThemeMode;
  activeTool: string | null;
  hoverHighlightEnabled: boolean;
  hoverState: { entityId: number | null; modelIndex?: number };
}

/**
 * Element id → highlight colour for this frame, or `null` when no section tool
 * is active (the caps then never leave their built colours). Selection wins over
 * hover when the same element is both.
 */
export function sectionCapHighlight(
  state: CapHighlightState,
  selectedId: number | null | undefined,
  selectedIds: ReadonlySet<number> | undefined,
  /** Model the selection belongs to; omitted ⇒ the ids match in every model. */
  selectedModelIndex?: number,
): NonNullable<RenderOptions['capHighlight']> | null {
  if (state.activeTool !== 'section') return null;
  const { selection, hover } = capHighlightColors(state.theme);
  const out = new Map<string, Rgba>();
  const hovered = state.hoverHighlightEnabled ? state.hoverState.entityId : null;
  // An element that is also selected (in the hovered element's model, or in any model when the
  // selection is unscoped) takes the selection colour; a scoped hover key would otherwise be
  // looked up first and win over the unscoped selection key.
  const hoverModel = state.hoverState.modelIndex;
  const hoverIsSelected = hovered != null && (selectedModelIndex === undefined || selectedModelIndex === hoverModel)
    && (hovered === selectedId || selectedIds?.has(hovered) === true);
  if (hovered != null && !hoverIsSelected) out.set(capHighlightKey(hoverModel, hovered), hover);
  if (selectedId != null) out.set(capHighlightKey(selectedModelIndex, selectedId), selection);
  if (selectedIds) for (const id of selectedIds) out.set(capHighlightKey(selectedModelIndex, id), selection);
  return out.size > 0 ? out : null;
}
