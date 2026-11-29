/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The deferred half of the host hook: build the run document from what
 * `host-run-publish.ts` pinned at publish, and deliver it. Loaded on demand,
 * only once a host has registered, so none of it is in the eager bundle.
 *
 * The document is built once per completed run for each distinct options
 * object, deeply frozen, and the same frozen event goes to every listener
 * registered with those options. A build failure reaches the listeners as
 * `{ ok: false, error }`; a listener that throws or rejects is logged and never
 * affects the viewer or the other listeners.
 */

import type { ClashResult, ClashRunDocument } from '@ifc-lite/clash';
import { buildRunDocuments } from './host-run-build';
import { deliverClashRunEvent as deliver, type ClashRunCompleteEvent, type ClashRunListenerOptions, type clashRunRegistrations } from './host-run-listeners';
import type { ClashRunHostContext, ClashRunPinned } from './host-run-publish';
import { runDelivered } from './host-run-state';
import type { RunDocumentTokens } from './host-run-publish';

export { notifyClashRunComplete, slotBindings, type ClashRunHostContext, type ModelLike } from './host-run-publish';

const asError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

/** Build each pinned registration's document once, freeze it, and deliver it. */
export function deliverClashRun(
  result: ClashResult,
  context: ClashRunHostContext,
  registrations: ReturnType<typeof clashRunRegistrations>,
  pinned: ClashRunPinned,
  /** Each options object's run token: a document built after a newer run started is delivered but not remembered. */
  tokens: RunDocumentTokens = new Map(),
): ClashRunCompleteEvent[] {
  const built = new Map<ClashRunListenerOptions, ClashRunCompleteEvent>();
  // Only for a run that started through the run state (a token); a stale run changes nothing there.
  const remember = (options: ClashRunListenerOptions, document: ClashRunDocument | null) => {
    const token = tokens.get(options);
    if (token !== undefined) runDelivered(options, token, document);
  };
  for (const { listener, options } of registrations) {
    let event = built.get(options);
    if (!event) {
      const inputs = pinned.get(options)!;
      if ('error' in inputs) { event = { ok: false, error: inputs.error }; remember(options, null); }
      else {
        try {
          const { document, documentV2 } = buildRunDocuments(result, context, inputs);
          event = { ok: true, document, ...(documentV2 ? { documentV2 } : {}) };
          // Decisions made from now on name this document's findings (ViewerHandle.onClashDecision).
          remember(options, document);
        } catch (err) {
          console.error('[clash] host run document could not be built', err);
          event = { ok: false, error: asError(err) };
          remember(options, null);
        }
      }
      // Shared: freeze the envelope too, so no listener can swap the document for another.
      event = Object.freeze(event);
      built.set(options, event);
    }
    deliver(listener, event);
  }
  return [...built.values()];
}
