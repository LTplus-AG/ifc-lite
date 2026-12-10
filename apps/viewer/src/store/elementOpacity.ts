/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-element transparency (#13179): the one implementation the ribbon,
 * context menu and palette call. Viewer-only: it writes
 * `VisibilitySlice.elementOpacity`, which reaches the renderer as
 * `transparencyOverrides` and nothing else, so IFC data and exports are untouched.
 *
 * Applying an opacity clears the selection it was applied to. The renderer
 * always draws selected elements solid (the highlight repaints them), so a
 * selection made transparent would show no change until deselected. Picking is
 * unchanged: a transparent element can still be clicked, which is how it is
 * selected again to toggle it back.
 */

import { useViewerStore } from './index.js';
import { selectedGlobalIdsFromStore } from './hideSelection.js';

/** Opacity presets offered by the ribbon, context menu and palette, in percent. */
export const ELEMENT_OPACITY_PERCENTS = [10, 30, 50, 70, 90] as const;
/** Alpha the quick toggle applies. */
export const DEFAULT_ELEMENT_OPACITY = 0.3;

/**
 * The entities an action applies to. Right-clicking inside the selection acts
 * on the whole selection; outside it, on just that entity (the Hide rule in
 * `hideSelection.ts`). No `contextId` means the selection.
 */
function opacityTargets(contextId: number | null | undefined): { ids: number[]; isSelection: boolean } {
  const selected = selectedGlobalIdsFromStore();
  if (contextId == null || selected.includes(contextId)) return { ids: selected, isSelection: true };
  return { ids: [contextId], isSelection: false };
}

/** Set the targets' opacity. Returns false when there was nothing to apply it to. */
export function setElementOpacityFromStore(opacity: number, contextId?: number | null): boolean {
  const { ids, isSelection } = opacityTargets(contextId);
  if (ids.length === 0) return false;
  const state = useViewerStore.getState();
  state.setElementOpacity(ids, opacity);
  if (isSelection) state.clearEntitySelection();
  return true;
}

/**
 * Quick toggle: when every target is already transparent, make them solid
 * again; otherwise apply {@link DEFAULT_ELEMENT_OPACITY}.
 */
export function toggleElementTransparencyFromStore(contextId?: number | null): boolean {
  const { ids } = opacityTargets(contextId);
  if (ids.length === 0) return false;
  const { elementOpacity, setElementOpacity } = useViewerStore.getState();
  if (ids.every((id) => elementOpacity.has(id))) {
    setElementOpacity(ids, null);
    return true;
  }
  return setElementOpacityFromStore(DEFAULT_ELEMENT_OPACITY, contextId);
}

/** Make every element solid again. */
export function resetElementOpacityFromStore(): void {
  useViewerStore.getState().clearElementOpacity();
}
