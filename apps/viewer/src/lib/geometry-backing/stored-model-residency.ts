/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bringing a reopened model into memory at the moment it has to be turned or shifted (#14787).
 *
 * A model reopened from the browser's stored copy is drawn from stored graphics data and keeps no flat
 * meshes in memory (see `stored-flat-meshes.ts`). A heading and a move onto a shared frame are written
 * into the flat meshes, so on such a model they used to reach its instanced shapes alone, or nothing.
 * Here its shapes are read first. Until they are there nothing changes, neither on screen nor in the
 * model. Then, in one step without an await in between, the shapes become the model's own and the change
 * is committed: from that moment it is an ordinary model, and no reader needs to know that it was not.
 *
 * A read that fails or is cancelled, and a model closed meanwhile, refuse the change with a message; the
 * model stays whole in its old position. Changes to the same model are committed in the order they were
 * asked for, also when a later one would not need a read, so the last wanted heading is the one that stays.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { resolve as t } from '@/i18n/registry';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { sameOpening } from '@/lib/same-opening';
import { isOutOfMemory } from '@/services/opfs-cache/out-of-memory';
import type { FederatedModel, ViewerState } from '@/store';
import { holdStoredRead, isReadForHydration, prepareReadModels, type ReadModel, type StoredReadHold } from './hydrate-stored-model';
import { keepsFlatMeshesStored, ModelShapesChangedError, ModelShapesUnreadableError } from './stored-flat-meshes';
import { showStoredRead } from './stored-read-notice';
import { shapesProbablyFit } from './stored-read-memory';

/** The viewer store, as a slice gets it: this module is part of the store's own import graph. */
export interface ViewerStoreAccess {
  getState(): ViewerState;
  setState(partial: Partial<ViewerState>): void;
  subscribe(listener: () => void): () => void;
}

/** A change was refused after a wait. The message is for the user and may name a model: never send it to telemetry. */
export class StoredModelChangeRefused extends Error {
  constructor(message: string, readonly reason: 'cancelled' | 'closed' | 'unreadable' | 'memory' | 'moved', options?: ErrorOptions) {
    super(message, options);
    this.name = 'StoredModelChangeRefused';
  }
}

/** The hand a command keeps on a change it asked for, because much can happen until a reopened model's shapes are read. */
export interface CommitGuard {
  /** Withdraws the change while it waits: it is refused at once with the signal's reason. Others that wait for the same read keep it. */
  signal?: AbortSignal;
  /**
   * Carries out the commit: calls `write` once, or throws instead, and then nothing has changed. It runs directly
   * before the model changes, so this is the place to ask again what was checked when the command was given.
   */
  commit?: (write: () => void) => void;
}

export interface ModelChange {
  /** The models the change is about. Changes that share a model are committed in the order they were asked for. */
  modelIds: Iterable<string>;
  /** Those of them whose meshes the change rewrites, so they have to be in memory. */
  rewrites: Iterable<string>;
  /**
   * Throws when a change that has to wait would be refused now: asked before it starts to wait, and again right before it
   * is committed. Not asked when it is committed in the same call: the caller has just looked at that very state itself.
   */
  check?: () => void;
  commit: () => void;
  guard?: CommitGuard;
}

interface SharedRead {
  controller: AbortController;
  /** Held until no change needs it: others that want the shapes meanwhile get them from it, also once they are read. */
  hold?: StoredReadHold;
  result?: ReadModel;
}

interface WaitingChange {
  api: ViewerStoreAccess;
  /** Ends the watch for a model of this change being closed, and for its withdrawal. */
  unwatch: () => void;
  /** Every model of the change as it was when the change was asked for. */
  models: ReadonlyMap<string, FederatedModel>;
  rewrites: readonly string[];
  change: ModelChange;
  resolve: () => void;
  reject: (error: Error) => void;
}

const waiting: WaitingChange[] = [];
/** One read per reopened model, shared by every change that waits for it. */
const reads = new Map<IfcDataStore, SharedRead>();
/** Readers that wait, asked after every round whether they still have to. */
const onRound = new Set<() => void>();
/** A commit writes to the store, which can call back here: the round under way then goes on once more instead. */
let round: 'idle' | 'running' | 'again' = 'idle';

const refused = (key: 'storedCancelled' | 'storedClosed', model: string) =>
  new StoredModelChangeRefused(t(`modelLoad.${key}`, { model }), key === 'storedCancelled' ? 'cancelled' : 'closed');

/**
 * Commit `change` with the models it rewrites in memory. Models that are there already, which is every
 * model except a reopened one, are changed right away and nothing is returned; otherwise the returned
 * promise settles once the change is committed, or rejects with a {@link StoredModelChangeRefused}.
 */
export function withStoredModelsInMemory(api: ViewerStoreAccess, change: ModelChange): void | Promise<void> {
  const { models } = api.getState();
  const ids = [...new Set(change.modelIds)].filter((id) => models.has(id));
  const rewrites = [...new Set(change.rewrites)];
  const stored = rewrites.some((id) => { const model = models.get(id); return model && keepsFlatMeshesStored(model); });
  const signal = change.guard?.signal;
  signal?.throwIfAborted();
  if (!stored && !waiting.some((other) => ids.some((id) => other.models.has(id)))) return carryOut(change, () => commitWhole(api, change));

  change.check?.();
  return new Promise<void>((resolve, reject) => {
    const unsubscribe = api.subscribe(() => commitReady()); // a function of its own: the store keeps the same one only once
    const withdraw = () => { leave(entry); reject(reasonOf(signal)); commitReady(); };
    const entry: WaitingChange = {
      api, rewrites, change, resolve, reject, unwatch: () => { unsubscribe(); signal?.removeEventListener('abort', withdraw); },
      models: new Map([...ids, ...rewrites].flatMap((id) => { const model = models.get(id); return model ? [[id, model]] : []; })),
    };
    signal?.addEventListener('abort', withdraw, { once: true });
    waiting.push(entry);
    commitReady();
  });
}

const carryOut = ({ guard }: ModelChange, write: () => void) => guard?.commit ? guard.commit(write) : write();
/**
 * Commit `change`, or leave the store and the vertices as they were and throw. The commit can run out of memory after it
 * wrote to the store, while the vertices are turned; also for models that were in memory all along.
 */
function commitWhole(api: ViewerStoreAccess, change: ModelChange): void {
  const before = api.getState();
  try { modelRotationBaker.atomically(() => change.commit()); } catch (error) {
    const now = api.getState();
    if (now !== before) api.setState({ ...before, geometryUpdateTick: now.geometryUpdateTick + 1, geometryContentVersion: now.geometryContentVersion + 1 });
    throw error;
  }
}
const reasonOf = (signal: AbortSignal | undefined): Error => signal?.reason instanceof Error ? signal.reason : new DOMException('Withdrawn', 'AbortError');

function leave(change: WaitingChange): void {
  if (!waiting.includes(change)) return;
  waiting.splice(waiting.indexOf(change), 1);
  change.unwatch();
}

/**
 * Settles when no change to one of `modelIds` (all by default) waits for shapes: a reader that starts then sees those
 * models as they will be. Rejects with the reason of `signal` as soon as that aborts; the changes themselves go on.
 * Rejects with a {@link ModelShapesChangedError} when one of those models was closed or replaced meanwhile: what the
 * reader was asked for then is not there any more, and another model can have its id. It resolves to the same check, for
 * the reader to call when it takes the models: `(await settling)()`. Between the two, one can still be replaced.
 * Nothing when none waits now, so a reader of ordinary models starts in the same tick as ever.
 */
export function storedModelChangesSettled(modelIds?: ReadonlySet<string>, signal?: AbortSignal): Promise<() => void> | undefined {
  const pending = () => waiting.some((change) => !modelIds || [...change.models.keys()].some((id) => modelIds.has(id)));
  if (!pending()) return undefined;
  const { api } = waiting[0], asked = [...api.getState().models.values()].filter(({ id }) => !modelIds || modelIds.has(id));
  const assertOpen = () => {
    const { models } = api.getState(), gone = asked.find((model) => !sameOpening(model, models.get(model.id)));
    if (gone) throw new ModelShapesChangedError(gone);
  };
  return new Promise<() => void>((resolve, reject) => {
    const end = (settle: () => void) => { onRound.delete(look); signal?.removeEventListener('abort', cancel); settle(); };
    const cancel = () => end(() => reject(reasonOf(signal)));
    const look = () => {
      try { assertOpen(); } catch (error) { end(() => reject(error)); return; }
      if (!pending()) end(() => resolve(assertOpen));
    };
    if (signal?.aborted) { cancel(); return; }
    signal?.addEventListener('abort', cancel, { once: true });
    onRound.add(look);
  });
}

/** Commit or refuse, in order, everything that no longer has to wait; start the reads the rest needs, end the others. */
function commitReady(): void {
  if (round !== 'idle') { round = 'again'; return; }
  try {
    do {
      round = 'running';
      commitRound();
    } while (round === 'again' as typeof round);
  } finally { round = 'idle'; }
}

function commitRound(): void {
  for (let index = 0; index < waiting.length;) {
    const next = waiting[index];
    const blocked = waiting.slice(0, index).some((other) => [...next.models.keys()].some((id) => other.models.has(id)));
    // Closing is looked for behind an earlier entry too: the same file opened again would look like the closed model later.
    if (refuseClosed(next) || (!blocked && settle(next))) index = 0; // the queue changed: start over
    else index++;
  }
  for (const [store, read] of reads) {
    if (waiting.some((change) => needsRead(change, store))) continue;
    reads.delete(store);
    read.controller.abort(new DOMException('No change waits for these shapes any more', 'AbortError'));
    read.hold?.release();
  }
  for (const look of [...onRound]) look();
}

/** Whether `change` rewrites the reopened model of `store`, so that it waits for its shapes. A model it is only about is not read for it. */
function needsRead({ api, models, rewrites }: WaitingChange, store: IfcDataStore): boolean {
  const now = api.getState().models;
  return rewrites.some((id) => {
    const model = now.get(id);
    return model !== undefined && models.get(id)?.ifcDataStore === store && keepsFlatMeshesStored(model);
  });
}

/** What the user is told when the shapes of `model` did not come in. */
function asRefusal(error: unknown, model: string): Error {
  if (isOutOfMemory(error)) return new StoredModelChangeRefused(t('modelLoad.storedTooLarge', { model }), 'memory', { cause: error });
  if (error instanceof ModelShapesUnreadableError) return new StoredModelChangeRefused(t('modelLoad.storedUnreadable', { model: error.modelName }), 'unreadable', { cause: error });
  return error instanceof Error ? error : new Error(String(error));
}

/** Refuse `next` when one of its models was closed, or closed and opened again, since it was asked for. */
function refuseClosed(next: WaitingChange): boolean {
  const { models } = next.api.getState();
  for (const [id, then] of next.models) {
    if (sameOpening(then, models.get(id))) continue;
    leave(next);
    next.reject(refused('storedClosed', then.name));
    return true;
  }
  return false;
}

/** Whether `next`, whose models are all still open, is done with: committed, or refused. */
function settle(next: WaitingChange): boolean {
  let read = '', changed = false;
  try {
    const state = next.api.getState();
    const stored = next.rewrites.map((id) => state.models.get(id)).filter((model) => model !== undefined).filter(keepsFlatMeshesStored);
    // Without one the shapes came in meanwhile, and the change alone can still run out of memory.
    read = (stored.length > 0 ? stored : [...next.models.values()]).map((model) => model.name).join(', ');
    const missing = stored.filter((model) => model.ifcDataStore && !reads.has(model.ifcDataStore));
    if (missing.length > 0) {
      const reading = new Set([...stored, ...[...state.models.values()].filter(({ ifcDataStore }) => ifcDataStore && (reads.has(ifcDataStore) || isReadForHydration(ifcDataStore)))].map(({ id }) => id));
      if (!shapesProbablyFit(state.models.values(), reading)) throw new StoredModelChangeRefused(t('modelLoad.storedTooLarge', { model: read }), 'memory');
    }
    const running = stored.map(readOf);
    const ready = running.flatMap(({ result }) => result ?? []);
    if (ready.length < running.length) return false;

    // From here to the end of `commit` nothing may wait: the shapes and the change appear together.
    next.change.check?.();
    leave(next);
    carryOut(next.change, () => {
      const publish = ready.length > 0 ? prepareReadModels(ready, true) : undefined;
      changed = true;
      publish?.();
      try { commitWhole(next.api, next.change); } catch (error) {
        changed = false; // but for the shapes, which stay in memory
        throw error;
      }
    });
    next.resolve();
  } catch (error) {
    leave(next);
    // Once something changed, the model no longer "stays where it was".
    next.reject(changed ? error instanceof Error ? error : new Error(String(error)) : asRefusal(error, read));
  }
  return true;
}

/** The read of one reopened model: the one under way, or a new one. */
function readOf(model: FederatedModel): SharedRead {
  const store = model.ifcDataStore;
  if (!store) throw new ModelShapesUnreadableError(model);
  const running = reads.get(store);
  if (running) return running;
  const read: SharedRead = { controller: new AbortController() };
  reads.set(store, read);
  const notice = showStoredRead(model.name, () => read.controller.abort(refused('storedCancelled', model.name)));
  const { signal } = read.controller;
  const finish = (error?: unknown) => {
    if (error === undefined) notice.end('completed');
    else if (signal.aborted) notice.end('cancelled');
    else notice.end('failed', error instanceof Error ? error.message : String(error));
    if (reads.get(store) !== read) return; // nobody waits for it any more
    if (error !== undefined) {
      // Refused here and forgotten, also for changes further back: whoever asks from now on starts a read of its own.
      const refusal = signal.aborted && signal.reason instanceof Error ? signal.reason : asRefusal(error, model.name);
      const refusedNow = waiting.filter((change) => needsRead(change, store));
      reads.delete(store);
      read.hold?.release();
      for (const change of refusedNow) { leave(change); change.reject(refusal); }
    }
    commitReady();
  };
  read.hold = holdStoredRead(model, { signal, onProgress: notice.progress });
  void read.hold.result.then((result) => {
    signal.throwIfAborted();
    if (!result) throw new ModelShapesUnreadableError(model);
    read.result = result;
  }).then(() => finish(), finish);
  return read;
}
