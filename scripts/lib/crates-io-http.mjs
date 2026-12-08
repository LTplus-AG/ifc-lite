/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The crates.io HTTP transport behind scripts/lib/crates-io.mjs: the
 * User-Agent crates.io requires, which statuses are worth retrying, and one
 * GET with a bounded retry budget and a per-attempt timeout. Split out of
 * crates-io.mjs (module-size limit) along this seam; crates-io.mjs re-exports
 * the public names, so callers keep importing from there.
 */

// crates.io REFUSES requests that carry no User-Agent. Measured 2026-08-25:
//
//   GET /api/v1/crates/ifc-lite-core/6.0.0   without UA -> 403
//                                            with    UA -> 200
//
// with the body "We require that all requests include a User-Agent header".
// Drop this header and the release does not fail with something that reads
// like a missing header: a 403 is not a 404, so `isPublished` throws, the
// publish aborts partway through, and every verify run goes red. Set it on
// EVERY crates.io request — the artifact download below included, where a
// 403 renders identically to a missing artifact. `HEAD` on the download path
// is refused as well; use `GET`.
//
// `scripts/lib/crates-io.test.mjs` asserts the header is present on both
// calls, so deleting it fails the suite rather than the next release.
export const USER_AGENT = 'ifc-lite-release (github.com/LTplus-AG/ifc-lite)';

/**
 * Statuses crates.io recovers from on its own, as opposed to an answer about
 * the crate. Retrying a 429/5xx/timeout is the difference between riding out
 * a blip and aborting a release mid-list; retrying a 404 or a 403 would just
 * burn the budget on a definitive answer.
 */
export function isTransientStatus(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

const REQUEST_RETRIES = 3;
const REQUEST_RETRY_DELAY_MS = 2000;
/**
 * Per-attempt ceiling on one GET. A request that never answers used to hang
 * until the job's own timeout-minutes; aborted, it becomes a transport error
 * that the retry budget below handles like any other.
 */
export const REQUEST_TIMEOUT_MS = 30_000;

/** What a GET refused by its caller's `deadline` throws. */
export const BUDGET_SPENT_MESSAGE = 'not checked: the verification --budget was spent';

/**
 * One crates.io GET, retried on transient statuses and on transport-level
 * failures (a thrown `fetch` — DNS, reset connection, TLS) with a bounded,
 * linearly-backing-off budget. Anything definitive (2xx, 3xx, 404, 403…) is
 * returned to the caller on the first try.
 *
 * Before this existed a single 503 propagated out of `isPublished` into
 * `waitUntilInIndex`, which had no try/catch, and out to `process.exit(1)`
 * — aborting a release with some crates already published, i.e. producing
 * exactly the partial-publish state #3180/#3181 are about.
 */
export async function cratesIoGet(
  url,
  {
    fetchImpl = fetch,
    retries = REQUEST_RETRIES,
    retryDelayMs = REQUEST_RETRY_DELAY_MS,
    sleepFn = sleep,
    timeoutMs = REQUEST_TIMEOUT_MS,
    deadline = Infinity,
    nowFn = Date.now,
  } = {}
) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt++) {
    // `deadline` (absolute, on `nowFn`'s clock) is the caller's wall-clock
    // budget. Without it one call could spend retries x timeoutMs plus the
    // backoff (~94 s) after the caller's budget ran out (#12078). Past it no
    // attempt starts, and an attempt that does start is cut off at it.
    const remaining = deadline - nowFn();
    if (remaining <= 0) {
      throw lastError
        ? new Error(`${BUDGET_SPENT_MESSAGE} (last error: ${lastError.message})`, { cause: lastError })
        : new Error(BUDGET_SPENT_MESSAGE);
    }
    let res;
    try {
      res = await fetchImpl(url, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, remaining))),
      });
    } catch (err) {
      lastError = new Error(`crates.io request to ${url} failed: ${err.message}`, { cause: err });
      res = null;
    }
    if (res) {
      if (!isTransientStatus(res.status)) return res;
      lastError = new Error(`crates.io returned ${res.status} for ${url}`);
    }
    if (attempt < retries) await sleepFn(Math.max(0, Math.min(retryDelayMs * attempt, deadline - nowFn())));
  }
  throw lastError;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
