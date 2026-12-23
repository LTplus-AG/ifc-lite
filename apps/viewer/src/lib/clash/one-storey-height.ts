/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve as t } from '@/i18n/registry';
import { captureFederationIdentity, federationIsCurrent } from '@/lib/federation/federation-identity';
import { useViewerStore, type ViewerState } from '@/store';
import { nextFrameOrTimeout } from '@/utils/frameWait';

/** Frames a move that is already recorded gets to reach the meshes. */
const DRAIN_FRAMES = 4;
const DRAIN_FRAME_WAIT_MS = 250;
/** How often one run reads the geometry before it gives up on storeys that keep moving; each read is a full one. */
const MAX_READS = 5;

/** The storeys moved during every read of a run, so it has no result. The message is for the user. */
export class StoreysKeptMovingError extends Error {
  constructor() {
    super(t('modelLoad.storeysKeptMoving'));
    this.name = 'StoreysKeptMovingError';
  }
}

/** The models a run can take elements from, by what tells a replaced one apart. */
const readableModels = (models: ViewerState['models'], only?: string) =>
  captureFederationIdentity(new Map([...models].filter(([id, model]) => model.geometryResult && (only === undefined || id === only))));

/**
 * Run `read` so that everything it reads has one storey height (#14707).
 *
 * Exploded moves meshes in place, and a clash run reads them over many yields: boxes first, triangles
 * later. If the storeys move meanwhile, `read` is aborted and starts again, inside the same run, so the
 * findings are those of an undisturbed run. Every move installs a new offsets Map, so one that is undone
 * counts too. So does a move that was still pending when `read` started and reaches the meshes during it:
 * the offsets were recorded before. `read` must not publish: only its last, undisturbed attempt returns.
 *
 * Placement, an edit or the models that changed as well end the run with an AbortError: its rules were
 * resolved before that, and may name the elements of a model that is gone. Such a run must not start over
 * on the new state. `modelId` names the only model `read` takes elements from; without it, it reads them all.
 * Storeys that move during every one of `MAX_READS` reads end it with a StoreysKeptMovingError.
 */
export async function atOneStoreyHeight<T>(signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>, modelId?: string): Promise<T> {
  const { mutationVersion, modelPlacement: { revision }, models } = useViewerStore.getState();
  const readable = readableModels(models, modelId);
  const replaced = () => !federationIsCurrent(readable, useViewerStore.getState().models);
  const edited = () => {
    const now = useViewerStore.getState();
    return now.mutationVersion !== mutationVersion || now.modelPlacement.revision !== revision
      || replaced() || readableModels(now.models, modelId).size !== readable.size;
  };
  for (let reads = 1; ; reads += 1) {
    // A mounted viewport moves the meshes a render after the offsets are recorded. Without one they stay pending.
    for (let i = 0; i < DRAIN_FRAMES && !signal.aborted && useViewerStore.getState().pendingMeshTranslations?.size; i += 1) {
      await nextFrameOrTimeout(DRAIN_FRAME_WAIT_MS);
    }
    const start = useViewerStore.getState();
    const attempt = new AbortController();
    const abort = () => attempt.abort();
    if (signal.aborted || edited()) abort();
    signal.addEventListener('abort', abort, { once: true });
    let moved = false;
    const unsubscribe = useViewerStore.subscribe((now) => {
      const drained = start.pendingMeshTranslations?.size && !now.pendingMeshTranslations?.size;
      if (now.appliedEntityLevelOffsets === start.appliedEntityLevelOffsets && !drained) return;
      moved = true;
      abort();
    });
    try {
      const out = await read(attempt.signal);
      // A read can wait before it takes the models, and then holds the new one.
      if (replaced()) abort();
      attempt.signal.throwIfAborted();
      return out;
    } catch (err) {
      // Whatever a disturbed attempt failed with, it is not this run's answer.
      if (!moved || signal.aborted || edited()) throw err;
      if (reads === MAX_READS) throw new StoreysKeptMovingError();
    } finally {
      unsubscribe();
      signal.removeEventListener('abort', abort);
    }
  }
}
