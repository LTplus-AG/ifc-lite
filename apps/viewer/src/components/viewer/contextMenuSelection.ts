/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The one visibility-aware context-menu pick shared by mouse and touch. */
import type { MouseHandlerContext } from './mouseHandlerTypes.js';
import { pickSolidFirst } from './solidFirstPick.js';
import { refuseCaptureHeldPick } from '@/lib/viewport-capture';
import { isGeometryRestoreHeld } from '@/lib/pick-gating';
import { useViewerStore } from '@/store';
import type { ContextMenuState } from '@/store/types.js';

type ContextMenuTarget = Pick<MouseHandlerContext, 'canvas' | 'renderer' | 'getPickOptions' | 'openContextMenu'>;

export async function openContextMenuAt(
  { canvas, renderer, getPickOptions, openContextMenu }: ContextMenuTarget,
  clientX: number,
  clientY: number,
): Promise<void> {
  if (isGeometryRestoreHeld(useViewerStore.getState())) return;
  if (refuseCaptureHeldPick(renderer)) return; // not for an entity a capture's frame shows (#9137)
  const rect = canvas.getBoundingClientRect();
  const picked = await pickSolidFirst(renderer, clientX - rect.left, clientY - rect.top, getPickOptions(),
    (_solid, annotation) => annotation === useViewerStore.getState().selectedEntityId);
  if (isGeometryRestoreHeld(useViewerStore.getState())) return;
  openContextMenu(picked?.expressId ?? null, clientX, clientY);
}

/** A delayed touchend can disprove a hold even after its frame (#14277). */
export function openTouchContextMenuAt(target: ContextMenuTarget, x: number, y: number): () => void {
  let cancelled = false;
  let opened: ContextMenuState | undefined;
  void openContextMenuAt({
    ...target,
    openContextMenu(entityId, screenX, screenY) {
      if (cancelled) return;
      target.openContextMenu(entityId, screenX, screenY);
      opened = useViewerStore.getState().contextMenu;
    },
  }, x, y).catch((error: unknown) => console.warn('[Viewport] Touch context menu pick failed:', error));
  return () => {
    cancelled = true;
    // A newer menu (for example a mouse right-click) belongs to another gesture.
    const state = useViewerStore.getState();
    if (opened === state.contextMenu) state.closeContextMenu();
  };
}
