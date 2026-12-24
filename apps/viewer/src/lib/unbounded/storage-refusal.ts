/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnboundedStorageCheckResult } from './opfs-quota-guard.js';
import type { OpfsStorageClient } from './opfs-storage-client.js';
import { UnboundedPreAdmissionError } from './unbounded-layer-binding.js';
import { streamingFileKey } from './unbounded-warm-index.js';

/**
 * Why a load is refused before it starts. When only space is missing, the file may be open already: then free disk
 * space is not what the user needs (#14916).
 */
export async function storageRefused(
  support: UnboundedStorageCheckResult, opfs: Pick<OpfsStorageClient, 'checkWarm'>, file: File, signal: AbortSignal,
): Promise<UnboundedPreAdmissionError> {
  let inUse: boolean | undefined;
  if (support.reason === 'storage-full' || support.reason === 'insufficient-disk-quota') {
    try {
      ({ inUse } = await opfs.checkWarm(await streamingFileKey(file), file.size, file.lastModified));
    } catch (error) {
      console.debug('[opfs-storage] could not tell whether the file is open:', error);
    }
    signal.throwIfAborted();
  }
  return new UnboundedPreAdmissionError(support.message ?? 'Insufficient local storage for streaming IFC',
    inUse ? { ...support, reason: 'already-open' } : support);
}
