/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import { revealUnderStructuralMode } from '@/lib/visibility/structural-view';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { followSelection } from './selection-back';

/**
 * Select a related entity by express id (e.g. click an IfcZone in the
 * Relationships card to inspect its Name/attributes). Resolves in the same
 * model as the currently-selected entity. Frames geometric targets; a no-op
 * frame for non-geometric ones like IfcZone (#1075). A target the structural view mode hides shows both (#10604).
 */
export function useSelectRelatedEntity(): (expressId: number) => void {
  return useCallback((expressId: number) => {
    const s = useViewerStore.getState();
    if (!s.selectedEntity) return;
    const { modelId } = s.selectedEntity;
    followSelection(() => {
      s.setSelectedEntityIds([toGlobalIdFromModels(s.models, modelId, expressId)]);
      s.setSelectedEntity({ modelId, expressId });
      revealUnderStructuralMode(useViewerStore.getState(), modelId, expressId);
      if (useViewerStore.getState().selectedEntitiesSet.size > 0) {
        useViewerStore.setState({ selectedEntitiesSet: new Set<string>() });
      }
    });
    if (s.cameraCallbacks.frameSelection) window.setTimeout(() => s.cameraCallbacks.frameSelection?.(), 50);
  }, []);
}
