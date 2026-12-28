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

/**
 * One added model, from its registration on. The model may be closed while others are read, and another one opened
 * under the same id: that one was not added here, so it is neither shown nor removed nor reported here.
 */
export interface AddedModel {
  readonly id: string;
  /** Whether the model registered by this add is still the one open under its id. */
  readonly open: boolean;
  /** Aborts when it is not any more, or when the add is over. */
  readonly ended: AbortSignal;
}
interface Registration extends AddedModel {
  open: boolean;
  /** Kept out of sight until {@link convergeAfterAdd} has settled the shared frame. */
  hidden: boolean;
  /** Ends the watch for the model being closed, and aborts `ended`. */
  end: () => void;
}
const registrations = new Map<string, Registration>();

function lost(registration: Registration): void {
  registration.open = false;
  if (registrations.get(registration.id) === registration) registrations.delete(registration.id);
  registration.end();
}

/** Call in the same tick as the model's registration, so it is never drawn beside a model still to be moved. */
export function hideUntilConverged(modelId: string): AddedModel {
  const earlier = registrations.get(modelId);
  if (earlier) lost(earlier); // this load took its place
  const { models, setModelVisibility } = useViewerStore.getState();
  const ending = new AbortController();
  const unwatch = useViewerStore.subscribe((state) => { if (!state.models.has(modelId)) lost(registration); });
  const registration: Registration = { id: modelId, open: models.has(modelId), hidden: false, ended: ending.signal,
    end: () => { unwatch(); ending.abort(); } };
  registrations.set(modelId, registration);
  if (models.get(modelId)?.visible === true && storedModelsToConverge().length > 0) {
    registration.hidden = true;
    setModelVisibility(modelId, false);
  }
  return registration;
}

/** Show an added model again that {@link hideUntilConverged} hid. */
function show({ id }: AddedModel): void {
  const registration = registrations.get(id);
  if (!registration?.hidden) return;
  registration.hidden = false;
  useViewerStore.getState().setModelVisibility(id, true);
}

/** The add is over, whatever became of it: show its model if it is still hidden, and stop watching it. */
export function endAdd(added: AddedModel | undefined): void {
  const registration = added && registrations.get(added.id);
  if (!registration || registration !== added) return;
  show(registration);
  lost(registration);
}

/**
 * Converge the federation after `added` settled. False when that model is not open afterwards: it was closed
 * meanwhile, or taken out again because a reopened model could not be moved, which the user and `onRefused` are told.
 */
export async function convergeAfterAdd(added: AddedModel, onRefused?: (message: string) => void): Promise<boolean> {
  for (;;) {
    const stored = storedModelsToConverge();
    if (stored.length === 0) {
      convergeFederationRtcFrame();
      if (added.open) show(added);
      return added.open;
    }
    const ids = stored.map((model) => model.id);
    try {
      await withStoredModelsInMemory(useViewerStore, { modelIds: ids, rewrites: ids, guard: { signal: added.ended }, commit: () => {
        convergeFederationRtcFrame();
        if (added.open) show(added);
      } });
    } catch (error) {
      if (!added.open) { // nothing has to be read for it any more; what is open now is up to those who opened it
        if (storedModelsToConverge().length === 0) convergeFederationRtcFrame();
        return false;
      }
      // The reopened model was closed: whatever is left converges without it.
      if (error instanceof StoredModelChangeRefused && error.reason === 'closed') continue;
      // Another add may have been taken out for the same reason, and with it the frame that asked for the move.
      if (storedModelsToConverge().length === 0) continue;
      const name = useViewerStore.getState().models.get(added.id)?.name ?? '';
      removeFederatedModel(added.id);
      const message = t('modelLoad.addedModelRemoved', { added: name, reason: error instanceof Error ? error.message : String(error) });
      toast.error(message);
      onRefused?.(message);
      return false;
    }
  }
}

/**
 * Bring every reopened model that a re-align may move into memory; the anchor defines the frame and stays as it is.
 * Nothing when there is none to read, otherwise whether they all came in; the user is told when not. Once `signal`
 * aborts, or when `wanted` says no although they are there, nothing is taken into memory and nobody is told.
 */
export function bringInStoredModelsToRealign(anchorModelId: string | undefined, signal?: AbortSignal, wanted = () => true): Promise<'read' | 'refused' | 'not wanted'> | undefined {
  const ids = anchorModelId === undefined ? [] : [...useViewerStore.getState().models.values()]
    .filter((model) => model.id !== anchorModelId && keepsFlatMeshesStored(model)).map((model) => model.id);
  if (ids.length === 0) return undefined;
  const notWanted = new DOMException('The re-alignment is not wanted any more', 'AbortError');
  const commit = (write: () => void) => { if (!wanted()) throw notWanted; write(); };
  return Promise.resolve(withStoredModelsInMemory(useViewerStore, { modelIds: ids, rewrites: ids, commit() {}, guard: { signal, commit } }))
    .then(() => 'read' as const, (error: unknown) => {
      if (signal?.aborted || error === notWanted) return 'not wanted';
      toast.error(error instanceof Error ? error.message : String(error));
      return 'refused';
    });
}
