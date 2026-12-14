/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beginRenderTransition } from '../analytics-render.js';

/** The ribbon and palette read this without loading the Render host. */
let status: 'unavailable' | 'off' | 'on' = 'unavailable';
const listeners = new Set<() => void>();

export function readPhotorealStatus() { return status; }
export function photorealActive(): boolean { return status === 'on'; }
export function photorealAvailable(): boolean { return status !== 'unavailable'; }

export function subscribePhotoreal(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function publishPhotorealStatus(available: boolean, active: boolean): void {
  status = active ? 'on' : available ? 'off' : 'unavailable';
  notify();
}

/**
 * A start someone asked for that has not settled or been cancelled yet. The
 * ribbon, the panel's automatic start and every stop path share it, so a
 * quick second press stops a start in flight and any stop cancels one that
 * is still waiting for the controls chunk.
 */
let startRequest = 0;
let startPending = false;

function setStartPending(pending: boolean): void {
  if (startPending === pending) return;
  startPending = pending;
  notify();
}

/** Rendering, or a start on its way. Subscribers hear both change. */
export function photorealRequested(): boolean { return status === 'on' || startPending || panelOpening; }

/**
 * The ribbon opened the Render panel and its chunk is still loading. The
 * panel starts tracing as it mounts, so until then this counts as a start on
 * its way: a second press cancels it.
 */
let panelOpening = false;

export function notePhotorealPanelOpening(): void {
  if (panelOpening) return;
  panelOpening = true;
  notify();
}

/** Drop the opening mark: the panel went away before it mounted. */
export function clearPhotorealPanelOpening(): void { clearPanelOpening(); }

export function photorealPanelOpening(): boolean { return panelOpening; }

function clearPanelOpening(): void {
  if (!panelOpening) return;
  panelOpening = false;
  notify();
}

export type PhotorealStartOutcome = 'started' | 'empty' | 'failed' | 'cancelled';

/**
 * Start rendering once the controls chunk is loaded, unless a stop comes
 * first. `quietWhenEmpty` reports nothing-to-trace as 'empty' instead of a
 * notice, for a start that will try again on its own.
 */
export function requestPhotorealStart(options: { quietWhenEmpty?: boolean } = {}): Promise<PhotorealStartOutcome> {
  const finish = beginRenderTransition('trace');
  const ticket = ++startRequest;
  setStartPending(true);
  return import('./photoreal-controls.js')
    .then(
      (c) => (ticket === startRequest ? c.startRenderWithOutcome(options) : 'cancelled' as const),
      // The controls chunk itself failed (a network error, a deploy that
      // replaced it): a failed start, said so, not a quiet "stopped".
      async (error: unknown) => {
        // A start stopped meanwhile owes nobody a failure notice.
        if (ticket !== startRequest) return 'cancelled' as const;
        console.error('[photoreal] Render controls failed to load', error);
        const [{ toast }, { resolve: t }] = await Promise.all([
          import('@/components/ui/toast-store'), import('@/i18n/registry'),
        ]);
        if (ticket !== startRequest) return 'cancelled' as const;
        toast.error(t('ribbon.view.renderFailed', { reason: error instanceof Error ? error.message : String(error) }));
        return 'failed' as const;
      },
    )
    .then((outcome) => {
      const result = ticket === startRequest ? outcome : 'cancelled';
      finish(result);
      return result;
    }, (error: unknown) => {
      finish(ticket === startRequest ? 'failed' : 'cancelled');
      throw error;
    })
    .finally(() => { if (ticket === startRequest) setStartPending(false); });
}

/** The latest start request: any stop moves past it, so a start whose ticket is not this one is cancelled. */
export function photorealStartTicket(): number { return startRequest; }

/** Called by every stop: a pending start no longer counts as rendering. */
export function cancelPhotorealStartRequest(): void {
  startRequest++;
  setStartPending(false);
  clearPanelOpening();
}

/**
 * Stop rendering and cancel a pending start, without loading the Render
 * host just to stop nothing: the controls chunk is already loaded whenever a
 * host registered.
 */
export function stopPhotorealLazily(): void {
  // A switch back to an already prepared Live pipeline bypasses Live setup.
  const resume = photorealPanelShown() && photorealActive() && !startPending && liveStatus === 'ready'
    ? beginRenderTransition('live') : undefined;
  cancelPhotorealStartRequest();
  if (status === 'unavailable') return;
  // A start asked for after this stop (a quick re-press, a panel remount)
  // wins: stopping then would cancel it and leave rendering off.
  const ticket = startRequest;
  void import('./photoreal-controls.js').then((c) => {
    if (ticket !== startRequest) return resume?.('cancelled');
    c.stopRender();
    resume?.(photorealPanelShown() && liveStatus === 'ready' && !photorealActive() ? 'resumed' : 'cancelled');
  }).catch(() => {
    resume?.('failed');
    console.warn('[photoreal] Failed to stop render');
  });
}

let liveStatus: 'off' | 'preparing' | 'ready' | 'unsupported' = 'off';
export function readLiveStatus() { return liveStatus; }
export function publishLiveStatus(value: typeof liveStatus) {
  if (value === liveStatus) return;
  liveStatus = value;
  notify();
}

let holders = 0;
let autoStartSettled = false;

/**
 * Whether the shown Render panel's automatic start is settled: it ran,
 * failed, or the user chose Render or Stop. It lasts while any panel holds,
 * so a re-docked panel keeps a Stop; closing the panel clears it.
 */
export function photorealAutoStartSettled(): boolean { return autoStartSettled; }
export function settlePhotorealAutoStart(): void { autoStartSettled = true; }

/** Whether a Render panel is mounted (shown) right now. */
export function photorealPanelShown(): boolean { return holders > 0; }

/**
 * Keep rendering while a Render panel is mounted. Releasing the last hold
 * stops it, unless a panel takes a hold again in the same tick: a re-dock or
 * a StrictMode remount unmounts and mounts in one commit.
 */
export function holdPhotoreal(): () => void {
  holders++;
  if (holders === 1) notify();
  clearPanelOpening();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders--;
    setTimeout(() => {
      if (holders > 0) return;
      notify();
      autoStartSettled = false;
      stopPhotorealLazily();
    }, 0);
  };
}

export function __resetPhotorealStartForTests(): void { autoStartSettled = false; cancelPhotorealStartRequest(); }
