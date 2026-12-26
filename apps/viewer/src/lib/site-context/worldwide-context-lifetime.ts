/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { removeFederatedModel } from '@/hooks/ingest/federationRemove';
import { useViewerStore } from '@/store';
import type { WorldwideAnchor } from '@/store/slices/siteContextSlice';
import { modelPlacement } from './site-context-anchor';

/** A provider request belongs to the project's georeference, independent of renderer RTC rebasing. */
export function worldwideAnchorDeclaration(modelId: string): string | null {
  const { models, georefMutations } = useViewerStore.getState();
  const model = models.get(modelId);
  const ref = model ? modelPlacement(model).own?.spatialReference : null;
  if (!ref?.horizontal?.id) return null;
  // A model with its own reference keeps it when the user edits the georeference: only the edits tell.
  return JSON.stringify([ref.horizontal.id, ref.vertical?.id, ref.localToProjected ?? null, ref.source, georefMutations.get(modelId) ?? null]);
}

/** Whether a loaded layer is a detailed one that covers this area. It then stays while its source cannot be reached. */
export function isKeptLayer(layer: WorldwideAnchor | undefined, modelId: string, declaration: string | null, area: WorldwideAnchor['bounds']): boolean {
  return layer !== undefined && !layer.approximate && layer.modelId === modelId && layer.declaration === declaration
    && layer.bounds[0] <= area[0] && layer.bounds[1] <= area[1] && layer.bounds[2] >= area[2] && layer.bounds[3] >= area[3];
}

let watching = false;
export function watchWorldwideContextPlacement(): void {
  if (watching) return;
  watching = true;
  let scheduled = false;
  useViewerStore.subscribe((state, previous) => {
    if (scheduled || (state.models === previous.models && state.georefMutations === previous.georefMutations)) return;
    if (!state.siteStreetscapePlan && !state.siteStreetscapeError && ![...state.siteContextModels.values()].some(record => record.worldwideAnchor)) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const current = useViewerStore.getState();
      const moved = (owner: { modelId: string; declaration: string } | null) =>
        owner !== null && worldwideAnchorDeclaration(owner.modelId) !== owner.declaration;
      if (moved(current.siteStreetscapePlan)) useViewerStore.setState({ siteStreetscapePlan: null });
      if (moved(current.siteStreetscapeError)) useViewerStore.setState({ siteStreetscapeError: null });
      const declarations = new Map<string, ReturnType<typeof worldwideAnchorDeclaration>>();
      for (const [id, record] of current.siteContextModels) {
        const owner = record.worldwideAnchor;
        if (!owner) continue;
        if (!declarations.has(owner.modelId)) declarations.set(owner.modelId, worldwideAnchorDeclaration(owner.modelId));
        if (declarations.get(owner.modelId) !== owner.declaration) removeFederatedModel(id);
      }
    });
  });
}
