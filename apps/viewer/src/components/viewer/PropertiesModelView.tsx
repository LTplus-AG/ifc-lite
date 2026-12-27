/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight model-level inspector mounted by `PropertiesPanelHost` once a
 * model is loaded but before any entity is selected. Keeps the full entity
 * inspector (`PropertiesPanel.tsx`) and mutation authoring runtime off the
 * cold first-model-open path.
 */

import { useViewerStore } from '@/store';
import { PropertiesEmptyOrModelView } from './properties/PropertiesEmptyOrModelView';

export function PropertiesModelView() {
  const models = useViewerStore((s) => s.models);
  const selectedModelId = useViewerStore((s) => s.selectedModelId);
  const ifcDataStore = useViewerStore((s) => s.ifcDataStore);
  const geometryResult = useViewerStore((s) => s.geometryResult);
  return (
    <PropertiesEmptyOrModelView
      models={models}
      selectedModelId={selectedModelId}
      ifcDataStore={ifcDataStore}
      geometryResult={geometryResult}
    />
  );
}
