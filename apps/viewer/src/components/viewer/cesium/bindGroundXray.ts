/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import type { CesiumDataSource } from '@/store/slices/cesiumSlice';
import { supportsGroundXray } from '@/lib/geo/ground-xray';
import type { CesiumViewerLifetime } from './cesium-viewer-lifetime';

export function bindGroundXray(lifetime: CesiumViewerLifetime, source: CesiumDataSource): void {
  if (!supportsGroundXray(source)) return;

  const { viewer } = lifetime;
  const { translucency } = viewer.scene.globe;
  const apply = (state: ReturnType<typeof useViewerStore.getState>) => {
    const active = state.groundXrayEnabled;
    const alpha = active ? state.groundOpacity / 100 : 1;
    if (translucency.enabled === active && translucency.frontFaceAlpha === alpha &&
        translucency.backFaceAlpha === alpha) return;

    translucency.frontFaceAlpha = alpha;
    translucency.backFaceAlpha = alpha;
    translucency.enabled = active;
    viewer.scene.requestRender();
  };

  apply(useViewerStore.getState());
  lifetime.onRetire(useViewerStore.subscribe((state, previous) => {
    if (state.groundXrayEnabled !== previous.groundXrayEnabled || state.groundOpacity !== previous.groundOpacity) {
      apply(state);
    }
  }));
}
