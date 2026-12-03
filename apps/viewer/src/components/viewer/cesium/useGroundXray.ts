/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, type RefObject } from 'react';
import type { Viewer } from 'cesium';
import { useViewerStore } from '@/store';
import { supportsGroundXray } from '@/lib/geo/ground-xray';

export function useGroundXray(ready: boolean, viewerRef: RefObject<Viewer | null>): void {
  const source = useViewerStore((s) => s.cesiumDataSource);
  const enabled = useViewerStore((s) => s.groundXrayEnabled);
  const opacity = useViewerStore((s) => s.groundOpacity);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!ready || !viewer) return;

    const active = enabled && supportsGroundXray(source);
    const { translucency } = viewer.scene.globe;
    const alpha = active ? opacity / 100 : 1;
    if (translucency.enabled === active && translucency.frontFaceAlpha === alpha &&
        translucency.backFaceAlpha === alpha) return;

    translucency.frontFaceAlpha = alpha;
    translucency.backFaceAlpha = alpha;
    translucency.enabled = active;
    viewer.scene.requestRender();
  }, [ready, viewerRef, source, enabled, opacity]);
}
