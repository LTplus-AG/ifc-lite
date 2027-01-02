/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  DEFAULT_OEKOBAUDAT_RELEASE,
  lcadataSource,
  oekobaudatSource,
  type LcaDataset,
  type LcaDataSource,
} from '@ifc-lite/lca';
import type { LcaSourceId } from '@/store/slices/lcaSlice';

interface InFlight {
  promise: Promise<LcaDataset>;
  controller: AbortController;
  waiters: number;
}

const cached = new Map<LcaSourceId, LcaDataset>();
const inFlight = new Map<LcaSourceId, InFlight>();

const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException('This operation was aborted', 'AbortError');

function readViteEnv(key: string): string | undefined {
  const env = import.meta.env;
  if (!env || typeof env !== 'object') return undefined;
  const val: unknown = Reflect.get(env, key);
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

function sourceFor(id: LcaSourceId): LcaDataSource {
  if (id === 'openepd') {
    return {
      load: () => Promise.reject(new Error('openEPD files are imported locally in the LCA panel.')),
    };
  }
  if (id === 'oekobaudat') {
    const url = readViteEnv('VITE_OEKOBAUDAT_URL');
    const baseUrl = readViteEnv('VITE_OEKOBAUDAT_BASE_URL');
    const skipSha = readViteEnv('VITE_OEKOBAUDAT_SKIP_SHA256') === 'true';
    return oekobaudatSource({
      release: DEFAULT_OEKOBAUDAT_RELEASE,
      ...(url ? { url } : baseUrl ? { baseUrl } : {}),
      ...(skipSha ? { sha256: false } : {}),
    });
  }
  return lcadataSource({ version: '2009-1-2022-v9.0' });
}

function startLoad(sourceId: LcaSourceId): InFlight {
  const controller = new AbortController();
  const entry: InFlight = {
    controller,
    waiters: 0,
    promise: sourceFor(sourceId).load(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) cached.set(sourceId, value);
        if (inFlight.get(sourceId) === entry) inFlight.delete(sourceId);
        return value;
      },
      (err: unknown) => {
        if (inFlight.get(sourceId) === entry) inFlight.delete(sourceId);
        throw err;
      },
    ),
  };
  // Prevent an unhandled rejection when the last active waiter aborts and discards this entry.
  entry.promise.catch(() => {
    /* swallow-ok: active callers observe the rejection directly; last-waiter abort discards the entry */
  });
  inFlight.set(sourceId, entry);
  return entry;
}

/** Clear cached datasets (intended for tests). */
export function clearLcaDatasetCache(sourceId?: LcaSourceId): void {
  if (sourceId) {
    cached.delete(sourceId);
    inFlight.delete(sourceId);
  } else {
    cached.clear();
    inFlight.clear();
  }
}

/** Load the pinned edition for `sourceId` on demand; retries after failure or when all active callers cancel. */
export function loadLcaDataset(signal?: AbortSignal, sourceId: LcaSourceId = 'kbob'): Promise<LcaDataset> {
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  const hit = cached.get(sourceId);
  if (hit) return Promise.resolve(hit);
  let entry = inFlight.get(sourceId);
  if (!entry) entry = startLoad(sourceId);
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
      if (entry.waiters === 0 && inFlight.get(sourceId) === entry) {
        queueMicrotask(() => {
          if (entry.waiters === 0 && inFlight.get(sourceId) === entry) {
            inFlight.delete(sourceId);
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
