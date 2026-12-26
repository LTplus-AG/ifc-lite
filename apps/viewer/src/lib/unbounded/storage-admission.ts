/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { checkStorageAndMakeRoom } from './opfs-admission.js';
import { openHere, staysInUse } from './opfs-folder-owner.js';
import type { OpfsStorageClient } from './opfs-storage-client.js';
import { OpfsRequestError } from './opfs-storage-error.js';
import { UnboundedPreAdmissionError } from './unbounded-layer-binding.js';
import { streamingFileKey } from './unbounded-warm-index.js';

const alreadyOpen = () => new OpfsRequestError('The file is already open', 'checkWarm', 'NoModificationAllowedError');

export interface StorageAdmission {
  fingerprint: string;
  /**
   * Look for a stored index, once the session that this load replaces has freed the file. Throws when another tab took
   * the file after this load was let in, before anything of the new model is shown.
   */
  open(): ReturnType<OpfsStorageClient['checkWarm']>;
}

/**
 * Whether the browser's storage can take the file, asked while the open model is still there: a refusal here leaves it
 * alone. A file that is open already is refused as such, also when space is missing: then free disk space is not what
 * the user needs (#14916). A file that this tab has open is let in, because the load replaces that session.
 */
export async function admitStorage(
  opfs: Pick<OpfsStorageClient, 'probeSyncAccessHandle' | 'makeRoom' | 'missingScript' | 'isInUse' | 'checkWarm' | 'ended'>, file: File, signal: AbortSignal,
): Promise<StorageAdmission> {
  const fingerprint = await streamingFileKey(file);
  signal.throwIfAborted();
  // First: `isInUse` holds the folder, and no room is made for a file whose folder is held.
  const support = await checkStorageAndMakeRoom(opfs, fingerprint, file.size);
  signal.throwIfAborted();
  const refused = () => new UnboundedPreAdmissionError({ reason: support.message ?? 'Insufficient local storage for streaming IFC' }, support);
  if (!support.supported && support.reason !== 'storage-full' && support.reason !== 'insufficient-disk-quota') throw refused();
  const inUse = openHere(fingerprint) ? !support.supported : await staysInUse(opfs, fingerprint, signal);
  // The question can be the first that the worker gets. A missing script says nothing about the storage (#14928).
  if (opfs.missingScript) throw opfs.missingScript;
  if (inUse) {
    throw new UnboundedPreAdmissionError({ reason: 'The file is already open' }, { ...support, supported: false, reason: 'already-open' });
  }
  if (!support.supported) throw refused();
  if (opfs.ended) { // it would fail anyway, with the open model gone
    throw new UnboundedPreAdmissionError({ reason: 'The storage worker was lost' }, { ...support, supported: false, reason: 'storage-failed' });
  }
  return {
    fingerprint,
    async open() {
      if (await staysInUse(opfs, fingerprint, signal)) throw alreadyOpen();
      const warm = await opfs.checkWarm(fingerprint, file.size, file.lastModified);
      signal.throwIfAborted();
      if (warm.inUse) throw alreadyOpen();
      // A new download cannot trust this sampled index. Keep the lock check
      // above and let a replacement worker reopen its own completed scan.
      return file.lastModified === 0 ? { hit: false } : warm;
    },
  };
}
