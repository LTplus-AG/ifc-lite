/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Clock seam for scripts/verify-npm-publish.js.
 *
 * Production (env var unset): the real wall clock, real `setTimeout` sleeps and
 * the real per-query timeout, exactly as before.
 *
 * Tests only: setting VERIFY_NPM_PUBLISH_TEST_QUERY_MS=<n> swaps in a virtual
 * clock that starts at 0, advances <n> (> 0) ms per npm query and by the requested
 * wait per sleep (which then resolves at once). `--budget` is then measured in
 * virtual time, so whether the budget ends the polling no longer depends on how
 * fast the machine runs the stub npm (#12078 follow-up).
 */
export const TEST_QUERY_MS_ENV = 'VERIFY_NPM_PUBLISH_TEST_QUERY_MS';

export function createClock(env = process.env) {
  const raw = env[TEST_QUERY_MS_ENV];
  if (raw === undefined || raw === '') {
    return {
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      queryCost: () => {},
      // Cut a query off at the budget left, too: it must not run on past it.
      queryTimeout: (remaining, max) => Math.max(1, Math.min(max, remaining)),
    };
  }
  const cost = Number(raw);
  if (!Number.isFinite(cost) || cost <= 0) throw new Error(`${TEST_QUERY_MS_ENV} must be a positive number, got: ${raw}`);
  let virtualNow = 0;
  return {
    now: () => virtualNow,
    sleep: async (ms) => {
      virtualNow += ms;
    },
    queryCost: () => {
      virtualNow += cost;
    },
    // `remaining` is virtual time and says nothing about real time: keep the real ceiling.
    queryTimeout: (_remaining, max) => max,
  };
}
