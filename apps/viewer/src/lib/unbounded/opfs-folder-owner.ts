/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Who owns the stored folder of a streamed file (#14916). The browser gives an open file to one worker at a time, and
 * every session opens {@link OWNER_FILE} first and keeps it open, so whoever has that file has the folder.
 */

import { isInUseStorageError, isLostStorageError } from './opfs-storage-error.js';
import { isOpfsNotFoundError, type OpfsDirLike, type OpfsStorageHost } from './opfs-storage-host.js';
import type { SyncAccessHandleLike } from './sorted-run-table.js';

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

/**
 * Remove the manifest while holding the folder, and only then: another session would lose its index. `held` is the open
 * {@link OWNER_FILE} of a session that is ending, so that nobody takes the folder in between.
 */
export async function removeOwnManifest(dir: OpfsDirLike, held?: SyncAccessHandleLike): Promise<void> {
  let owner = held;
  try {
    owner ??= await dir.openSync(OWNER_FILE);
  } catch (error) {
    if (isOpfsNotFoundError(error)) return; // the folder is gone, and the manifest with it
    throw error;
  }
  try {
    await dir.removeEntry('manifest.json');
  } catch (error) {
    if (!isLostStorageError(error)) owner.close(); // Chrome never returns from closing a file it has dropped (#14704)
    throw error;
  }
  owner.close();
}

/** How long the browser may take to free the files of a worker that was ended. */
const RELEASE_MS = 5_000;
/** The longest wait for a session of this tab to end: one that is indexing first discards its index. */
const WAIT_MS = 20_000;
const POLL_MS = 100;
const here = new Map<string, { sessions: number; releasedAt: number }>();

/** Note that this tab has the file open; call the result when its session has ended, with `false` if it never got the file. */
export function noteOpenedHere(key: string): (held?: boolean) => void {
  const entry = here.get(key) ?? { sessions: 0, releasedAt: 0 };
  entry.sessions++;
  here.set(key, entry);
  let open = true;
  return (held = true) => {
    if (!open) return;
    open = false;
    entry.sessions--;
    if (held) entry.releasedAt = Date.now();
  };
}

/** Whether a session of this tab has the file open now. */
export const openHere = (key: string): boolean => (here.get(key)?.sessions ?? 0) > 0;

/**
 * Whether the file is open, once a session of this tab that is ending, or ended a moment ago, has had the time to free
 * it. That session only explains a wait: a file that stays locked is another tab's.
 */
export async function staysInUse(opfs: { isInUse(key: string): Promise<boolean> }, key: string, signal: AbortSignal): Promise<boolean> {
  const started = Date.now();
  for (;;) {
    const inUse = await opfs.isInUse(key).catch((error: unknown) => {
      console.debug('[opfs-storage] could not tell whether the file is open:', error);
      return false;
    });
    signal.throwIfAborted();
    const now = Date.now(), ending = openHere(key) || now - (here.get(key)?.releasedAt ?? 0) < RELEASE_MS;
    if (!inUse || !ending || now - started > WAIT_MS) return inUse;
    await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
    signal.throwIfAborted();
  }
}
