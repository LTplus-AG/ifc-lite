/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Event-loop plumbing for the chunked federated evaluator (`filter-evaluate.ts`). */

export function throwAbort(signal: AbortSignal): never {
  // Match the shape DOM throws on AbortController.signal.aborted reads —
  // callers can `instanceof DOMException && err.name === 'AbortError'`.
  throw new DOMException(
    signal.reason instanceof Error ? signal.reason.message : 'evaluateFilterRules aborted',
    'AbortError',
  );
}

/** Kept as a re-export: it has been part of this package's public surface. */
export { yieldToEventLoop } from '@ifc-lite/data';
