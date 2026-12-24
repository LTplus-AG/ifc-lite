/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { browserStorageProbeEnv, checkUnboundedStorageSupport } from './opfs-quota-guard.js';
import { noteOpenedHere, openedHere } from './opfs-folder-owner.js';
import type { OpfsStorageClient } from './opfs-storage-client.js';
import { OpfsRequestError } from './opfs-storage-error.js';
import type { WarmCheckResult } from './opfs-storage-host.js';
import { UnboundedPreAdmissionError } from './unbounded-layer-binding.js';
import { streamingFileKey } from './unbounded-warm-index.js';

export interface StorageAdmission {
  fingerprint: string;
  /**
   * Go ahead with the outcome of `checkWarm`; call the result when the session has ended. Throws when another tab took
   * the file after this one was let in, before anything of the new model is shown.
   */
  claim(warm: Pick<WarmCheckResult, 'inUse'>): () => void;
}

/**
 * Whether the browser's storage can take the file, asked while the open model is still there: a refusal here leaves it
 * alone. A file that is open already is refused as such, also when space is missing: then free disk space is not what
 * the user needs (#14916). A file that this tab has open is let in, because the load replaces that session.
 */
export async function admitStorage(
  opfs: Pick<OpfsStorageClient, 'probeSyncAccessHandle' | 'isInUse'>, file: File, signal: AbortSignal,
): Promise<StorageAdmission> {
  const support = await checkUnboundedStorageSupport(file.size,
    browserStorageProbeEnv(async () => (await opfs.probeSyncAccessHandle()).supported));
  signal.throwIfAborted();
  const refused = () => new UnboundedPreAdmissionError(support.message ?? 'Insufficient local storage for streaming IFC', support);
  if (!support.supported && support.reason !== 'storage-full' && support.reason !== 'insufficient-disk-quota') throw refused();
  const fingerprint = await streamingFileKey(file);
  signal.throwIfAborted();
  const replacesOwn = openedHere(fingerprint);
  if (!support.supported || !replacesOwn) {
    const inUse = await opfs.isInUse(fingerprint).catch((error: unknown) => {
      console.debug('[opfs-storage] could not tell whether the file is open:', error);
      return false;
    });
    signal.throwIfAborted();
    if (inUse) throw new UnboundedPreAdmissionError('The file is already open', { ...support, supported: false, reason: 'already-open' });
  }
  if (!support.supported) throw refused();
  return {
    fingerprint,
    claim: ({ inUse }) => {
      if (inUse && !replacesOwn) throw new OpfsRequestError('The file is already open', 'checkWarm', 'NoModificationAllowedError');
      return noteOpenedHere(fingerprint);
    },
  };
}
