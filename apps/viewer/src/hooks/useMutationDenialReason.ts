/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import { dataMutationPermission, dataMutationPermissionForModels, mutationPermission, mutationPermissionForModels, type MutationDenialReason } from '@/store/mutation-permission';

/** Subscribe authoring controls to the same policy enforced at commit time (#5901); `data` is the in-place data edit policy. */
export function useMutationDenialReason(modelId?: string | readonly string[], scope: 'model' | 'data' = 'model'): MutationDenialReason | null {
  return useViewerStore(state => {
    const single = typeof modelId === 'string' || modelId === undefined;
    const permission = scope === 'data'
      ? (single ? dataMutationPermission(state, modelId) : dataMutationPermissionForModels(state, modelId))
      : (single ? mutationPermission(state, modelId) : mutationPermissionForModels(state, modelId));
    return permission.allowed ? null : permission.reason;
  });
}
