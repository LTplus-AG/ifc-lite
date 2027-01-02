/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ModelShapesChangedError } from './stored-flat-meshes';

/**
 * The moment between drawing a stored scene and reading the rest of its copy (#14752). The model is on
 * screen, but the store has neither its data nor its geometry yet, so an operation started now would find no
 * shapes, or only the scene's instanced ones. It waits here for the read instead; that takes a fraction of a second.
 */

const reads = new Map<string, Promise<void>>();
let readRevision = 0;
const readListeners = new Set<() => void>();

function notifyReadChange(): void {
  readRevision += 1;
  for (const listener of readListeners) listener();
}

/** Subscribe to start/end transitions of in-flight stored-scene reads. */
export function subscribeStoredSceneRead(listener: () => void): () => void {
  readListeners.add(listener);
  return () => { readListeners.delete(listener); };
}

/** Monotonic revision bumped whenever a stored-scene read begins or settles. */
export function storedSceneReadRevision(): number {
  return readRevision;
}

/** Model ids currently waiting for a drawn stored scene to publish its data. */
export function pendingStoredSceneIds(): string[] {
  return [...reads.keys()];
}

/** Exact `(modelId, readPromise)` entries currently waiting to publish. */
export function pendingStoredSceneEntries(): Array<[string, Promise<void>]> {
  return [...reads.entries()];
}

/** Whether the model's data was published. If not, its scene was withdrawn, and the file may be loaded instead. */
type EndRead = (published: boolean) => void;

/** The stored scene of model `id` is drawn. Call the result when the reopen ends; only the first call counts. */
export function storedSceneDrawn({ id, name }: { id: string; name: string }): EndRead {
  let end!: EndRead;
  let settled = false;
  const read = new Promise<void>((resolve, reject) => { end = (published) => (published ? resolve() : reject(new ModelShapesChangedError({ id, name }))); });
  read.catch(() => { /* swallow-ok: whoever waits gets it from storedSceneRead */ });
  reads.set(id, read);
  notifyReadChange();
  return (published) => {
    if (settled) return;
    settled = true;
    if (reads.get(id) === read) reads.delete(id); // a later opening keeps its own
    end(published);
    notifyReadChange();
  };
}

function withAbortSignal<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    void pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/**
 * Settles once no drawn scene waits for its data; undefined when none does, so that nobody yields for nothing.
 * Rejects when a scene was withdrawn: what is loaded instead is not what the waiting operation was started on.
 * `signal` ends only this caller's wait, with its reason; the read goes on for the model and for everyone else.
 */
export function storedSceneRead(signal?: AbortSignal): Promise<unknown> | undefined {
  if (reads.size === 0) return undefined;
  const all = Promise.all(reads.values());
  all.catch(() => { /* swallow-ok: some callers only ask whether there is a read */ });
  return withAbortSignal(all, signal);
}

/**
 * Settles once the drawn scene for `modelId` finishes or withdraws; undefined when `modelId` is not being read.
 * Captures `reads.get(modelId)` once so concurrent reads or withdrawals of unrelated models cannot mask or delay it.
 */
export function storedSceneReadFor(modelId: string, signal?: AbortSignal): Promise<void> | undefined {
  const read = reads.get(modelId);
  return read ? withAbortSignal(read, signal) : undefined;
}

/** Wait until every drawn stored scene has published its data; resolves immediately when none is reading. */
export async function awaitStoredSceneRead(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const pending = storedSceneRead(signal);
  if (pending) await pending;
}
