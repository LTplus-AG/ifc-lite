/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One request's timeouts, in phases: one budget until the headers arrive,
 * then a new one for reading the body. A browser reads a body in main-thread
 * tasks, so a body that has already arrived can stay unread for as long as
 * another task holds that thread; a single timer over both phases then ends
 * a request that the server answered in time.
 *
 * `signal` aborts on the caller's signal or on the armed budget, with a
 * `TimeoutError` like `AbortSignal.timeout`.
 */
/** How long `getMetadata` may take to upload the file and get the response headers. */
export const METADATA_HEADER_TIMEOUT_MS = 30_000;

/**
 * The body budget for a client `timeout`: never shorter than the 30 s one
 * timer used to give the whole request, so no body read ends earlier than it
 * did before the budgets were split.
 */
export function bodyBudgetMs(timeout: number): number {
  return Math.max(timeout, 30_000);
}

export interface RequestDeadline {
  readonly signal: AbortSignal;
  /** Start (or restart) the budget: `ms` from now. */
  arm(ms: number): void;
  clear(): void;
}

export function requestDeadline(caller?: AbortSignal): RequestDeadline {
  const controller = new AbortController();
  const signal = caller ? AbortSignal.any([caller, controller.signal]) : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined; };
  return {
    signal,
    arm(ms) {
      clear();
      timer = setTimeout(() => controller.abort(new DOMException('signal timed out', 'TimeoutError')), ms);
    },
    clear,
  };
}
