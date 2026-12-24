/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Who owns the stored folder of a streamed file (#14916). The browser gives an open file to one worker at a time, and
 * every session opens {@link OWNER_FILE} first and keeps it open, so whoever has that file has the folder.
 */

import { isInUseStorageError } from './opfs-storage-error.js';
import { isOpfsNotFoundError, type OpfsDirLike, type OpfsStorageHost } from './opfs-storage-host.js';

export const OWNER_FILE = 'props.sst';

/** Whether this tab or another one has the folder. Reads nothing, so it is cheap for any size of index. */
export async function folderInUse(host: OpfsStorageHost, key: string): Promise<boolean> {
  try {
    (await (await host.getKeyDir(key, false)).openSync(OWNER_FILE)).close();
    return false;
  } catch (error) {
    if (isInUseStorageError(error)) return true;
    if (isOpfsNotFoundError(error)) return false; // never stored
    throw error;
  }
}

/** Remove the manifest, unless another session has the folder: it would lose its index. */
export async function removeOwnManifest(dir: OpfsDirLike): Promise<void> {
  let owner;
  try {
    owner = await dir.openSync(OWNER_FILE);
  } catch (error) {
    // Any other error does not mean that somebody else has it, and a stale manifest must go.
    if (isInUseStorageError(error)) throw error;
  }
  try {
    await dir.removeEntry('manifest.json');
  } finally {
    owner?.close();
  }
}

/** How long the browser may take to free the files of a worker that was ended. */
const RELEASE_MS = 5_000;
const here = new Map<string, { sessions: number; releasedAt: number }>();

/** Note that this tab has the file open; call the result when its session has ended. */
export function noteOpenedHere(key: string): () => void {
  const entry = here.get(key) ?? { sessions: 0, releasedAt: 0 };
  entry.sessions++;
  here.set(key, entry);
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    entry.sessions--;
    entry.releasedAt = performance.now();
  };
}

/** Whether this tab has the file open, or had it a moment ago. Loading it again replaces that session, which frees it. */
export function openedHere(key: string): boolean {
  const entry = here.get(key);
  return entry !== undefined && (entry.sessions > 0 || performance.now() - entry.releasedAt < RELEASE_MS);
}
