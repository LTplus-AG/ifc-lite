/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Moves and turns by others of elements whose shapes are only in the browser's stored copy (#15335).
 *
 * A reopened model keeps its ordinary shapes out of memory. A move of such an element finds nothing to write, neither in
 * the picture nor in the edits that make the exported file. So the shapes are read first, and until they are there
 * nothing is noted as done. Then each element is taken from the room as the room has it by then, which also holds when
 * someone took a move back meanwhile. It does not matter who had the shapes read.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { toast } from '@/components/ui/toast-store';
import { resolve as t } from '@/i18n/registry';
import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes';
import { StoredModelChangeRefused, withStoredModelsInMemory } from '@/lib/geometry-backing/stored-model-residency';
import { opfsPlacementRefusal } from '@/lib/model-placement/opfs-edit-admission';
import { placementGraph } from '@/lib/model-placement/placement-dependents';
import { sameOpening } from '@/lib/same-opening';
import type { FederatedModel, ViewerState } from '@/store/index.js';
import { peekViewerStore, type ViewerStoreApi } from '@/store/viewerStoreHandle';
import { roomMutationViewFor } from './room-model-target';
import type { CollabAttempt } from './session-attempt';

/** Takes what the room holds of one element. `read` is false when the shapes did not come in. */
type Take = (read: boolean) => void;

interface Waiting {
  model: FederatedModel;
  takes: Map<number, Take>;
  /** A read was asked for and is not to be asked for again: it is under way, or was cancelled or failed. */
  asked: boolean;
  /** The last read was cancelled or failed for good. */
  refused: boolean;
  ended: AbortController;
}

/** What waits in each room session, by model id. */
const waiting = new WeakMap<CollabAttempt, Map<string, Waiting>>();

const onlyStored = ({ models }: ViewerState, modelId: string, entityId: number): boolean => opfsPlacementRefusal(models, modelId, entityId) !== null;

/** Whether the shape of the element, or of one that goes along with it, is only in the model's stored copy. */
export function movesStoredShapes(state: ViewerState, modelId: string, store: IfcDataStore, entityId: number): boolean {
  const model = state.models.get(modelId);
  if (!model || !keepsFlatMeshesStored(model)) return false;
  if (onlyStored(state, modelId, entityId)) return true;
  const carried = placementGraph(store, roomMutationViewFor(state, modelId) ?? null).dependents([entityId]);
  return [...carried].some((id) => onlyStored(state, modelId, id));
}

const sayMissing = ({ name }: FederatedModel) => { toast.error(t('modelLoad.storedMovesMissing', { model: name })); };

/**
 * Read the shapes of the model, then `take` the element. Until then a later call for the same element replaces this one.
 * After a refused read only elements that are stored themselves still wait. The others are taken at once, without the stored
 * shapes that go along: nothing else would take them any more.
 */
export function takeOnceRead(attempt: CollabAttempt, modelId: string, entityId: number, take: Take): void {
  const api = peekViewerStore(), model = api?.getState().models.get(modelId);
  if (!api || !model) return;
  let models = waiting.get(attempt);
  if (!models) {
    const started = models = new Map<string, Waiting>();
    waiting.set(attempt, started);
    attempt.onRetire(() => {
      // Nobody takes these any more: the room's document goes with the session.
      for (const entry of started.values()) {
        entry.ended.abort();
        if (entry.takes.size > 0) sayMissing(entry.model);
      }
    });
  }
  let entry = models.get(modelId);
  if (!entry || !sameOpening(entry.model, model)) {
    entry?.ended.abort();
    entry = watch(api, models, model);
  }
  if (entry.refused && !onlyStored(api.getState(), modelId, entityId)) {
    take(false);
    return;
  }
  entry.takes.set(entityId, take);
  ask(api, entry);
}

/** Take everything that waits for `model` at the moment its shapes are in memory, and forget it when the model is closed. */
function watch(api: ViewerStoreApi, models: Map<string, Waiting>, model: FederatedModel): Waiting {
  const entry: Waiting = { model, takes: new Map(), asked: false, refused: false, ended: new AbortController() };
  const unsubscribe = api.subscribe(({ models: open }) => {
    const now = open.get(model.id), same = sameOpening(model, now);
    if (same && now && keepsFlatMeshesStored(now)) return;
    entry.ended.abort();
    if (same) for (const take of entry.takes.values()) take(true);
  });
  entry.ended.signal.addEventListener('abort', () => {
    unsubscribe();
    if (models.get(model.id) === entry) models.delete(model.id);
  }, { once: true });
  models.set(model.id, entry);
  return entry;
}

function ask(api: ViewerStoreApi, entry: Waiting): void {
  if (entry.asked) return;
  entry.asked = true;
  const { model: { id }, ended: { signal } } = entry;
  void Promise.resolve(withStoredModelsInMemory(api, { modelIds: [id], rewrites: [id], commit() {}, guard: { signal } })).catch((error: unknown) => {
    if (signal.aborted) return; // taken, closed or left meanwhile
    // Memory can be free again by the next move. A read that was cancelled or failed is not started again by others' moves.
    entry.refused = !(error instanceof StoredModelChangeRefused && error.reason === 'memory');
    entry.asked = entry.refused;
    // An element without a stored shape of its own still goes into the file, and moves what is in memory.
    for (const [entityId, take] of entry.takes) {
      if (onlyStored(api.getState(), id, entityId)) continue;
      entry.takes.delete(entityId);
      take(false);
    }
    sayMissing(entry.model);
  });
}
