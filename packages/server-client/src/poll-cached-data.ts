/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


/**
 * How long one attempt may wait for the response HEADERS. A server that does
 * not answer within it is retried like any transport failure.
 */
export const HEADER_TIMEOUT_MS = 30_000;

const timeoutError = () => new DOMException('signal timed out', 'TimeoutError');

/**
 * Retry transport failures and pending cache entries; absence is distinct from failure.
 *
 * Two budgets per attempt, as the parse probe has (#3901): `HEADER_TIMEOUT_MS`
 * until the headers arrive, then `bodyTimeoutMs` for reading and decoding a
 * ready body. The body is not on the header clock because a browser reads it
 * in main-thread tasks: while another model's finalize holds that thread for
 * 30 s, an 18 MB data model that arrived in 0.5 s is still unread when a
 * 30 s timer fires, and the load failed as if the connection had dropped.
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
    const deadline = new AbortController();
    const requestSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    let timer = setTimeout(() => deadline.abort(timeoutError()), HEADER_TIMEOUT_MS);
    let response: Response | undefined;
    try {
      response = await fetch(url, { method: 'GET', headers, signal: requestSignal });
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt === maxRetries - 1) throw error;
    } finally {
      clearTimeout(timer);
    }
    if (response) {
      if (response.status === 200) {
        // A ready body that fails is not retried (#9538); its own, longer budget starts now.
        timer = setTimeout(() => deadline.abort(timeoutError()), bodyTimeoutMs);
        try {
          return await decode(response);
        } finally {
          clearTimeout(timer);
        }
      }
      if (response.status === 404) return null;
      if (response.status !== 202) throw await httpError(response);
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
