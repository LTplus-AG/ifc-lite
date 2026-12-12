/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { create } from 'zustand';
import { isIfcRenderEnabled } from './availability';

export const useRenderDialog = create<{ open: boolean; traceRequest: number }>(() => ({ open: false, traceRequest: 0 }));

export function openIfcRender(trace = false): void {
  if (isIfcRenderEnabled()) useRenderDialog.setState(({ traceRequest }) => ({
    open: true, traceRequest: trace ? traceRequest + 1 : traceRequest,
  }));
}
