/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Serialize an async refresh while coalescing requests that arrive in flight
 * into one fresh follow-up pass. Callers that hit an active pass return after
 * recording demand; the active caller owns the complete drain loop. A pass that
 * fails still gives way to one that was asked for meanwhile, which has newer data.
 * Resolves to true for the caller whose passes ran.
 */
export function createCoalescingRunner(
  canRun: () => boolean,
  runOnce: () => Promise<void>,
): () => Promise<boolean> {
  let running = false;
  let requested = false;
  return async () => {
    if (!canRun()) return false;
    if (running) {
      requested = true;
      return false;
    }
    running = true;
    try {
      do {
        requested = false;
        try { await runOnce(); }
        catch (error) { if (!requested || !canRun()) throw error; }
      } while (requested && canRun());
      return true;
    } finally {
      running = false;
    }
  };
}
