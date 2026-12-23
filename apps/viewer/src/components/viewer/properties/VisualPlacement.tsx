/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Move3d } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { useMutationDenialReason } from '@/hooks/useMutationDenialReason';
import { useTranslation } from '@/i18n';
import { getPlacementGeorefContext, usePlacementGeorefContext } from '@/lib/geo/placement-georef-runtime';
import { isSiteWorkspaceOpen, requestSiteWorkspace } from '@/lib/site-workspace/navigation';
import { useViewerStore } from '@/store';
import { canMutateData } from '@/store/mutation-permission';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';

export function VisualPlacement({ modelId }: { modelId: string }) {
  const { t } = useTranslation();
  const context = usePlacementGeorefContext();
  const denied = useMutationDenialReason(modelId, 'data');
  if (context?.modelId !== modelId || !context.canEdit || denied) return null;

  async function openPlacement() {
    try {
      await ensureMutationAuthoringRuntime();
    } catch (error) {
      console.warn('Could not load georeference placement editing', error);
      toast.error(t('cesiumGeo.placement.openFailed'));
      return;
    }

    const current = getPlacementGeorefContext();
    if (current?.modelId !== modelId || !current.canEdit) return;
    startVisualPlacement(modelId);
  }

  return (
    <Button size="sm" variant="outline" className="gap-1.5" onClick={openPlacement}>
      <Move3d aria-hidden className="h-3.5 w-3.5" />
      {t('cesiumGeo.placement.visualAdjustment')}
    </Button>
  );
}

// A freshly projected globe pin already passed the authoring guard. Its
// placement context is published on the next render, after the CRS is saved.
export function startVisualPlacement(modelId: string) {
  const state = useViewerStore.getState();
  if (!canMutateData(state, modelId)) return;
  // Capture before `enterModelWorkspace`, which temporarily switches the sidebar to `model`.
  const fromSite = isSiteWorkspaceOpen(state);
  if (!state.session && !state.enterModelWorkspace({ modelId, startIn3D: true })) return;
  state.setCesiumPlacementEditMode(true);
  if (!useViewerStore.getState().cesiumPlacementEditMode) return;
  state.setCesiumEnabled(true);
  state.setActiveTool('cesium-placement');
  if (!useViewerStore.getState().cesiumPlacementEditMode) return;
  if (fromSite) {
    // Stay inside Site → Placement, preserving the selected host model and active draft.
    state.setActiveModel(modelId);
    state.setSelectedModelId(modelId);
    requestSiteWorkspace('placement', modelId);
    state.openPanelInHome('site', 'programmatic');
  } else {
    state.openPanelInHome('placement', 'programmatic');
  }
}
