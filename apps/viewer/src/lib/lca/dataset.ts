/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { lcadataSource, type LcaDataset } from '@ifc-lite/lca';

interface InFlight {
  promise: Promise<LcaDataset>;
  controller: AbortController;
  waiters: number;
}

let cached: LcaDataset | undefined;
let inFlight: InFlight | undefined;

const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException('This operation was aborted', 'AbortError');

function startLoad(): InFlight {
  const controller = new AbortController();
  const entry: InFlight = {
    controller,
    waiters: 0,
    promise: lcadataSource({ version: '2009-1-2022-v9.0' }).load(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) cached = value;
        if (inFlight === entry) inFlight = undefined;
        return value;
      },
      (err: unknown) => {
        if (inFlight === entry) inFlight = undefined;
        throw err;
      },
    ),
  };
  // Prevent an unhandled rejection when the last active waiter aborts and discards this entry.
  entry.promise.catch(() => {
    /* swallow-ok: active callers observe the rejection directly; last-waiter abort discards the entry */
  });
  inFlight = entry;
  return entry;
}

/** Load the pinned edition on demand; retries after failure or when all active callers cancel. */
export function loadLcaDataset(signal?: AbortSignal): Promise<LcaDataset> {
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  if (cached) return Promise.resolve(cached);
  const entry = (inFlight ??= startLoad());
  entry.waiters++;
  if (!signal) {
    return entry.promise.finally(() => {
      entry.waiters--;
    });
  }
  return new Promise<LcaDataset>((resolve, reject) => {
    let settled = false;
    const detach = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      entry.waiters--;
    };
    const onAbort = () => {
      detach();
      // Defer aborting to a microtask before rejecting so a synchronous re-subscription
      // (e.g. React effect cleanup followed by the next effect) reuses the in-flight request,
      // while any caller resuming after the rejection sees the stalled entry already cleared.
      if (entry.waiters === 0 && inFlight === entry) {
        queueMicrotask(() => {
          if (entry.waiters === 0 && inFlight === entry) {
            inFlight = undefined;
            entry.controller.abort();
          }
        });
      }
      reject(abortReason(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      (value) => {
        detach();
        resolve(value);
      },
      (err: unknown) => {
        detach();
        reject(err);
      },
    );
  });
}
