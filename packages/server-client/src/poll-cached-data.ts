/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { requestDeadline } from './request-deadline.js';

/**
 * How long one attempt may wait for the response HEADERS. A server that does
 * not answer within it is retried like any transport failure.
 */
export const HEADER_TIMEOUT_MS = 30_000;

/**
 * Retry transport failures and pending cache entries; absence is distinct from failure.
 * A caller abort at any point rejects with the caller's reason, never with
 * `null` or a status error.
 *
 * Two budgets per attempt, as the parse probe has (#3901): `HEADER_TIMEOUT_MS`
 * until the headers arrive, then `bodyTimeoutMs` for reading the body, a ready
 * one or an error envelope. The body is not on the header clock because a
 * browser reads it in main-thread tasks: while another model's finalize held
 * that thread for 30 s, an 18 MB data model that arrived in 0.5 s was still
 * unread when a 30 s timer fired, and the load failed as if the connection
 * had dropped.
 */
export async function pollCachedData<T>(
  url: string,
  headers: HeadersInit,
  options: { maxRetries?: number; signal?: AbortSignal; bodyTimeoutMs?: number },
  decode: (response: Response) => Promise<T>,
  httpError: (response: Response) => Promise<Error>,
): Promise<T | null> {
  const { signal, maxRetries = 10, bodyTimeoutMs = 300_000 } = options;
  signal?.throwIfAborted();
  let delay = 100;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    signal?.throwIfAborted();
    const deadline = requestDeadline(signal);
    deadline.arm(HEADER_TIMEOUT_MS);
    let response: Response | undefined;
    try {
      response = await fetch(url, { method: 'GET', headers, signal: deadline.signal });
    } catch (error) {
      deadline.clear();
      signal?.throwIfAborted();
      if (attempt === maxRetries - 1) throw error;
    }
    if (response) {
      // Every body read below, an error envelope included, gets its own budget.
      deadline.arm(bodyTimeoutMs);
      try {
        // A ready body that fails is not retried (#9538).
        if (response.status === 200) {
          let value: T;
          try {
            value = await decode(response);
          } catch (error) {
            // A native read rejects with its own AbortError; a caller that left gets its reason.
            signal?.throwIfAborted();
            throw error;
          }
          signal?.throwIfAborted(); // a decode that settled after the caller left
          return value;
        }
        if (response.status !== 404 && response.status !== 202) {
          const error = await httpError(response);
          // The envelope read swallows its own failure; a caller that left gets its reason, not the status.
          signal?.throwIfAborted();
          throw error;
        }
        // Absent or still pending: nothing to read; release the connection without
        // waiting on it, since a cancel that never settles must not hold the poll.
        void response.body?.cancel().catch(() => { /* swallow-ok: best-effort body cancel to release connection */ });
        signal?.throwIfAborted();
        if (response.status === 404) return null;
      } finally {
        deadline.clear();
      }
    }
    if (attempt + 1 < maxRetries) {
      await wait(delay, signal);
      delay = Math.min(delay * 1.5, 2000);
    }
  }
  return null;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const onAbort = () => { clearTimeout(timer); reject(signal?.reason); };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
