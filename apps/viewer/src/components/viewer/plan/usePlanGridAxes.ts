/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { useOverlayChannelGate } from '@/hooks/useOverlayChannelGate';
import { gridLineHidden } from '@/lib/grids/grid-axis-owners';
import { storeyGridAxes } from '@/lib/snap/sources/ifc-grid-store';
import type { GridAxisSegment } from '@ifc-lite/create';

/** File and authored axes in the active storey's local metres, kept current
 * through edits, Undo/Redo and reload. Grid visibility uses the same class
 * gate as the 3D overlay and canonical model-qualified entity hides. */
export function usePlanGridAxes(): readonly GridAxisSegment[] {
  const session = useViewerStore((s) => s.session);
  const modelId = session?.modelId ?? null;
  const storeyId = session?.storeyId ?? null;
  const models = useViewerStore((s) => s.models);
  const mutationView = useViewerStore((s) => (modelId === null ? undefined : s.mutationViews.get(modelId)));
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const hiddenEntities = useViewerStore((s) => s.hiddenEntities);
  const visible = useViewerStore((s) => s.typeVisibility.ifcGrid);
  const { grid } = useOverlayChannelGate(false, visible);
  return useMemo(() => {
    void mutationVersion;
    if (!grid || modelId === null || storeyId === null) return [];
    const model = models.get(modelId);
    if (!model?.ifcDataStore || !model.visible) return [];
    const hidden = gridLineHidden(model.ifcDataStore, mutationView,
      (id) => hiddenEntities.has(toGlobalIdFromModels(models, modelId, id)));
    return storeyGridAxes(model.ifcDataStore, mutationView, storeyId).filter((axis) => !hidden(axis.axisId));
  }, [modelId, storeyId, models, mutationView, mutationVersion, hiddenEntities, grid]);
}
