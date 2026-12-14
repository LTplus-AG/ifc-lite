/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useMemo } from 'react';
import type { IndicatorKey, LcaResult } from '@ifc-lite/lca';
import { useViewerStore } from '@/store';
import { impactColours } from '@/lib/lca/impact-colours';

export const LCA_OVERLAY_LAYER_ID = 'lca-impact';
/** Above lens colouring (50) and animation (100), below the flood check (150) and Gantt selection (200). */
const LCA_OVERLAY_PRIORITY = 140;

/**
 * Colours elements by impact while the panel shows them, and removes the
 * layer otherwise and on unmount. Returns the ramp's bin thresholds.
 */
export function useLcaImpactColours(result: LcaResult | null, indicator: IndicatorKey, shown: boolean): number[] {
  const coloured = useMemo(() => (result && shown ? impactColours(result, indicator) : null), [result, indicator, shown]);
  useEffect(() => {
    if (!coloured) {
      useViewerStore.getState().removeOverlayLayer(LCA_OVERLAY_LAYER_ID);
      return;
    }
    useViewerStore.getState().registerOverlayLayer({ id: LCA_OVERLAY_LAYER_ID, priority: LCA_OVERLAY_PRIORITY, hiddenIds: null, colorOverrides: coloured.colours });
    return () => useViewerStore.getState().removeOverlayLayer(LCA_OVERLAY_LAYER_ID);
  }, [coloured]);
  return coloured?.thresholds ?? [];
}
