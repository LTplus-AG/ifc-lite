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

export type { HostViewApplyReport } from './host-view-apply';

/** What a "Save view" hands the host, or why the view could not be captured. */
export type HostViewSavedEvent = { ok: true; view: HostSavedView } | { ok: false; error: Error };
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

/** The only dynamic import here (see host-view-runtime.ts). */
const runtime = () => import('./host-view-runtime');

/** The current view, in the shape `applyView` and `open.view` accept. Rejects before the renderer is ready. */
export function captureView(): Promise<HostSavedView> {
  return runtime().then(({ captureHostView }) => captureHostView());
}

/** The "Save view" command. */
export function saveViewFromCommand(): Promise<void> {
  return runtime().then(({ runSaveHostView }) => runSaveHostView());
}

/** Apply a view now. The view is checked first; a malformed one rejects with a `HostViewError`. */
export function applyView(view: unknown): Promise<HostViewApplyReport> {
  let parsed: HostSavedView;
  try { parsed = parseHostSavedView(view); } catch (err) { return Promise.reject(asError(err)); }
  return runtime().then(({ applyHostView }) => applyHostView(parsed));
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
  try { event = { ok: true, view: await captureView() }; } catch (err) {
    console.error('[host view] the view could not be captured', err);
    event = { ok: false, error: asError(err) };
  }
  const frozen = Object.freeze(event);
  for (const listener of [...listeners]) deliver(listener, frozen);
  return frozen;
}

/**
 * Apply the configuration's `open.view` after the models it came with have
 * loaded. The autoload calls it only for the request that carried the view,
 * so a newer model request (a file the user opened) never gets it.
 */
export function applyStartView(view: HostSavedView, isCurrent: () => boolean): Promise<void> {
  return runtime().then(({ applyHostViewAfterLoad }) => applyHostViewAfterLoad(view, isCurrent)).then(
    (report) => {
      if (!report) console.info('[viewer config] open.view not applied: another model was opened');
      else if (report.missingModels.length || report.missingElements) console.info('[viewer config] open.view applied in part', report);
    },
    (err: unknown) => { console.error('[viewer config] open.view could not be applied', err); },
  );
}

export function resetHostViewsForTests(): void {
  listeners.clear();
}
