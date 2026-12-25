/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { pointerAim } from '@/lib/commands/modeling/snap-solve';
import type { ModelingCommand, Workplane } from '@/lib/commands/modeling/types';
import { storeyGrids } from '@/lib/snap/sources/ifc-grid-store';
import { useViewerStore } from '@/store';

/**
 * How many grid axes of the active storey the running command's pointer cannot
 * snap to: `extractGridAxesForStorey` reads straight axes only, while the
 * viewport draws a curved one along its curve (#14579). 0 while the pointer
 * does not snap to the storey at all, as while Alt (`altHeld`) suspends snapping.
 */
export function useSkippedGridAxes<G>(command: ModelingCommand<G> | null, gesture: G, plane: Workplane | null, altHeld: boolean): number {
  const session = useViewerStore((s) => s.session);
  const models = useViewerStore((s) => s.models);
  const mutationView = useViewerStore((s) => (session ? s.mutationViews.get(session.modelId) : undefined));
  const snapEnabled = useViewerStore((s) => s.snapEnabled);
  useViewerStore((s) => s.mutationVersion); // The view is edited in place; `storeyGrids` caches by its revision.
  if (!command || !plane || !session?.storeyId || plane.spec.kind === 'section') return 0;
  if (pointerAim(command, gesture, plane, snapEnabled, altHeld) !== 'snap') return 0;
  const store = models.get(session.modelId)?.ifcDataStore;
  return store ? storeyGrids(store, mutationView, session.storeyId).skippedAxes : 0;
}
