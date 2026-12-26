/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The storage check before a streamed load, with old folders removed when only space is missing (#14767). */

import { canMakeRoom } from './opfs-folder-cleanup.js';
import {
  browserStorageProbeEnv, checkUnboundedStorageSupport, estimateRequiredOpfsBytes, type UnboundedStorageCheckResult,
} from './opfs-quota-guard.js';
import type { OpfsStorageClient } from './opfs-storage-client.js';
import { folderOf, UNBOUNDED_OPFS_ROOT_DIR } from './opfs-storage-host.js';

type CheckedClient = Pick<OpfsStorageClient, 'probeSyncAccessHandle' | 'makeRoom' | 'missingScript'>;

export async function checkStorageAndMakeRoom(opfs: CheckedClient, key: string, fileBytes: number): Promise<UnboundedStorageCheckResult> {
  const result = await checkAndMakeRoom(opfs, key, fileBytes);
  // The check can end before it asks the worker. Then nobody else tells that a file of the viewer is missing (#14928).
  if (!result.supported && opfs.missingScript) throw opfs.missingScript;
  return result;
}

async function checkAndMakeRoom(opfs: CheckedClient, key: string, fileBytes: number): Promise<UnboundedStorageCheckResult> {
  const required = estimateRequiredOpfsBytes(fileBytes);
  const env = browserStorageProbeEnv(async () => (await opfs.probeSyncAccessHandle()).supported);
  const first = await checkUnboundedStorageSupport(fileBytes, env);
  const full = first.reason === 'storage-full';
  // Without Web Locks no tab removes anything.
  if (!navigator.locks || (!full && first.reason !== 'insufficient-disk-quota')) return first;
  const canHelp = await canMakeRoom(navigator, UNBOUNDED_OPFS_ROOT_DIR, folderOf(key), required, full).catch((error: unknown) => {
    console.debug('[opfs-storage] stored folders not looked at:', error);
    return undefined;
  });
  if (canHelp === undefined) return first;
  // Another tab may have made room since.
  if (!canHelp) return checkUnboundedStorageSupport(fileBytes, env);
  if (!full) {
    // Everything but the space has to be in order, or other files would lose their data for a load that fails anyway.
    const rest = await checkUnboundedStorageSupport(fileBytes, { ...env, estimateStorage: async () => ({ quota: Number.MAX_SAFE_INTEGER, usage: 0 }) });
    if (!rest.supported && rest.reason !== 'storage-full') return { ...first, reason: rest.reason, message: rest.message };
  }
  await opfs.makeRoom(key, required);
  return checkUnboundedStorageSupport(fileBytes, env);
}
