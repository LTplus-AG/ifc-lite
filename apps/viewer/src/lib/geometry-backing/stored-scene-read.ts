/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The moment between drawing a stored scene and reading the rest of its copy (#14752). The model is on
 * screen, but the store has neither its data nor its geometry yet, so an operation started now would find no
 * shapes, or only the scene's instanced ones. It waits here for the read instead; that takes a fraction of a second.
 */

const reads = new Map<string, Promise<void>>();

/** `modelId`'s stored scene is drawn. Call the result when its data is published, or when the reopen ends without it. */
export function storedSceneDrawn(modelId: string): () => void {
  let end!: () => void;
  const read = new Promise<void>((resolve) => { end = resolve; });
  reads.set(modelId, read);
  return () => {
    if (reads.get(modelId) === read) reads.delete(modelId); // a later opening keeps its own
    end();
  };
}

/** Settles once no drawn scene waits for its data; undefined when none does, so that nobody yields for nothing. */
export function storedSceneRead(): Promise<unknown> | undefined {
  return reads.size > 0 ? Promise.all(reads.values()) : undefined;
}
