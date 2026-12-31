/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Keeps the `grids` authoring overlay channel in step with the grids authored
 * this session (`lib/grids/authored-grid-meshes.ts`): redrawn on every edit,
 * every hide and every loaded-model change, cleared on unmount. Mounted once,
 * with the viewport container.
 *
 * Defers importing `authored-grid-meshes.ts` (and `@ifc-lite/create`'s grid
 * extractor) until the session has a shared model or local edits.
 */

import { useEffect, useRef } from 'react';
import { useViewerStore } from '@/store';
import { useOverlayChannelGate } from '@/hooks/useOverlayChannelGate';
import { ensureAuthoredGridModuleLoaded, useAuthoredGridModule } from '@/lib/grids/authored-grid-meshes.entry';

export function useAuthoredGridOverlay(): void {
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const models = useViewerStore((s) => s.models);
  const modelPlacement = useViewerStore((s) => s.modelPlacement);
  const hiddenEntities = useViewerStore((s) => s.hiddenEntities);
  const lensHiddenIds = useViewerStore((s) => s.lensHiddenIds);
  const gridVisible = useViewerStore((s) => s.typeVisibility.ifcGrid);
  const hasMutationSurface = useViewerStore((s) => s.mutationVersion > 0 || s.storeEditors.size > 0 || s.mutationViews.size > 0);
  // File axes and authored strips obey the same global/embedding-host gate.
  const { grid } = useOverlayChannelGate(false, gridVisible);
  // The viewport registers its overlay upload once its renderer is up.
  const setOverlay = useViewerStore((s) => s.cameraCallbacks.setAuthoringOverlayMeshes);
  const gridMod = useAuthoredGridModule();
  // An edit that leaves the grids as they were (most of them) must not re-upload the
  // strips and drop the pick caches: redraw only when their geometry changed.
  const drawn = useRef<{ upload: typeof setOverlay; key: string } | null>(null);

  useEffect(() => {
    if (!setOverlay) return;
    const hasGridSource = hasMutationSurface || [...models.values()].some(model => model.ifcDataStore?.sharedFile);
    if (!grid || !hasGridSource) {
      if (drawn.current?.upload === setOverlay && drawn.current.key === '') return;
      drawn.current = { upload: setOverlay, key: '' };
      setOverlay('grids', []);
      return;
    }
    if (!gridMod) {
      ensureAuthoredGridModuleLoaded();
      return;
    }
    const meshes = gridMod.authoredGridMeshes(useViewerStore.getState());
    const key = gridMod.gridMeshesKey(meshes);
    // A new upload function is a new renderer: it has drawn nothing yet.
    if (drawn.current?.upload === setOverlay && drawn.current.key === key) return;
    drawn.current = { upload: setOverlay, key };
    setOverlay('grids', meshes);
  }, [mutationVersion, models, modelPlacement, hiddenEntities, lensHiddenIds, setOverlay, grid, hasMutationSurface, gridMod]);

  useEffect(() => () => {
    drawn.current = null;
    useViewerStore.getState().cameraCallbacks.clearAuthoringOverlayMeshes?.('grids');
  }, []);
}
