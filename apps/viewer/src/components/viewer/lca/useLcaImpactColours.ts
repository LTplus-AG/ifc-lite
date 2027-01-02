/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { IndicatorKey, LcaResult } from '@ifc-lite/lca';
import { useShallow } from 'zustand/react/shallow';
import { useViewerStore } from '@/store';
import { readStoredLooks, storedLooks, subscribeStoredLooks } from '@/lib/geometry-backing/stored-looks';
import { drawnGeometry } from '@/lib/object-count';
import { impactColours, LCA_OVERLAY_LAYER_ID, lcaOverlayLayer, opaqueDrawnIds } from '@/lib/lca/impact-colours';

const STREAMING: never[] = [];

/**
 * Colours elements by impact while colours are on. Closing the panel keeps
 * the last colours, as `lca.setColours` does without it; turning colours
 * off removes them. Returns the ramp's bin thresholds.
 */
export function useLcaImpactColours(result: LcaResult | null, indicator: IndicatorKey): number[] {
  const shown = useViewerStore((s) => s.lcaColoursShown);
  // The drawn results, not the models map: a model patch (visibility, load progress) keeps them and must not recolour.
  // Nor does each streamed batch: the grey waits for the last one.
  const geometry = useViewerStore(useShallow((s) => (s.geometryStreamingActive ? STREAMING : drawnGeometry(s.models, s.geometryResult))));
  // The shapes a reopened model keeps in its stored copy turn grey once their looks are read (#14770).
  const looks = useSyncExternalStore(subscribeStoredLooks, storedLooks, storedLooks);
  const coloured = useMemo(
    () => (result && shown
      ? impactColours(result, indicator, opaqueDrawnIds(geometry, geometry === STREAMING ? [] : looks.of(useViewerStore.getState().models))) : null),
    [result, indicator, shown, geometry, looks],
  );
  useEffect(() => {
    // A new result replaces the layer. Without a result (loading, a failed
    // rematch) the last colours stay until colours are turned off, here or
    // in the same commit that unmounts the panel.
    const { registerOverlayLayer, removeOverlayLayer } = useViewerStore.getState();
    if (coloured) {
      registerOverlayLayer(lcaOverlayLayer(coloured.colours));
      readStoredLooks().catch((error: unknown) => { console.warn('[lca] Elements outside the assessment keep their colour:', error); });
    }
    else if (!shown) removeOverlayLayer(LCA_OVERLAY_LAYER_ID);
    return () => { if (!useViewerStore.getState().lcaColoursShown) removeOverlayLayer(LCA_OVERLAY_LAYER_ID); };
  }, [coloured, shown]);
  return coloured?.thresholds ?? [];
}
