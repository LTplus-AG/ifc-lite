/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one way to give the event loop a turn (#12214). Never hand-roll a copy;
 * `scripts/check-yield-copies.mjs` fails the build on one.
 *
 * Four variants, because the difference is observable:
 *
 * - {@link yieldForPaint}: the default for UI-thread work loops and for a
 *   yield before long synchronous work. A `setTimeout(0)` timer while the tab
 *   is visible (and wherever there is no document: Node, workers), which lets
 *   the browser paint and keeps fake-timer tests working; `yieldToTask` while
 *   hidden, where nothing paints and timers are throttled to >= 1 s. A
 *   MessageChannel task still lets queued timers (aborts, deadlines) run, which
 *   scheduler.yield continuations can starve; with scheduler.yield a heavy BVH
 *   build painted no frame at all.
 * - {@link yieldToEventLoop}: `scheduler.yield()` where the host has it. Its
 *   continuation resumes AHEAD of tasks already queued, so input gets handled
 *   but a loop yielding through it can starve React renders and animation
 *   frames. Use it for CPU work no UI update waits on between slices. Where
 *   scheduler.yield is missing it falls back to `yieldToTask`, or to the
 *   fallback passed in: `yieldToEventLoop(yieldToTimer)` keeps a timer there.
 * - {@link yieldToTask}: a fresh normal-priority MessageChannel task.
 *   Everything posted before it the same way, React's scheduled renders
 *   included, runs first; no timer clamp and no hidden-tab throttling. Not
 *   advanced by fake timers.
 * - {@link yieldToTimer}: a plain `setTimeout(0)` task, also while hidden. For
 *   a step that must run after a timer someone already queued: timers fire in
 *   order, while a MessageChannel task or a scheduler.yield continuation can
 *   overtake them, so an abort armed with a 0 ms timer could be missed.
 */

type SchedulerHost = typeof globalThis & {
  scheduler?: { yield?: () => Promise<void> };
};

/**
 * Yield, resuming ahead of already-queued tasks where `scheduler.yield()`
 * exists; otherwise `fallback` (a MessageChannel task unless one is given).
 */
export function yieldToEventLoop(fallback: () => Promise<void> = yieldToTask): Promise<void> {
  const scheduler = (globalThis as SchedulerHost).scheduler;
  if (typeof scheduler?.yield === 'function') return scheduler.yield();
  return fallback();
}

/**
 * Yield behind already-posted MessageChannel tasks (React renders), without
 * timer clamping or hidden-tab throttling.
 */
export function yieldToTask(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return yieldToTimer();
  return new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      // Close both ports: an open MessagePort holds a libuv handle in Node,
      // and leaking one per yield kept the CLI alive after it printed results.
      channel.port1.close();
      channel.port2.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

/** Yield behind every timer already queued. Clamped when nested and throttled in a hidden tab. */
export function yieldToTimer(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** Yield so the browser can paint: a timer while visible, {@link yieldToTask} while the tab is hidden. */
export function yieldForPaint(): Promise<void> {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return yieldToTask();
  return yieldToTimer();
}
