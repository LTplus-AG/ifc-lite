/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The host hook for finished clash runs: a host that stores runs per
 * coordination round registers a listener through `ViewerHandle` and receives
 * each completed run as a `ClashRunDocument`. Nothing is built, sent or stored
 * unless a listener is registered; the viewer itself has no network code here.
 *
 * Type-only import of `@ifc-lite/clash`, so registering from the entry chunk
 * does not pull the clash engine in. The document is built by
 * `host-run-document.ts`, which only the clash chunk imports.
 */

import type { ClashRunDocument, ClashRunDocumentV2 } from '@ifc-lite/clash';

/** The slot a loaded model occupies, as the host pinned it. */
export interface ClashRunHostSlot {
  slot: string;
  /** Hex sha256 of the exact model version, or null when the host does not pin one. */
  sha256: string | null;
  label?: string;
}

/**
 * A finished run, or why its document could not be built (e.g. `resolveSlot`
 * put two loaded models in one slot). A host storing rounds should record a
 * failure rather than silently miss the run. The document is deeply frozen
 * and shared by every listener registered with the same options object.
 */
export type ClashRunCompleteEvent =
  | {
      ok: true;
      /** The run as a version 1 document, as always. An Ignored decision appears here as plain `accepted`. */
      document: ClashRunDocument;
      /**
       * The same run as a version 2 document (`ClashRunDocumentV2`), present only when a review decision
       * carries a disposition: an Ignored decision is visible only here (`review.disposition: 'ignored'`).
       */
      documentV2?: ClashRunDocumentV2;
    }
  | { ok: false; error: Error };

/** Its return value is ignored, except that a returned promise's rejection is logged, never left unhandled. */
export type ClashRunCompleteListener = (event: ClashRunCompleteEvent) => unknown;

export interface ClashRunListenerOptions {
  /**
   * Map a loaded model to its slot. Returning null (or omitting the option)
   * keys the model by its per-load id with no pinned version, which a later
   * comparison treats as unpinned.
   */
  resolveSlot?: (model: { id: string; name: string }) => ClashRunHostSlot | null;
  /** Host-pinned rule revisions by rule id (e.g. a saved rule-set version). */
  ruleRevisions?: Readonly<Record<string, string>>;
  /**
   * `'every-run'` (default): every completed run is delivered. `'on-submit'`:
   * a run is delivered only when the user chooses "Submit to host" in the
   * clash panel, which the viewer offers while such a listener is registered.
   */
  delivery?: 'every-run' | 'on-submit';
}

interface Registration {
  listener: ClashRunCompleteListener;
  options: ClashRunListenerOptions;
}

/**
 * Module-global, not per `mountViewer` handle: the viewer is one app per page
 * (one store, one clash engine), so every handle on the page sees the same
 * runs. A host that mounts twice registers once.
 */
const registrations = new Set<Registration>();
/** Shared by listeners registered without options, so they also share one document. */
export const NO_OPTIONS: ClashRunListenerOptions = Object.freeze({});

/** Register a listener for completed clash runs. Returns its unsubscribe. */
export function onClashRunComplete(listener: ClashRunCompleteListener, options: ClashRunListenerOptions = NO_OPTIONS): () => void {
  const registration: Registration = { listener, options };
  registrations.add(registration);
  notifySubmitAvailability();
  return () => { registrations.delete(registration); notifySubmitAvailability(); };
}

const submitAvailability = new Set<() => void>();
const notifySubmitAvailability = () => { for (const notify of [...submitAvailability]) notify(); };
/** Whether a host waits for submitted runs (the clash panel then offers "Submit to host"). */
export const clashRunSubmitAvailable = (): boolean => clashRunRegistrations('on-submit').length > 0;
/** For `useSyncExternalStore`. */
export function subscribeClashRunSubmit(notify: () => void): () => void {
  submitAvailability.add(notify);
  return () => { submitAvailability.delete(notify); };
}

/** The current registrations for a delivery mode; empty when no host listens that way. */
export function clashRunRegistrations(delivery: 'every-run' | 'on-submit' = 'every-run'): readonly Registration[] {
  return [...registrations].filter(({ options }) => (options.delivery ?? 'every-run') === delivery);
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  (typeof value === 'object' || typeof value === 'function') && value !== null
  && typeof (value as { then?: unknown }).then === 'function';

/** Call one listener: a throw, or a returned promise's rejection, is logged and goes no further. */
export function deliverClashRunEvent<E = ClashRunCompleteEvent>(listener: (event: E) => unknown, event: E): void {
  try {
    const delivered = listener(event);
    if (isThenable(delivered)) {
      Promise.resolve(delivered).catch((err: unknown) => { console.error('[clash] host run listener failed', err); });
    }
  } catch (err) {
    console.error('[clash] host run listener failed', err);
  }
}
