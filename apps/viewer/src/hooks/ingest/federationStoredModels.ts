/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bringing a federation onto one frame when a model in it was reopened from its stored copy (#14787).
 *
 * Such a model has no flat meshes in memory, so a move onto the shared frame has nothing to move. Its shapes are
 * read first; the model that was just added stays hidden meanwhile, because beside the unmoved one it would stand
 * in a wrong place. If the shapes cannot be read, the added model is taken out again: the scene the user had stays
 * as it was, instead of two models that do not belong together.
 */

import { toast } from '@/components/ui/toast';
import { resolve as t } from '@/i18n/registry';
import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes';
import { StoredModelChangeRefused, withStoredModelsInMemory } from '@/lib/geometry-backing/stored-model-residency';
import { useViewerStore } from '../../store/index.js';
import { removeFederatedModel } from './federationRemove.js';
import { convergeFederationRtcFrame, storedModelsToConverge } from './federationRtcRebase.js';

/** Added models kept out of sight until {@link convergeAfterAdd} has settled the shared frame. */
const hiddenUntilConverged = new Set<string>();

/** Call in the same tick as the model's registration, so it is never drawn beside a model still to be moved. */
export function hideUntilConverged(modelId: string): void {
  const { models, setModelVisibility } = useViewerStore.getState();
  if (models.get(modelId)?.visible !== true || storedModelsToConverge().length === 0) return;
  hiddenUntilConverged.add(modelId);
  setModelVisibility(modelId, false);
}

/** Show an added model again that {@link hideUntilConverged} hid, whatever became of its load. */
export function showConverged(modelId: string): void {
  if (hiddenUntilConverged.delete(modelId) && useViewerStore.getState().models.has(modelId)) useViewerStore.getState().setModelVisibility(modelId, true);
}

/**
 * Converge the federation after `addedId` settled. False when that model is not open afterwards: it was closed
 * meanwhile, or taken out again because a reopened model could not be moved, which the user and `onRefused` are told.
 */
export async function convergeAfterAdd(addedId: string, onRefused?: (message: string) => void): Promise<boolean> {
  for (;;) {
    const stored = storedModelsToConverge();
    if (stored.length === 0) {
      convergeFederationRtcFrame();
      showConverged(addedId);
      return useViewerStore.getState().models.has(addedId);
    }
    const ids = stored.map((model) => model.id);
    try {
      await withStoredModelsInMemory(useViewerStore, { modelIds: ids, rewrites: ids, commit: () => {
        convergeFederationRtcFrame();
        showConverged(addedId);
      } });
    } catch (error) {
      // The reopened model was closed, or this one was: whatever is left converges without it.
      if (error instanceof StoredModelChangeRefused && error.reason === 'closed') continue;
      const added = useViewerStore.getState().models.get(addedId);
      // Another add may have been taken out for the same reason, and with it the frame that asked for the move.
      if (!added || storedModelsToConverge().length === 0) continue;
      hiddenUntilConverged.delete(addedId);
      removeFederatedModel(addedId);
      const message = t('modelLoad.addedModelRemoved', { added: added.name, reason: error instanceof Error ? error.message : String(error) });
      toast.error(message);
      onRefused?.(message);
      return false;
    }
  }
}

/**
 * Bring every reopened model that a re-align may move into memory; the anchor defines the frame and stays as it is.
 * Nothing when there is none to read, otherwise whether they all came in; the user is told when not.
 */
export function bringInStoredModelsToRealign(anchorModelId: string | undefined): Promise<boolean> | undefined {
  const ids = anchorModelId === undefined ? [] : [...useViewerStore.getState().models.values()]
    .filter((model) => model.id !== anchorModelId && keepsFlatMeshesStored(model)).map((model) => model.id);
  if (ids.length === 0) return undefined;
  return Promise.resolve(withStoredModelsInMemory(useViewerStore, { modelIds: ids, rewrites: ids, commit() {} }))
    .then(() => true, (error: unknown) => {
      toast.error(error instanceof Error ? error.message : String(error));
      return false;
    });
}
