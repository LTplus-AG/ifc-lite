/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useOverlayChannelGate } from '@/hooks/useOverlayChannelGate';
import { pointerAim } from '@/lib/commands/modeling/snap-solve';
import type { ModelingCommand, Workplane } from '@/lib/commands/modeling/types';
import { gridAxisOwners, gridLineHidden } from '@/lib/grids/grid-axis-owners';
import { storeyGrids } from '@/lib/snap/sources/ifc-grid-store';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';

/**
 * How many visible grid axes of the active storey the running command's pointer
 * cannot snap to: `extractGridAxesForStorey` reads straight axes only, while the
 * viewport draws a curved one along its curve (#14579). 0 while the pointer
 * does not snap to the storey at all, as while Alt (`altHeld`) suspends snapping,
 * or while grids / the owning model / those axes are hidden (#15253).
 */
export function useSkippedGridAxes<G>(command: ModelingCommand<G> | null, gesture: G, plane: Workplane | null, altHeld: boolean): number {
  const session = useViewerStore((s) => s.session);
  const models = useViewerStore((s) => s.models);
  const mutationView = useViewerStore((s) => (session ? s.mutationViews.get(session.modelId) : undefined));
  const snapEnabled = useViewerStore((s) => s.snapEnabled);
  const hiddenEntities = useViewerStore((s) => s.hiddenEntities);
  const gridVisible = useOverlayChannelGate(false, useViewerStore((s) => s.typeVisibility.ifcGrid)).grid;
  useViewerStore((s) => s.mutationVersion); // The view is edited in place; `storeyGrids` caches by its revision.
  if (!gridVisible || !command || !plane || !session?.storeyId || plane.spec.kind === 'section') return 0;
  if (pointerAim(command, gesture, plane, snapEnabled, altHeld) !== 'snap') return 0;
  const model = models.get(session.modelId);
  if (!model?.ifcDataStore || !model.visible) return 0;
  const grids = storeyGrids(model.ifcDataStore, mutationView, session.storeyId);
  if (grids.skippedAxes === 0 || hiddenEntities.size === 0) return grids.skippedAxes;
  const hidden = gridLineHidden(model.ifcDataStore, mutationView,
    (id) => hiddenEntities.has(toGlobalIdFromModels(models, session.modelId, id)));
  if (grids.gridIds.length > 0 && grids.gridIds.every((gridId) => hidden(gridId))) return 0;
  const straightIds = new Set(grids.axes.map((axis) => axis.axisId));
  const { axesOf } = gridAxisOwners(model.ifcDataStore, mutationView);
  const counted = new Set<number>();
  let hiddenSkipped = 0;
  for (const gridId of grids.gridIds) {
    for (const member of axesOf.get(gridId) ?? []) {
      if (!straightIds.has(member.expressId) && !counted.has(member.expressId) && hidden(member.expressId)) {
        counted.add(member.expressId);
        hiddenSkipped++;
      }
    }
  }
  return Math.max(0, grids.skippedAxes - hiddenSkipped);
}
