/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { removeFederatedModel } from '@/hooks/ingest/federationRemove';
import { useViewerStore } from '@/store';
import { modelPlacement } from './site-context-anchor';

/** A provider request belongs to the project's georeference, independent of renderer RTC rebasing. */
export function worldwideAnchorDeclaration(modelId: string): string | null {
  const model = useViewerStore.getState().models.get(modelId);
  const ref = model ? modelPlacement(model).own?.spatialReference : null;
  if (!ref?.horizontal?.id) return null;
  return JSON.stringify([ref.horizontal.id, ref.vertical?.id, ref.localToProjected ?? null, ref.source]);
}

let watching = false;
export function watchWorldwideContextPlacement(): void {
  if (watching) return;
  watching = true;
  let scheduled = false;
  useViewerStore.subscribe((state, previous) => {
    if (scheduled || (state.models === previous.models && state.georefMutations === previous.georefMutations)) return;
    if (!state.siteStreetscapePlan && ![...state.siteContextModels.values()].some(record => record.worldwideAnchor)) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const current = useViewerStore.getState();
      const streetPlan = current.siteStreetscapePlan;
      if (streetPlan && worldwideAnchorDeclaration(streetPlan.modelId) !== streetPlan.declaration) {
        useViewerStore.setState({ siteStreetscapePlan: null });
      }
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
