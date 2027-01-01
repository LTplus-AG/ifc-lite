/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readStreetscapePlan } from '@/hooks/ingest/streetscapeContextClient';
import { useViewerStore } from '@/store';
import type { StreetscapeOwner, StreetscapePlan, StreetscapeWorkerRequest } from './streetscape-plan';
import { watchWorldwideContextPlacement } from './worldwide-context-lifetime';

// OpenFreeMap serves the larger privacy box. Count only tree points inside the displayed plan.
function swissPlanLayers({ layers, bounds: [west, south, east, north] }: StreetscapePlan): StreetscapePlan['layers'] {
  return layers.map(layer => {
    if (layer.kind !== 'tree') return layer;
    const features = layer.features.filter(({ geometry }) => {
      if (geometry.type !== 'Point') return false;
      const [lon, lat] = geometry.coordinates;
      return lon >= west && lon <= east && lat >= south && lat <= north;
    });
    return features.length ? { ...layer, features } : { ...layer, features, status: 'unknown', attribution: [] };
  });
}

/** A plan failure belongs to the plan alone. A superseded run cannot publish either result. */
export async function loadStreetscape(
  run: AbortController,
  isCurrent: () => boolean,
  owner: StreetscapeOwner & { radius: number },
  request: StreetscapeWorkerRequest,
): Promise<void> {
  const store = useViewerStore.getState;
  watchWorldwideContextPlacement();
  store().setSiteContextProgress(run, { stage: 'site-plan' });
  try {
    const plan = await readStreetscapePlan(request, AbortSignal.any([run.signal, AbortSignal.timeout(45_000)]));
    if (!isCurrent()) return;
    const layers = owner.swissArea ? swissPlanLayers(plan) : plan.layers;
    store().setStreetscapePlan(run, { ...plan, ...owner, layers });
  } catch (error) {
    if (isCurrent()) store().failStreetscapePlan(run, { ...owner, message: error instanceof Error ? error.message : String(error) });
  }
}
