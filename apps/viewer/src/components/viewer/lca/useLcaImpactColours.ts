/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useMemo } from 'react';
import type { IndicatorKey, LcaResult } from '@ifc-lite/lca';
import { useViewerStore } from '@/store';
import { impactColours, LCA_OVERLAY_LAYER_ID, lcaOverlayLayer, renderedElementIds } from '@/lib/lca/impact-colours';

/**
 * Colours elements by impact while colours are on. Closing the panel keeps
 * the last colours, as `lca.setColours` does without it; turning colours
 * off removes them. Returns the ramp's bin thresholds.
 */
export function useLcaImpactColours(result: LcaResult | null, indicator: IndicatorKey): number[] {
  const shown = useViewerStore((s) => s.lcaColoursShown);
  const models = useViewerStore((s) => s.models);
  const geometryResult = useViewerStore((s) => s.geometryResult);
  const coloured = useMemo(
    () => (result && shown ? impactColours(result, indicator, renderedElementIds({ models, geometryResult })) : null),
    [result, indicator, shown, models, geometryResult],
  );
  useEffect(() => {
    // A new result replaces the layer. Without a result (loading, a failed
    // rematch) the last colours stay until colours are turned off, here or
    // in the same commit that unmounts the panel.
    const { registerOverlayLayer, removeOverlayLayer } = useViewerStore.getState();
    if (coloured) registerOverlayLayer(lcaOverlayLayer(coloured.colours));
    else if (!shown) removeOverlayLayer(LCA_OVERLAY_LAYER_ID);
    return () => { if (!useViewerStore.getState().lcaColoursShown) removeOverlayLayer(LCA_OVERLAY_LAYER_ID); };
  }, [coloured, shown]);
  return coloured?.thresholds ?? [];
}
