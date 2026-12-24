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

import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { applyFederationOffsetToMesh } from '@/hooks/ingest/federationOffset';
import { resolve as t } from '@/i18n/registry';
import { meshGeometryCounts } from '@/lib/released-mesh-provenance';
import { sameOpening } from '@/lib/same-opening';
import { deleteOpfsAnalysisBacking, getOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import type { FederatedModel, ViewerState } from '@/store';
import {
  assertModelShapesComplete, keepsFlatMeshesStored, ModelShapesUnreadableError, readStoredFlatMeshes, sortStoredFlatMeshes,
} from './stored-flat-meshes';
import { showStoredRead } from './stored-read-notice';

/** The viewer store, as a slice gets it: this module is part of the store's own import graph. */
export interface ViewerStoreAccess {
  getState(): ViewerState;
  setState(partial: Partial<ViewerState>): void;
  subscribe(listener: () => void): () => void;
}

/** A change was refused after a wait. The message is for the user and may name a model: never send it to telemetry. */
export class StoredModelChangeRefused extends Error {
  constructor(message: string, readonly reason: 'cancelled' | 'closed' | 'unreadable' | 'moved', options?: ErrorOptions) {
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
  /** Throws when the change would be refused now. Asked before the model changes in any way. */
  check?: () => void;
  commit: () => void;
  guard?: CommitGuard;
}

interface SharedRead {
  controller: AbortController;
  meshes?: MeshData[];
  error?: Error;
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
  if (!stored && !waiting.some((other) => ids.some((id) => other.models.has(id)))) return carryOut(change, change.commit);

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
const reasonOf = (signal: AbortSignal | undefined): Error => signal?.reason instanceof Error ? signal.reason : new DOMException('Withdrawn', 'AbortError');

function leave(change: WaitingChange): void {
  if (!waiting.includes(change)) return;
  waiting.splice(waiting.indexOf(change), 1);
  change.unwatch();
}

/**
 * Settles when no change to one of `modelIds` (all by default) waits for shapes: a reader that starts then sees those
 * models as they will be. Rejects with the reason of `signal` as soon as that aborts; the changes themselves go on.
 * Nothing when none waits now, so a reader of ordinary models starts in the same tick as ever.
 */
export function storedModelChangesSettled(modelIds?: ReadonlySet<string>, signal?: AbortSignal): Promise<void> | undefined {
  const pending = () => waiting.some((change) => !modelIds || [...change.models.keys()].some((id) => modelIds.has(id)));
  if (!pending()) return undefined;
  return new Promise<void>((resolve, reject) => {
    const end = (settle: () => void) => { onRound.delete(look); signal?.removeEventListener('abort', cancel); settle(); };
    const cancel = () => end(() => reject(reasonOf(signal)));
    const look = () => { if (!pending()) end(resolve); };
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
    if (waiting.some((change) => [...change.models.values()].some((model) => model.ifcDataStore === store))) continue;
    reads.delete(store);
    read.controller.abort(new DOMException('No change waits for these shapes any more', 'AbortError'));
  }
  for (const look of [...onRound]) look();
}

/** Refuse `next` when one of its models was closed, or closed and opened again, since it was asked for. */
function refuseClosed(next: WaitingChange): boolean {
  const { models } = next.api.getState();
  for (const [id, then] of next.models) {
    const now = models.get(id);
    // The stored shapes belong to one store; any other model may get its properties while this waits.
    if (sameOpening(then, now) && (!keepsFlatMeshesStored(then) || now?.ifcDataStore === then.ifcDataStore)) continue;
    leave(next);
    next.reject(refused('storedClosed', then.name));
    return true;
  }
  return false;
}

/** Whether `next`, whose models are all still open, is done with: committed, or refused. */
function settle(next: WaitingChange): boolean {
  try {
    const state = next.api.getState();
    const stored = next.rewrites.map((id) => state.models.get(id)).filter((model) => model !== undefined).filter(keepsFlatMeshesStored);
    const ready = stored.map((model) => ({ model, read: readOf(model) }));
    for (const { read } of ready) if (read.error) throw read.error;
    if (ready.some(({ read }) => !read.meshes)) return false;

    // From here to the end of `commit` nothing may wait: the shapes and the change appear together.
    next.change.check?.();
    leave(next);
    carryOut(next.change, () => {
      if (ready.length > 0) publish(next.api, ready.map(({ model, read }) => ({ model, meshes: read.meshes ?? [] })));
      next.change.commit();
    });
    next.resolve();
  } catch (error) {
    leave(next);
    next.reject(error instanceof ModelShapesUnreadableError
      ? new StoredModelChangeRefused(t('modelLoad.storedUnreadable', { model: error.modelName }), 'unreadable', { cause: error })
      : error instanceof Error ? error : new Error(String(error)));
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
    if (error !== undefined) read.error = signal.aborted ? signal.reason : error instanceof Error ? error : new Error(String(error));
    commitReady();
  };
  void readStoredFlatMeshes(model, { signal, onProgress: notice.progress }).then((meshes) => {
    signal.throwIfAborted();
    read.meshes = meshes ?? [];
  }).then(() => finish(), finish);
  return read;
}

/** Make the read shapes the models' own, in one store update. Throws, before anything changed, when a model's shapes are not all there. */
function publish(api: ViewerStoreAccess, arrivals: readonly { model: FederatedModel; meshes: readonly MeshData[] }[]): void {
  const state = api.getState();
  const taken = arrivals.map(({ model, meshes }) => {
    const { geometryResult: before, ifcDataStore: store } = model;
    if (!before || !store) throw new ModelShapesUnreadableError(model);
    const sorted = sortStoredFlatMeshes(state, model.id, meshes, before.meshes);
    const flat = [...sorted.current.map((mesh) => ({ expressId: state.toGlobalId(model.id, mesh.expressId) })), ...before.meshes];
    assertModelShapesComplete(state, model, flat, flat.length);
    return { model, before, store, sorted };
  });

  const models = new Map(state.models);
  const removedMeshes = new Map(state.removedMeshes);
  let active: GeometryResult | null = null;
  for (const { model, before, store, sorted } of taken) {
    const measured = new Map([...getOpfsAnalysisBacking(store)?.flatEvidence ?? []].map((row) => [row.expressId, row]));
    for (const mesh of [...sorted.current, ...sorted.deleted]) {
      // The stored geometry does not repeat what was measured per element; it is kept beside it.
      const row = measured.get(mesh.expressId);
      if (row?.geometryHash !== undefined) mesh.geometryHash ??= row.geometryHash;
      if (row?.geometryAabb) mesh.geometryAabb ??= row.geometryAabb;
      if (row?.geometryVolume !== undefined) mesh.geometryVolume ??= row.geometryVolume;
    }
    // Undoing a deletion brings the element's own shape back, as for a model that had it in memory all along.
    const deleted = new Map<string, MeshData[]>();
    for (const mesh of sorted.deleted) {
      const key = `${model.id}:${mesh.expressId}`;
      if (state.removedMeshes.has(key)) continue;
      deleted.set(key, [...deleted.get(key) ?? [], mesh]);
    }
    for (const [key, meshes] of deleted) removedMeshes.set(key, { meshes });
    let { totalTriangles, totalVertices } = before;
    for (const mesh of [...sorted.replaced, ...sorted.deleted]) {
      const counts = meshGeometryCounts(mesh);
      totalTriangles -= counts.triangles;
      totalVertices -= counts.vertices;
    }
    for (const mesh of [...sorted.current, ...sorted.deleted]) applyFederationOffsetToMesh(mesh, model.idOffset ?? 0);
    const geometryResult: GeometryResult = { ...before, meshes: sorted.current.concat(before.meshes), totalTriangles, totalVertices };
    models.set(model.id, { ...model, geometryResult });
    if (state.activeModelId === model.id || state.geometryResult === before) active = geometryResult;
    reads.delete(store);
    deleteOpfsAnalysisBacking(store); // before the update: whoever it wakes sees an ordinary model
  }
  api.setState({
    models, removedMeshes, ...(active ? { geometryResult: active } : {}),
    geometryUpdateTick: state.geometryUpdateTick + 1, geometryContentVersion: state.geometryContentVersion + 1,
  });
}
