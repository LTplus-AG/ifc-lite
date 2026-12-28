/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Refusal } from '../lib/refusal.js';
import { areWorkflowModelsReadLocked } from '../lib/flow/run-session.js';
import { isFeatureEnabled } from '../lib/features/index.js';
import type { ViewerState } from './index.js';
import { getModelForRef } from '../sdk/adapters/model-compat.js';
import { hasUnboundedStreamingModel } from './unboundedStreaming.js';

type MutationPermissionState = Pick<ViewerState, 'editEnabled' | 'canCollabEdit' | 'models' | 'ifcDataStore'> & Partial<Pick<ViewerState, 'serverPropertiesRuns' | 'mutationViews'>>;

/** `switched-off`: the deploying host switched editing off (`edit.model`, see `lib/features`). */
const MUTATION_DENIAL_REASONS = ['switched-off', 'edit-mode', 'collab-role', 'model-unavailable', 'workflow-running', 'layer-publishing', 'properties-loading', 'properties-failed', 'id-space-exhausted', 'unbounded-read-only'] as const;
export type MutationDenialReason = typeof MUTATION_DENIAL_REASONS[number];

export function isMutationDenialReason(value: string): value is MutationDenialReason {
  return (MUTATION_DENIAL_REASONS as readonly string[]).includes(value);
}

export function mutationDenialKey(reason: MutationDenialReason) {
  switch (reason) {
    case 'switched-off': return 'mutationPermission.switchedOff' as const;
    case 'workflow-running': return 'mutationPermission.workflowRunning' as const;
    case 'layer-publishing': return 'mutationPermission.layerPublishing' as const;
    case 'edit-mode': return 'mutationPermission.editModeRequired' as const;
    case 'collab-role': return 'mutationPermission.roleRequired' as const;
    case 'model-unavailable': return 'mutationPermission.modelUnavailable' as const;
    case 'properties-loading': return 'mutationPermission.propertiesLoading' as const;
    case 'properties-failed': return 'mutationPermission.propertiesFailed' as const;
    case 'id-space-exhausted': return 'mutationPermission.idSpaceExhausted' as const;
    case 'unbounded-read-only': return 'mutationPermission.unboundedReadOnly' as const;
  }
}

// A layer publish recomposes the stack, a primary load that resets the scene and its pending edits.
// An edit made meanwhile is in no layer, so edits wait until the publish settles (#12340).
// The count survives the viewer store reset during recomposition.
let layerPublishes = 0;
const layerPublishListeners = new Set<() => void>();

export function isLayerPublishing(): boolean {
  return layerPublishes > 0;
}

export function subscribeLayerPublish(listener: () => void): () => void {
  layerPublishListeners.add(listener);
  return () => { layerPublishListeners.delete(listener); };
}

function notifyLayerPublishListeners(): void {
  for (const listener of layerPublishListeners) {
    try { listener(); } catch (error) { console.error('[layers] a publish lock listener failed', error); }
  }
}

export function beginLayerPublish(): () => void {
  layerPublishes++;
  notifyLayerPublishListeners();
  return () => {
    layerPublishes--;
    notifyLayerPublishListeners();
  };
}

/** History honours the temporary write locks even outside the Model workspace. */
export function transientMutationDenialReason(): 'workflow-running' | 'layer-publishing' | null {
  if (areWorkflowModelsReadLocked()) return 'workflow-running';
  return isLayerPublishing() ? 'layer-publishing' : null;
}

/** One policy for viewer authoring, including direct overlay clients and scripts (#5901). */
export function mutationPermission(
  state: MutationPermissionState,
  modelId?: string,
): { allowed: true } | { allowed: false; reason: MutationDenialReason } {
  return checkMutationPermission(state, modelId, true);
}

/** In-place data edits keep the current workspace; all write locks still apply. */
export function dataMutationPermission(state: MutationPermissionState, modelId?: string): ReturnType<typeof mutationPermission> {
  return checkMutationPermission(state, modelId, false);
}

function checkMutationPermission(
  state: MutationPermissionState,
  modelId: string | undefined,
  requiresEditMode: boolean,
): ReturnType<typeof mutationPermission> {
  // Host and workflow locks take precedence since enabling Edit mode cannot clear them.
  if (!isFeatureEnabled('edit.model')) return { allowed: false, reason: 'switched-off' };
  const transientDenial = transientMutationDenialReason();
  if (transientDenial) return { allowed: false, reason: transientDenial };
  // Read-only unbounded streaming locks the whole session and takes precedence over edit-mode.
  if (hasUnboundedStreamingModel(state.models)) {
    return { allowed: false, reason: 'unbounded-read-only' };
  }
  if (requiresEditMode && !state.editEnabled) return { allowed: false, reason: 'edit-mode' };
  if (!state.canCollabEdit()) return { allowed: false, reason: 'collab-role' };
  // A server-loaded model gets its data model after registration, and the id range it owns grows
  // then (`extendModel`). An id authored before that would collide with a hydrated entity, so no
  // overlay id is allocated until the properties are in.
  const properties = modelId === undefined ? undefined : state.serverPropertiesRuns?.get(modelId)?.kind;
  if (properties === 'running') return { allowed: false, reason: 'properties-loading' };
  if (properties === 'failed') return { allowed: false, reason: 'properties-failed' };
  if (modelId !== undefined) {
    const model = getModelForRef(state, modelId);
    if (!model?.ifcDataStore) return { allowed: false, reason: 'model-unavailable' };
    // While a file loads, its first store has the elements without their sets. A set edited then would count as
    // new and replace the one of the file, in the export too. After a failed load that store stays (#14735).
    if (model.ifcDataStore.relationshipsPending) {
      return { allowed: false, reason: state.models.get(modelId)?.loadState === 'error' ? 'properties-failed' : 'properties-loading' };
    }
    if (state.models.get(modelId)?.hasOverlayCapacity === false) {
      return { allowed: false, reason: 'id-space-exhausted' };
    }
  }
  return { allowed: true };
}

export function canMutateData(state: MutationPermissionState, modelId?: string): boolean {
  return dataMutationPermission(state, modelId).allowed;
}

export function canMutate(state: MutationPermissionState, modelId?: string): boolean {
  return mutationPermission(state, modelId).allowed;
}

/** A batch is writable only when every target model is writable. */
export function mutationPermissionForModels(state: MutationPermissionState, modelIds: Iterable<string>) {
  return permissionForModels(state, modelIds, mutationPermission);
}

export function dataMutationPermissionForModels(state: MutationPermissionState, modelIds: Iterable<string>) {
  return permissionForModels(state, modelIds, dataMutationPermission);
}

function permissionForModels(
  state: MutationPermissionState,
  modelIds: Iterable<string>,
  check: typeof mutationPermission,
) {
  let hasTarget = false;
  for (const modelId of modelIds) {
    if (!modelId) return { allowed: false, reason: 'model-unavailable' } as const;
    hasTarget = true;
    const permission = check(state, modelId);
    if (!permission.allowed) return permission;
  }
  return hasTarget ? { allowed: true } as const : { allowed: false, reason: 'model-unavailable' } as const;
}

export function mutationDenialMessage(reason: MutationDenialReason): string {
  switch (reason) {
    case 'switched-off': return 'Editing is not available in this viewer';
    case 'workflow-running': return 'Wait for the workflow check or PDF capture to finish, or cancel the workflow';
    case 'layer-publishing': return 'Wait for the layer to finish publishing';
    case 'edit-mode': return 'Turn on Edit mode before changing a model';
    case 'collab-role': return 'Editing is disabled for your role in this shared session';
    case 'model-unavailable': return 'This model has no editable IFC data';
    case 'properties-loading': return 'The model\'s properties are still loading';
    case 'properties-failed': return 'The model\'s properties could not be loaded, so it cannot be edited';
    case 'id-space-exhausted': return 'This model does not have enough safe entity IDs for edits in this session';
    case 'unbounded-read-only': return 'This model is open in read-only streaming mode and cannot be edited';
  }
}

/** The same denial as data: English for scripts and logs, a catalogue key for the interface (#14777). */
export function mutationRefusal(state: MutationPermissionState, modelId?: string): Refusal | null {
  const permission = mutationPermission(state, modelId);
  return permission.allowed ? null : denialRefusal(permission.reason);
}

export function denialRefusal(reason: MutationDenialReason): Refusal {
  return { reason: mutationDenialMessage(reason), message: { labelKey: mutationDenialKey(reason) } };
}

/** The catalogue key of the denial: a stable value for a store selector, resolved on render. */
export function mutationDenialLabel(state: MutationPermissionState, modelId?: string) {
  const permission = mutationPermission(state, modelId);
  return permission.allowed ? null : mutationDenialKey(permission.reason);
}

/** An action found no editable data behind a model the permission check let through. */
export function modelUnavailable(modelId: string): Refusal {
  return { reason: `No model loaded for id "${modelId}"`, message: { labelKey: mutationDenialKey('model-unavailable') } };
}

export function mutationDenial(state: MutationPermissionState, modelId?: string): string | null {
  const permission = mutationPermission(state, modelId);
  return permission.allowed ? null : mutationDenialMessage(permission.reason);
}
