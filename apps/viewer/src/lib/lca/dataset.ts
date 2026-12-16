/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { lcadataSource, type LcaDataset } from '@ifc-lite/lca';

let dataset: Promise<LcaDataset> | undefined;

const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException('This operation was aborted', 'AbortError');

/** Load the pinned edition on demand and retry a failed fetch on the next call. */
export function loadLcaDataset(signal?: AbortSignal): Promise<LcaDataset> {
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  const shared = (dataset ??= lcadataSource({ version: '2009-1-2022-v9.0' }).load().catch((err: unknown) => {
    dataset = undefined;
    throw err;
  }));
  if (!signal) return shared;
  return new Promise<LcaDataset>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    shared.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}
