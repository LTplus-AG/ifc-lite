/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcxDataStore } from '@/hooks/ingest/federatedIfcxComposition';
import { isFeatureEnabled } from '@/lib/features';
import { subscribeLoadIntent } from '@/lib/load-intent';
import { getViewerStoreApi } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';

const SAMPLE = 'param-slice.ifcx';
const HANDLE = 'example.org/hardware/lever-handle@1.0.0';

/** Leave a later open or selection alone. Only select the unique handle in the file we just handed to the loader. */
export async function openParamSample(loadFile: (file: File) => Promise<void>, fetchController: AbortController): Promise<boolean> {
  const store = getViewerStoreApi();
  const unsubscribe = subscribeLoadIntent(() => fetchController.abort());
  let file: File;
  try {
    const { fetchSampleFile, isViewerEmpty } = await import('@/lib/tours/demo-kit');
    if (fetchController.signal.aborted || !isFeatureEnabled('edit.model')) return false;
    file = await fetchSampleFile(`/samples/${SAMPLE}`, SAMPLE, fetchController.signal);
    if (fetchController.signal.aborted || !isViewerEmpty(store.getState())) return false;
  } catch (error) {
    if (fetchController.signal.aborted) return false;
    throw error;
  } finally {
    unsubscribe();
  }
  await loadFile(file);
  const state = store.getState();
  if (state.models.size !== 1 || state.selectedEntityId !== null || state.selectedEntityIds.size || state.selectedEntity) return false;
  const model = state.activeModelId && state.models.get(state.activeModelId);
  if (!model || model.sourceFile !== file) return false;
  const scene = (model.ifcDataStore as IfcxDataStore | null)?.parametric;
  if (!scene) return false;
  const handles = [...scene.expressIds].filter(id => scene.occurrence(id)?.pin.definition === HANDLE);
  if (handles.length !== 1) return false;
  const [expressId] = handles;
  const id = toGlobalIdFromModels(state.models, model.id, expressId);
  state.setSelectedEntityId(id);
  state.setSelectedEntityIds([id]);
  state.setSelectedEntity({ modelId: model.id, expressId });
  state.showWorkspacePanel('properties', 'programmatic');
  state.setPropertiesActiveTab('properties');
  return true;
}
