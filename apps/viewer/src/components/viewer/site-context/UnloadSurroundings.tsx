/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { useViewerStore, type ViewerState } from '@/store';

/** Only layers fetched for this host. A manually opened context file has no owner. */
function ownedLayers(state: ViewerState, modelId: string): string[] {
  const ids = new Set<string>();
  for (const layer of Object.values(state.siteContextCategories)) {
    if (layer?.anchorModelId === modelId && layer.modelId && state.siteContextModels.has(layer.modelId)) {
      ids.add(layer.modelId);
    }
  }
  for (const [id, info] of state.siteContextModels) {
    if (info.worldwideAnchor?.modelId === modelId || info.anchorModelId === modelId) {
      ids.add(id);
    }
  }
  return [...ids];
}

export function UnloadSurroundings({ modelId, removeModel, disabled }: {
  modelId: string;
  removeModel: (id: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const loaded = useViewerStore(s => s.siteStreetscapePlan?.modelId === modelId || ownedLayers(s, modelId).length > 0);
  if (!loaded) return null;

  const unload = () => {
    const state = useViewerStore.getState();
    if (state.siteContextAbort) return;
    // Clear the plan even if a different radius is selected. Terrain roads follow it.
    const patch: Partial<ViewerState> = {};
    if (state.siteStreetscapePlan?.modelId === modelId) patch.siteStreetscapePlan = null;
    if (state.siteStreetscapeError?.modelId === modelId) patch.siteStreetscapeError = null;
    if (state.siteContextRunModelId === modelId) {
      patch.siteContextError = null;
      patch.siteContextStats = null;
    }
    if (Object.keys(patch).length > 0) useViewerStore.setState(patch);
    for (const id of ownedLayers(state, modelId)) removeModel(id);
  };
  return (
    <Button type="button" variant="outline" size="sm" className="min-h-7 h-auto max-w-full whitespace-normal px-2 text-xs"
      disabled={disabled} onClick={unload}>
      {t('siteContext.section.unload')}
    </Button>
  );
}
