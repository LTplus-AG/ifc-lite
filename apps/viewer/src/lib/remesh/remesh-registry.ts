/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which elements an undo batch re-shapes, so undo and redo re-mesh them
 * (#6232 WP1).
 *
 * A committed edit that changes geometry records its batch id here; undo or
 * redo of that batch (`replayHistory`) re-requests the same re-mesh once the
 * view is restored. Per store, keyed by the store's `get`, the same way
 * `mutation-inverse-registry.ts` keeps its viewer-only history metadata out
 * of the published mutation types. Bounded: the oldest entries go first, and
 * an entry for a batch that is no longer on any stack is simply never read.
 */

import type { ViewerState } from '@/store';
import { completeRoomGeometry } from '@/store/slices/roomElementGeometry';
import { requestRemesh, type EditCause } from './remesh-service';

type Get = () => ViewerState;
interface ReplayOptions {
  movedIds?: readonly number[];
  afterReplay?: () => void;
  onAfterReplayError?: (error: unknown) => void;
}
interface Entry extends Omit<ReplayOptions, 'afterReplay'> {
  modelId: string;
  expressIds: readonly number[];
  cause: EditCause;
  afterReplay?: readonly (() => void)[];
}

/** Past this many remembered batches, the oldest is forgotten. */
const MAX_ENTRIES = 1_000;
const byStore = new WeakMap<Get, Map<string, Entry>>();

function entries(get: Get): Map<string, Entry> {
  let map = byStore.get(get);
  if (!map) byStore.set(get, (map = new Map()));
  return map;
}

/** Remember that `batchId` re-shaped `expressIds` (model-local) of `modelId`. */
export function rememberRemesh(get: Get, batchId: string, modelId: string, expressIds: readonly number[], cause: EditCause, options: ReplayOptions = {}): void {
  const map = entries(get);
  const previous = map.get(batchId);
  map.delete(batchId);
  const retained = previous?.modelId === modelId ? previous : undefined;
  map.set(batchId, { modelId, expressIds: retained
    ? [...new Set([...retained.expressIds, ...expressIds])] : [...expressIds], cause,
    movedIds: options.movedIds ? [...new Set([...(retained?.movedIds ?? []), ...options.movedIds])] : retained?.movedIds,
    afterReplay: options.afterReplay ? [...(retained?.afterReplay ?? []), options.afterReplay] : retained?.afterReplay,
    onAfterReplayError: options.onAfterReplayError ?? retained?.onAfterReplayError });
  if (map.size > MAX_ENTRIES) map.delete(map.keys().next().value!);
}

/** The model was built again: the elements noted for `batchId` have other numbers now, and its replay moves what is drawn. */
export function forgetRemesh(get: Get, batchId: string): void {
  entries(get).delete(batchId);
}

/** Re-mesh; what a model rebuilt from a shared room refuses is drawn from its IFC records (#14903). */
async function remeshOrDraw(get: Get, modelId: string, expressIds: readonly number[], cause: EditCause, movedIds?: readonly number[]): Promise<void> {
  const outcome = await requestRemesh(get, modelId, expressIds, cause, movedIds);
  if (outcome.status !== 'refused') return;
  try { completeRoomGeometry(get, modelId, expressIds); }
  catch (error) { console.error('[remesh] the shapes of a room model could not be drawn from its records', error); }
}

/**
 * Record a just-committed geometry edit and re-mesh it now: the one call an
 * authoring action makes after writing its batch. A null batch (nothing was
 * written) re-meshes nothing.
 */
export function remeshAfterCommit(
  get: Get, modelId: string, batchId: string | null, expressIds: readonly number[], cause: EditCause, movedIds?: readonly number[],
): void {
  if (batchId === null) return;
  rememberRemesh(get, batchId, modelId, expressIds, cause, { movedIds });
  void remeshOrDraw(get, modelId, expressIds, cause, movedIds);
}

/** Re-mesh what `batchId` re-shaped, after undo or redo restored its view. */
export function remeshForBatch(get: Get, modelId: string, batchId: string | undefined): void {
  const entry = batchId === undefined ? undefined : entries(get).get(batchId);
  if (!entry || entry.modelId !== modelId) return;
  for (const effect of entry.afterReplay ?? []) {
    try { effect(); }
    catch (error) {
      console.warn('[remesh] after-replay collaboration publication failed; continuing with local remesh', error);
      entry.onAfterReplayError?.(error);
    }
  }
  void remeshOrDraw(get, entry.modelId, entry.expressIds, entry.cause, entry.movedIds);
}
