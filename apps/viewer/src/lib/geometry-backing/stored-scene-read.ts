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

/** Whether the model's data was published. If not, its scene was withdrawn, and the file may be loaded instead. */
type EndRead = (published: boolean) => void;

/** The stored scene of model `id` is drawn. Call the result when the reopen ends; only the first call counts. */
export function storedSceneDrawn({ id, name }: { id: string; name: string }): EndRead {
  let end!: EndRead;
  const read = new Promise<void>((resolve, reject) => { end = (published) => (published ? resolve() : reject(new ModelShapesChangedError({ id, name }))); });
  read.catch(() => { /* swallow-ok: whoever waits gets it from storedSceneRead */ });
  reads.set(id, read);
  return (published) => {
    if (reads.get(id) === read) reads.delete(id); // a later opening keeps its own
    end(published);
  };
}

/**
 * Settles once no drawn scene waits for its data; undefined when none does, so that nobody yields for nothing.
 * Rejects when a scene was withdrawn: what is loaded instead is not what the waiting operation was started on.
 */
export function storedSceneRead(): Promise<unknown> | undefined {
  if (reads.size === 0) return undefined;
  const all = Promise.all(reads.values());
  all.catch(() => { /* swallow-ok: some callers only ask whether there is a read */ });
  return all;
}
