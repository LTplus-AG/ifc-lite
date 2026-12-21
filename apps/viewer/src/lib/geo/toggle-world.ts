/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';

/** World shortcuts share the placement-tool cleanup when leaving Cesium. */
export function toggleWorldContext() {
  const state = useViewerStore.getState();
  state.toggleCesium();
  if (state.cesiumEnabled) {
    state.setCesiumPlacementEditMode(false);
    if (state.activeTool === 'cesium-placement') state.setActiveTool('select');
  }
}
