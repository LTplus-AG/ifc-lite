/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';

export const EVENT_EDIT_MODEL_TAGS = 'ifc-lite:edit-model-tags';

export interface ModelTagsRequest {
  target: { modelId: string; modelName: string } | null;
}

export function captureModelTagsRequest(): ModelTagsRequest {
  const { getActiveModel, models } = useViewerStore.getState();
  const model = getActiveModel() ?? models.values().next().value;
  return { target: model ? { modelId: model.id, modelName: model.name } : null };
}
