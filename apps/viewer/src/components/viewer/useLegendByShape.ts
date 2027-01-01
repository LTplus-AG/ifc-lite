/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { AutoColorLegendEntry } from '@ifc-lite/lens';
import { useViewerStore } from '@/store';
import { drawnGeometry } from '@/lib/object-count';
import { splitLegendByShape, type LegendByShape } from '@/lib/lens/legend-shape';

const EMPTY: LegendByShape = { shaped: [], shapeless: [] };

/** The active legend's rows drawn in their colour, and those with nothing to show it. */
export function useLegendByShape(legend: readonly AutoColorLegendEntry[] | undefined): LegendByShape {
  const { models, geometryResult, idsByEntry } = useViewerStore(useShallow((s) => ({
    models: s.models,
    geometryResult: s.geometryResult,
    idsByEntry: s.lensRuleEntityIds,
  })));
  return useMemo(
    () => (legend ? splitLegendByShape(legend, idsByEntry, drawnGeometry(models, geometryResult)) : EMPTY),
    [legend, idsByEntry, models, geometryResult],
  );
}
