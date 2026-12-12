/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { create } from 'zustand';
import { isIfcRenderEnabled } from './availability';

export const useRenderDialog = create(() => ({ open: false, traceRequested: false }));

export function openIfcRender(trace = false): void {
  if (isIfcRenderEnabled()) useRenderDialog.setState({ open: true, traceRequested: trace });
}

/** A Render-panel request belongs to one opening, never to a later model session. */
export function takeOpeningAction(hasDraft: boolean): 'trace' | 'viewport' | 'resume' {
  if (useRenderDialog.getState().traceRequested) {
    useRenderDialog.setState({ traceRequested: false });
    return 'trace';
  }
  return hasDraft ? 'resume' : 'viewport';
}
