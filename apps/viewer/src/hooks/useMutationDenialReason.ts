/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useSyncExternalStore } from 'react';
import { subscribeWorkflowModelReads } from '@/lib/flow/run-session';
import { useViewerStore } from '@/store';
import {
  dataMutationPermission, dataMutationPermissionForModels, mutationPermission, mutationPermissionForModels,
  isLayerPublishing, subscribeLayerPublish, transientMutationDenialReason, type MutationDenialReason,
} from '@/store/mutation-permission';

const POLICY = {
  model: [mutationPermission, mutationPermissionForModels],
  data: [dataMutationPermission, dataMutationPermissionForModels],
} as const;

/** Subscribe authoring controls to the same policy enforced at commit time (#5901); `data` is the in-place data edit policy. */
export function useMutationDenialReason(modelId?: string | readonly string[], scope: 'model' | 'data' = 'model'): MutationDenialReason | null {
  // Re-evaluate the scoped store selector at either lock edge, even if a
  // throwing Zustand subscriber interrupted the viewer store notification.
  useSyncExternalStore(subscribeLayerPublish, isLayerPublishing, isLayerPublishing);
  return useViewerStore(state => {
    const [one, many] = POLICY[scope];
    const permission = typeof modelId === 'string' || modelId === undefined ? one(state, modelId) : many(state, modelId);
    return permission.allowed ? null : permission.reason;
  });
}

function subscribeTransientMutationDenial(listener: () => void): () => void {
  const stopWorkflow = subscribeWorkflowModelReads(listener);
  const stopPublish = subscribeLayerPublish(listener);
  return () => {
    stopWorkflow();
    stopPublish();
  };
}

export function useTransientMutationDenialReason() {
  return useSyncExternalStore(subscribeTransientMutationDenial, transientMutationDenialReason, transientMutationDenialReason);
}
