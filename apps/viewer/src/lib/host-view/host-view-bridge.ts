/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The host side of saved views, kept tiny because the entry imports it: the
 * listeners that receive a saved view, and the calls that load the apply and
 * capture chunks on demand.
 *
 * Module-global like the clash run hook: the viewer is one app per page.
 */

import { parseHostSavedView, type HostSavedView } from './host-view';
import type { HostViewApplyReport } from './host-view-apply';
import type { StartViewScope } from '../processed-model';

export type { HostViewApplyReport } from './host-view-apply';

/**
 * What a "Save view" hands the host, or why the view could not be captured.
 * `unnamedElements`: hidden or isolated elements left out because they have no IFC GlobalId.
 */
export type HostViewSavedEvent = { ok: true; view: HostSavedView; unnamedElements: number } | { ok: false; error: Error };

/**
 * How the configuration's `open.view` went. `partial`: applied to the slots
 * that loaded; `missingSlots` failed or never started and keep their Retry.
 * `dropped`: another model was opened first. `failed`: it could not be applied.
 */
export type StartViewOutcome =
  | ({ state: 'complete' | 'partial'; missingSlots: string[] } & HostViewApplyReport)
  | { state: 'dropped' }
  | { state: 'failed'; error: string }
  /**
   * Not applied. `webgpu-unavailable`: the load was not started, this browser cannot render (a Retry that
   * loads later does not apply the view). `invalid-view`: the configured view is not in a shape this viewer
   * reads; the models open without it and `error` says why.
   */
  | { state: 'refused'; reason: 'webgpu-unavailable' }
  | { state: 'refused'; reason: 'invalid-view'; error: string };
let startViewListener: ((outcome: StartViewOutcome) => void) | null = null;
/** An outcome reached before the (lazily loaded) bridge listened; handed over when it does. */
/** At most this many are kept; the oldest goes first. A page runs one or two configured requests, so it is ample. */
const MAX_UNDELIVERED = 4;
const undelivered: StartViewOutcome[] = [];
/** The window-message bridge hears the outcome (one listener; the bridge is the only caller). */
export function onStartView(listener: ((outcome: StartViewOutcome) => void) | null): void {
  startViewListener = listener;
  // Every outcome reached before the bridge listened, in order: a second one never overwrites the first.
  if (listener) for (const outcome of undelivered.splice(0)) listener(outcome);
}
function deliverStartView(outcome: StartViewOutcome): void {
  if (startViewListener) startViewListener(outcome);
  else { undelivered.push(outcome); if (undelivered.length > MAX_UNDELIVERED) undelivered.shift(); }
}
/** Its return value is ignored, except that a returned promise's rejection is logged. */
export type HostViewSavedListener = (event: HostViewSavedEvent) => unknown;

const listeners = new Set<HostViewSavedListener>();
const availability = new Set<() => void>();

const asError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

/** Register a listener for saved views. While one is registered the viewer offers "Save view". */
export function onViewSaved(listener: HostViewSavedListener): () => void {
  listeners.add(listener);
  for (const notify of [...availability]) notify();
  return () => {
    listeners.delete(listener);
    for (const notify of [...availability]) notify();
  };
}

/** Whether a host listens for saved views (the "Save view" command is offered only then). */
export const hostViewSaveAvailable = (): boolean => listeners.size > 0;

/** For `useSyncExternalStore`: called when `hostViewSaveAvailable` may have changed. */
export function subscribeHostViewSave(notify: () => void): () => void {
  availability.add(notify);
  return () => { availability.delete(notify); };
}

/** The only dynamic import here, through a trampoline that keeps the runtime's preload list out of the eager chunk. */
const loadRuntime = () => import('./host-view-load').then(({ loadHostViewRuntime }) => loadHostViewRuntime());
let runtime = loadRuntime;
/** Tests stand in a runtime chunk that fails to load. */
export function setHostViewRuntimeLoaderForTests(loader: typeof loadRuntime | null): void {
  runtime = loader ?? loadRuntime;
}

/** The current view, in the shape `applyView` and `open.view` accept. Rejects before the renderer is ready. */
export function captureView(): Promise<HostSavedView> {
  return runtime().then(({ captureHostView }) => captureHostView()).then(({ view }) => view);
}

/**
 * The "Save view" command. When its chunk cannot load, every listener hears the failure (as from
 * `saveViewToHost`) and the promise rejects, which the command shows as a failed save.
 */
export function saveViewFromCommand(): Promise<void> {
  return runtime().then(({ runSaveHostView }) => runSaveHostView(), (err: unknown) => {
    const error = asError(err);
    deliverSaved({ ok: false, error });
    throw error;
  });
}

/**
 * Apply a view once loads in progress have settled (so a load's own camera
 * fit cannot replace it), at once otherwise. The view is checked first; a
 * malformed one rejects with a `HostViewError`.
 */
export function applyView(view: unknown): Promise<HostViewApplyReport> {
  let parsed: HostSavedView;
  try { parsed = parseHostSavedView(view); } catch (err) { return Promise.reject(asError(err)); }
  return runtime().then(({ applyHostViewAfterLoad }) => applyHostViewAfterLoad(parsed)).then((report) => report!);
}

const listenerFailed = (err: unknown) => { console.error('[host view] listener failed', err); };

function deliver(listener: HostViewSavedListener, event: HostViewSavedEvent): void {
  try {
    const result = listener(event);
    if (result instanceof Promise) result.catch(listenerFailed);
  } catch (err) {
    listenerFailed(err);
  }
}

/** The "Save view" action: capture the current view and hand it to every listener. */
export async function saveViewToHost(): Promise<HostViewSavedEvent> {
  let event: HostViewSavedEvent;
  try { event = { ok: true, ...(await runtime().then(({ captureHostView }) => captureHostView())) }; } catch (err) {
    console.error('[host view] the view could not be captured', err);
    event = { ok: false, error: asError(err) };
  }
  return deliverSaved(event);
}

function deliverSaved(event: HostViewSavedEvent): HostViewSavedEvent {
  const frozen = Object.freeze(event);
  for (const listener of [...listeners]) deliver(listener, frozen);
  return frozen;
}

/**
 * Apply the configuration's `open.view` after the models it came with have
 * loaded. The autoload calls it only for the request that carried the view,
 * so a newer model request (a file the user opened) never gets it.
 */
/** Report a start view that ends without being applied (superseded first, or its load failed). */
export function reportStartView(outcome: StartViewOutcome): void {
  console.info('[viewer config] open.view', outcome);
  deliverStartView(outcome);
}

/**
 * One configured start view's bookkeeping: every way its load can end
 * reports exactly one outcome. `loaded` applies the view (or reports it
 * dropped when the models are no longer the request's); `failed`, `dropped`
 * and `refused` end it without applying. Later calls do nothing.
 */
export function trackStartView(view: HostSavedView | undefined, scope: () => StartViewScope) {
  let settled = !view;
  const end = (outcome: StartViewOutcome) => { if (!settled) { settled = true; reportStartView(outcome); } };
  return {
    loaded: (): void => {
      if (settled || !view) return;
      if (scope().state === 'none') { end({ state: 'dropped' }); return; }
      settled = true;
      void applyStartView(view, scope);
    },
    failed: (error: unknown): void => end({ state: 'failed', error: asError(error).message }),
    dropped: (): void => end({ state: 'dropped' }),
    refused: (): void => end({ state: 'refused', reason: 'webgpu-unavailable' }),
  };
}

export function applyStartView(view: HostSavedView, scope: () => StartViewScope): Promise<StartViewOutcome> {
  let applied: StartViewScope = { state: 'none' };
  // The scope is read again once the loads settled: that is what the view is applied to.
  const isCurrent = () => (applied = scope()).state !== 'none';
  return runtime().then(({ applyHostViewAfterLoad }) => applyHostViewAfterLoad(view, isCurrent)).then(
    (report): StartViewOutcome => report && applied.state !== 'none'
      ? { state: applied.state, missingSlots: applied.state === 'partial' ? applied.missingSlots : [], ...report }
      : { state: 'dropped' },
    (err: unknown): StartViewOutcome => ({ state: 'failed', error: asError(err).message }),
  ).then((outcome) => {
    // Never reported as complete when a slot is missing; the slots keep their own failure rows.
    if (outcome.state === 'complete') deliverStartView(outcome);
    else reportStartView(outcome);
    return outcome;
  });
}

export function resetHostViewsForTests(): void {
  runtime = loadRuntime;
  listeners.clear();
  startViewListener = null;
  undelivered.length = 0;
}
