/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useMemo } from 'react';
import type { IndicatorKey, LcaResult } from '@ifc-lite/lca';
import { useViewerStore } from '@/store';
import { impactColours, LCA_OVERLAY_LAYER_ID, lcaOverlayLayer } from '@/lib/lca/impact-colours';

/**
 * Colours elements by impact while the panel shows them, and removes the
 * layer otherwise and on unmount. Returns the ramp's bin thresholds.
 */
export function useLcaImpactColours(result: LcaResult | null, indicator: IndicatorKey, shown: boolean): number[] {
  const coloured = useMemo(() => (result && shown ? impactColours(result, indicator) : null), [result, indicator, shown]);
  useEffect(() => {
    // Turning colours off runs the previous cleanup, which removes the layer.
    if (!coloured) return;
    useViewerStore.getState().registerOverlayLayer(lcaOverlayLayer(coloured.colours));
    return () => useViewerStore.getState().removeOverlayLayer(LCA_OVERLAY_LAYER_ID);
  }, [coloured]);
  return coloured?.thresholds ?? [];
}
