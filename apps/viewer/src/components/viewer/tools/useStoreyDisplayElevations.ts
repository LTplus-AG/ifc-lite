/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import { useViewerStore } from '@/store';
import { createStoreyDisplayElevationResolver } from '@/lib/geo/storey-elevation';
import type { SectionStorey } from '@/lib/section/section-distance';

/** `targets` with the elevation each storey menu names, in the height system the tree shows. */
export function useStoreyDisplayElevations(
  targets: readonly SectionStorey[],
): (SectionStorey & { displayElevation: number })[] {
  const models = useViewerStore((state) => state.models);
  const ifcDataStore = useViewerStore((state) => state.ifcDataStore);
  const geometryResult = useViewerStore((state) => state.geometryResult);
  const georefMutations = useViewerStore((s) => s.georefMutations);
  return useMemo(
    () => {
      const resolvers = new Map<string, ReturnType<typeof createStoreyDisplayElevationResolver>>();
      return targets.map((storey) => {
        const model = models.get(storey.modelId);
        const data = model ? model.ifcDataStore : ifcDataStore;
        let resolve = resolvers.get(storey.modelId);
        if (!resolve) {
          resolve = createStoreyDisplayElevationResolver(data, (model ? model.geometryResult : geometryResult)?.coordinateInfo,
            georefMutations.get(model ? storey.modelId : '__legacy__'));
          resolvers.set(storey.modelId, resolve);
        }
        const relative = data?.spatialHierarchy?.storeyElevations.get(storey.expressId) ?? 0;
        return { ...storey, displayElevation: resolve(storey.expressId, relative, storey.sharedPlacementRise) };
      });
    },
    [targets, models, ifcDataStore, geometryResult, georefMutations],
  );
}
