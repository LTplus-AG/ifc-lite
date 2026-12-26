/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve as t } from '@/i18n/registry';
import { captureFederationIdentity, federationIsCurrent } from '@/lib/federation/federation-identity';
import { ShapesMovedError } from '@/lib/geometry-backing/shapes-moved';
import { ModelShapesChangedError, ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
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

/** Whether a run can go on with `now`: hiding, collapsing or renaming a model writes a new map, but moves no shape. */
export function sameShapes(start: ViewerState['models'], now: ViewerState['models']): boolean {
  return start === now || (sameModels(start, now) && [...start].every(([id, model]) => {
    const current = now.get(id)!;
    // The id range decides which shapes in the scene are the model's own.
    return current.geometryResult === model.geometryResult && current.maxExpressId === model.maxExpressId;
  }));
}

/** The same models with the same data. Their shapes may have been released or read back. */
function sameModels(start: ViewerState['models'], now: ViewerState['models']): boolean {
  return start === now || (start.size === now.size && [...start].every(([id, model]) => {
    const current = now.get(id);
    return current !== undefined && current.ifcDataStore === model.ifcDataStore && current.idOffset === model.idOffset;
  }));
}

/** For a reader that waited for stored shapes: an edit, a move or another model since `begun` may not fit the run's rules any more. */
export function assertUnchanged(begun: ViewerState, now: ViewerState): void {
  if (now.modelPlacement.revision !== begun.modelPlacement.revision || now.mutationVersion !== begun.mutationVersion
    || !sameModels(begun.models, now.models)) throw new ClashRunInterruptedError('modelsChanged');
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
 * The rules were resolved for the models in `since`, by default those on entry, and may name the elements
 * of one that is gone. So a model that is replaced or removed, whose id range changes, or that gets a new
 * shape for an element, ends the run at once, and no read starts after an edit, a placement change or a model
 * that was added: a ClashRunInterruptedError says so. It also ends a run whose storeys moved during every one
 * of `MAX_READS` reads. A model that is only added does not end a read that is under way. `modelId` names the
 * only model `read` takes elements from; without it, it reads them all.
 * A ModelShapesUnreadableError stands, whatever else changed, while the model it names is still there.
 */
export async function atOneStoreyHeight<T>(
  signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>, modelId?: string, since?: ViewerState,
): Promise<T> {
  // A turn or shift that waits for a reopened model's shapes comes first: during the run it would end it (#14787).
  const settling = storedModelChangesSettled(modelId === undefined ? undefined : new Set([modelId]), signal);
  if (settling) await settling.catch((error: unknown) => { throw error instanceof ModelShapesChangedError ? new ClashRunInterruptedError('modelsChanged') : error; });
  const { mutationVersion, modelPlacement: { revision }, models } = since ?? useViewerStore.getState();
  const readable = readableModels(models, modelId);
  // A grown id range counts as replaced: instances left out before are the model's own now.
  const replaced = (now: ViewerState) => now.models !== models && (!federationIsCurrent(readable, now.models)
    || [...readable.keys()].some((id) => now.models.get(id)!.maxExpressId !== models.get(id)!.maxExpressId));
  const changed = (now: ViewerState) => now.mutationVersion !== mutationVersion || now.modelPlacement.revision !== revision
    || replaced(now) || (now.models !== models && readableModels(now.models, modelId).size !== readable.size);
  // An edit made before the run can deliver its new shape during it (#14840). Only that queues a mesh edit; a release or new
  // colours do not. Reading again would not do: until the viewport swaps it, an old instance still stands beside the new mesh.
  const reshaped = (now: ViewerState, before: ViewerState) => now.pendingMeshEdits !== null && now.pendingMeshEdits !== before.pendingMeshEdits
    && [...readable.keys()].some((id) => now.models.get(id)?.geometryResult !== before.models.get(id)?.geometryResult);
  const unreadable = (err: unknown, now: ViewerState) => err instanceof ModelShapesUnreadableError && now.models.has(err.modelId)
    && federationIsCurrent(new Map([...readable].filter(([id]) => id === err.modelId)), now.models);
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
    let gone = false;
    let compared = start.appliedEntityLevelOffsets;
    const unsubscribe = useViewerStore.subscribe((now, before) => {
      if (replaced(now) || reshaped(now, before)) { gone = true; return abort(); }
      const drained = waiting && !movesPending(now, modelId);
      const still = sameOffsets(compared, now.appliedEntityLevelOffsets, modelId);
      // The same storeys in a new Map: the next change in the store need not compare them again.
      if (still) compared = now.appliedEntityLevelOffsets;
      if (still && !drained) return;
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
      moved ||= err instanceof ShapesMovedError; // the read back of released shapes saw it
      // A model that was taken away and put back ended the read all the same.
      if (gone || (moved && changed(now))) throw unreadable(err, now) ? err : new ClashRunInterruptedError('modelsChanged');
      // Whatever a disturbed attempt failed with, it is not this run's answer.
      if (!moved) throw err;
      if (reads === MAX_READS) throw new ClashRunInterruptedError('storeysKeptMoving');
    } finally {
      unsubscribe();
      signal.removeEventListener('abort', abort);
    }
  }
}
