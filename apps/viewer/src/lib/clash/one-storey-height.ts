/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve as t } from '@/i18n/registry';
import { captureFederationIdentity, federationIsCurrent } from '@/lib/federation/federation-identity';
import { storedModelChangesSettled } from '@/lib/geometry-backing/stored-model-residency';
import { useViewerStore, type ViewerState } from '@/store';
import { nextFrameOrTimeout } from '@/utils/frameWait';

/** Frames a move that is already recorded gets to reach the meshes. */
const DRAIN_FRAMES = 4;
const DRAIN_FRAME_WAIT_MS = 250;
/** How often one run reads the geometry before it gives up on storeys that keep moving; each read is a full one. */
const MAX_READS = 5;

/** A run that ended without a result although nobody cancelled it. The message is for the user. */
export class ClashRunInterruptedError extends Error {
  constructor(readonly why: 'storeysKeptMoving' | 'modelsChanged') {
    super(why === 'storeysKeptMoving' ? t('modelLoad.storeysKeptMoving') : t('modelLoad.modelsChanged'));
    this.name = 'ClashRunInterruptedError';
  }
}

type AppliedOffsets = ViewerState['appliedEntityLevelOffsets'];

/** Whether the storeys stand as before; of `only` that model, whose entry is written anew when another one moves. */
function sameOffsets(a: AppliedOffsets, b: AppliedOffsets, only?: string): boolean {
  if (a === b) return true;
  if (only === undefined) return false;
  const before = a.get(only)?.offsets, now = b.get(only)?.offsets;
  if (before === now) return true;
  if ((before?.size ?? 0) !== (now?.size ?? 0)) return false;
  for (const [id, y] of before ?? []) if (now?.get(id) !== y) return false;
  return true;
}

/** Whether a recorded move has yet to reach the meshes; with `only`, one of that model. */
function movesPending(state: ViewerState, only?: string): boolean {
  const pending = state.pendingMeshTranslations;
  if (!pending?.size || only === undefined) return Boolean(pending?.size);
  for (const id of pending.keys()) if (state.resolveGlobalIdInModel(only, id)) return true;
  return false;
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
 * The rules were resolved for the models as they are on entry, and may name the elements of one that is
 * gone. So a model that is replaced or removed ends the run at once, and no read starts after an edit, a
 * placement change or a model that was added: a ClashRunInterruptedError says so. It also ends a run whose
 * storeys moved during every one of `MAX_READS` reads. A model that is only added does not end a read that
 * is under way. `modelId` names the only model `read` takes elements from; without it, it reads them all.
 */
export async function atOneStoreyHeight<T>(signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>, modelId?: string): Promise<T> {
  // A turn or shift that waits for a reopened model's shapes comes first: during the run it would end it (#14787).
  const settling = storedModelChangesSettled(modelId === undefined ? undefined : new Set([modelId]), signal);
  if (settling) await settling;
  const { mutationVersion, modelPlacement: { revision }, models } = useViewerStore.getState();
  const readable = readableModels(models, modelId);
  const replaced = (now: ViewerState) => now.models !== models && !federationIsCurrent(readable, now.models);
  const changed = (now: ViewerState) => now.mutationVersion !== mutationVersion || now.modelPlacement.revision !== revision
    || replaced(now) || (now.models !== models && readableModels(now.models, modelId).size !== readable.size);
  for (let reads = 1; ; reads += 1) {
    // A mounted viewport moves the meshes a render after the offsets are recorded. Without one they stay pending.
    for (let i = 0; i < DRAIN_FRAMES && !signal.aborted && movesPending(useViewerStore.getState(), modelId); i += 1) {
      await nextFrameOrTimeout(DRAIN_FRAME_WAIT_MS);
    }
    signal.throwIfAborted();
    const start = useViewerStore.getState();
    if (changed(start)) throw new ClashRunInterruptedError('modelsChanged');
    const attempt = new AbortController();
    const abort = () => attempt.abort();
    signal.addEventListener('abort', abort, { once: true });
    const waiting = movesPending(start, modelId);
    let moved = false;
    const unsubscribe = useViewerStore.subscribe((now) => {
      if (replaced(now)) return abort();
      const drained = waiting && !movesPending(now, modelId);
      if (sameOffsets(start.appliedEntityLevelOffsets, now.appliedEntityLevelOffsets, modelId) && !drained) return;
      moved = true;
      abort();
    });
    try {
      const out = await read(attempt.signal);
      attempt.signal.throwIfAborted();
      return out;
    } catch (err) {
      if (signal.aborted) throw err;
      const now = useViewerStore.getState();
      if (replaced(now) || (moved && changed(now))) throw new ClashRunInterruptedError('modelsChanged');
      // Whatever a disturbed attempt failed with, it is not this run's answer.
      if (!moved) throw err;
      if (reads === MAX_READS) throw new ClashRunInterruptedError('storeysKeptMoving');
    } finally {
      unsubscribe();
      signal.removeEventListener('abort', abort);
    }
  }
}
