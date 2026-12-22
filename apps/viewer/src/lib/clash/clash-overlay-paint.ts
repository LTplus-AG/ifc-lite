/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import { clashPaintOverLens } from '@/lib/clash/ghost-color-overrides';

/**
 * Paint a focused clash's colours over the lens colours (#13864). Call it after
 * the visibility is set: a ghosted element must not get its lens colour, which
 * would draw it solid.
 *
 * Many places switch an X-ray off, and none of them repaints. So while this
 * paint is the current one, a changed X-ray paints again and brings back the
 * lens colours held back here. It stops once anything else paints or the clash
 * is no longer in focus.
 */
export function paintClashOverLens(clash: ReadonlyMap<number, [number, number, number, number]>): void {
  const state = useViewerStore.getState();
  const ghosted = state.ghostExceptEntities;
  state.setPendingColorUpdates(clashPaintOverLens(state.lensAppliedColors, ghosted, clash));
  if (ghosted === null || !state.lensAppliedColors?.size) return; // nothing was held back
  const painted = useViewerStore.getState().colorPresentationRevision;
  const stop = useViewerStore.subscribe((now) => {
    if (now.colorPresentationRevision !== painted || now.clashHighlightColors !== clash) stop();
    else if (now.ghostExceptEntities !== ghosted) {
      stop();
      paintClashOverLens(clash);
    }
  });
}
