/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot and main-thread quiescence for `load-scoreboard.mjs` timing samples.
 *
 * - The boot tail (welcome WebGL scene, WebGL capability probe, WebGPU renderer
 *   init, wasm prewarm) runs long tasks after the file input exists. Arming
 *   the load clock inside it queued the input event behind 1-3 s of boot work
 *   in about 10% of opens. `waitShellQuiet` arms only once no long task has run
 *   for `quietMs`, and reports boot (time to a quiet shell) as its own metric.
 * - `?perfTrace=1` switches the realm-wide perf counters on, and with them a
 *   walk of every worker message payload on the main thread (about 0.5 s on a
 *   Holter cold load). Timing samples pre-install a disabled registry, so spans
 *   (which readiness needs) stay on and the main-thread byte accounting stays
 *   off. Workers enable their own counters on the trace-enable message; that
 *   sender-side cost stays (off the main thread).
 * - `waitUiQuiet` reports when the main thread first stays free of long tasks
 *   for `quietMs` after readiness, so UI work deferred past the settle event is
 *   still visible to the scoreboard.
 */

import { CDP_TIMEOUT_MS, withTimeout } from './load-scoreboard-launch.mjs';
import { UI_QUIET_CAP_MS } from './load-scoreboard-stats.mjs';

/** Init script (arg: { countersOff }): record long tasks from boot; optionally disable perf counters. */
export function BOOT_OBSERVERS({ countersOff }) {
  globalThis.__benchLongTasks = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) globalThis.__benchLongTasks.push([e.startTime, e.duration]);
    }).observe({ type: 'longtask', buffered: true });
  } catch { /* no longtask support: quiescence then waits on the renderer only */ }
  // App-shell ready: the moment the store and the file input both exist, stamped in page (not when a poll notices).
  const stampShell = () => {
    if (globalThis.__benchShellAt === undefined && globalThis.__ifc_lite_viewer_store__ && document.getElementById('file-input-open')) {
      globalThis.__benchShellAt = performance.now();
    }
    return globalThis.__benchShellAt !== undefined;
  };
  const watchShell = () => {
    if (stampShell()) return;
    const mo = new MutationObserver(() => { if (stampShell()) mo.disconnect(); });
    mo.observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.documentElement) watchShell(); else document.addEventListener('DOMContentLoaded', watchShell, { once: true });
  if (countersOff) {
    const key = Symbol.for('ifc-lite.perf-counters');
    globalThis[key] = { get enabled() { return false; }, enable() {}, add() {}, read: () => ({}), drain: () => null };
    globalThis.__benchCountersOff = true;
  }
}

function shellState() {
  const tasks = globalThis.__benchLongTasks ?? [];
  const lastEnd = tasks.reduce((m, [s, d]) => Math.max(m, s + d), 0);
  return { now: performance.now(), lastLongTaskEnd: lastEnd, longTaskMs: tasks.reduce((a, [, d]) => a + d, 0), longTasks: tasks.length,
    rendererReady: Boolean(globalThis.__ifc_lite_render_stats__?.()?.adapter), countersOff: Boolean(globalThis.__benchCountersOff) };
}

/** waitShellQuiet's in-page cap: callers that bound the whole wait add their margin to it. */
export const SHELL_QUIET_CAP_MS = 15000;

/**
 * Wait until no long task ran for `quietMs`. Page clock = ms since navigation start.
 * The viewport's renderer (and its debug hooks) mounts with the first load, so
 * renderer readiness is recorded, not required.
 *
 * Longtask entries arrive asynchronously, so a poll of them can run after a task
 * ended but before it is reported, and arm right after it (14-35 ms after the
 * welcome mark's 1.5 s block in 9/15 picks on main d45ace6b65). The quiet is
 * therefore watched in the page ({@link watchQuietInPage}): a timer ticks every
 * `tickMs`, and a gap of `maxGapMs` (45) or more between ticks means the main
 * thread was blocked: a long task is 50 ms or more, so any long task makes a gap
 * of at least 50 ms wherever it falls between two ticks. That restarts the
 * window at once, reported or not (shorter busy spells may restart it too,
 * which only lengthens the wait before the timer). Reported entries count too. Timer ticks leave idle periods
 * free, so idle-started boot work is not held off by the wait.
 */
export async function waitShellQuiet(page, { quietMs = 1000, timeoutMs = SHELL_QUIET_CAP_MS, tickMs = 16, maxGapMs = 45 } = {}) {
  const first = await page.evaluate(shellState);
  const w = await page.evaluate(watchQuietInPage, { quietMs, timeoutMs, tickMs, maxGapMs });
  const s = await page.evaluate(shellState);
  return { shellQuietMs: w.armAbs, armAbs: w.armAbs, quietWaitMs: w.armAbs - first.now, rendererReady: s.rendererReady, timedOut: w.timedOut,
    lateTicks: w.lateTicks, bootLongTaskMs: s.longTaskMs, bootLongTasks: s.longTasks, countersOff: s.countersOff };
}

/**
 * In page (self-contained: it runs through page.evaluate): resolve at the first moment
 * the main thread was quiet for `quietMs`, observed directly by timer-tick gaps and by
 * reported longtask entries. The boot lane can also capture the task history
 * at that tick so its clock and entries come from one observation.
 */
export function watchQuietInPage({ includeTasks = false, quietMs = 1000, timeoutMs = 15000, tickMs = 16, maxGapMs = 45 } = {}) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    let windowStart = t0, prev = t0, lateTicks = 0;
    const tick = () => {
      const now = performance.now();
      if (now - prev >= maxGapMs) { windowStart = now; lateTicks++; }
      prev = now;
      const tasks = globalThis.__benchLongTasks ?? [];
      const lastEnd = tasks.reduce((m, [st, d]) => Math.max(m, st + d), 0);
      const quietFrom = Math.max(windowStart, lastEnd);
      if (now - quietFrom >= quietMs || now - t0 >= timeoutMs) {
        return resolve({ armAbs: now, timedOut: now - quietFrom < quietMs, lateTicks,
          ...(includeTasks ? { tasks: tasks.slice() } : {}) });
      }
      setTimeout(tick, tickMs);
    };
    setTimeout(tick, tickMs);
  });
}

/**
 * waitShellQuiet whose whole wait, over CDP (`cdp`), ends at its cap plus the CDP bound: a renderer busy past that
 * fails the caller, where a local run would mark it capped, since a Chrome that stopped answering looks the same from here.
 */
export function boundedShellQuiet(page, { cdp = false, capMs = SHELL_QUIET_CAP_MS, cdpTimeoutMs = CDP_TIMEOUT_MS } = {}) {
  const quiet = waitShellQuiet(page, { timeoutMs: capMs });
  return cdp ? withTimeout(quiet, capMs + cdpTimeoutMs, 'CDP shell-quiet wait') : quiet;
}

/** Read the completed long tasks on the page clock. */
export function readBenchLongTasks() {
  return globalThis.__benchLongTasks ?? [];
}

/**
 * The quiet the arm really had, read after the open from every long-task entry
 * (entries arrive asynchronously, so a poll can arm before a block that just
 * ended is reported). `quietAtArmMs` = page-clock ms from the end of the last long
 * task that ended at or before the arm to the arm (null: no long task before it);
 * `armInsideLongTask` = the arm fell inside a long task; `armedEarly` = less than
 * `quietMs` of real quiet. Measurement only: it never changes the arm.
 */
export function quietAtArm(tasks, armAbs, quietMs = 1000) {
  if (!Number.isFinite(armAbs)) return { quietAtArmMs: null, armInsideLongTask: null, armedEarly: null };
  let lastEnd = null, inside = false;
  for (const [start, dur] of tasks ?? []) {
    const end = start + dur;
    if (end <= armAbs) lastEnd = lastEnd === null ? end : Math.max(lastEnd, end);
    else if (start < armAbs) inside = true;
  }
  // An arm inside a long task had no quiet at all.
  const quiet = inside ? 0 : lastEnd === null ? null : armAbs - lastEnd;
  return { quietAtArmMs: quiet, armInsideLongTask: inside, armedEarly: inside || (quiet !== null && quiet < quietMs) };
}

/**
 * In page: the viewer's boot signal, read strictly. `__ifc_lite_boot_settled__`
 * must be a synchronous function returning exactly `true` or `false`; anything
 * else (a Promise, a string, 1) is reported by type, never coerced to settled.
 */
export function readBootSignal() {
  const f = globalThis.__ifc_lite_boot_settled__;
  if (typeof f !== 'function') return { kind: 'absent' };
  const v = f();
  if (v === true || v === false) return { kind: 'boolean', value: v };
  return { kind: 'invalid', type: v instanceof Promise ? 'Promise' : v === null ? 'null' : typeof v };
}

function signalError(signal) {
  return new Error(`boot-settled arm: __ifc_lite_boot_settled__() returned ${signal.type}, not a boolean (unverifiable)`);
}

/** waitBootSettled's cap: callers that bound the whole arm add their margin to it. */
export const BOOT_SETTLE_CAP_MS = 20000;

/**
 * `boot-settled` arm (the `-settled` lanes): wait until the viewer reports its idle
 * boot work finished (`__ifc_lite_boot_settled__() === true`, e.g. a warm-up before
 * the first file), bounded by `timeoutMs`. A missing input never reads as success:
 * a page without the hook fails the sample unless its side declares
 * `bootSignal: false` (a build with no idle boot work), a declared-absent side
 * that does expose it fails too, a non-boolean answer fails, and a wait that
 * never settles is unverifiable. The default arm never calls this.
 */
export async function waitBootSettled(page, { expectSignal = true, timeoutMs = BOOT_SETTLE_CAP_MS } = {}) {
  const started = Date.now();
  for (;;) {
    const signal = await page.evaluate(readBootSignal);
    if (signal.kind === 'absent') {
      if (expectSignal) throw new Error('boot-settled arm: the page exposes no __ifc_lite_boot_settled__(); declare `bootSignal: false` on a side whose build has no idle boot work');
      return { bootSettled: 'no signal (declared)', bootSettledWaitMs: 0 };
    }
    if (!expectSignal) throw new Error('boot-settled arm: the side declares `bootSignal: false`, but the page exposes __ifc_lite_boot_settled__()');
    if (signal.kind === 'invalid') throw signalError(signal);
    if (signal.value) return { bootSettled: true, bootSettledWaitMs: Date.now() - started };
    if (Date.now() - started >= timeoutMs) throw new Error(`boot-settled arm: idle boot work did not settle within ${timeoutMs} ms (unverifiable)`);
    await page.waitForTimeout(100);
  }
}

/**
 * The whole `boot-settled` arm: the signal, then the default quiet shell, then the
 * signal again, which must still be `true` at the arm (boot work that restarted
 * during the quiet wait fails the sample). The signal wait is outside the timed
 * interval: the clock starts at the change event, as in the default lanes.
 */
export async function armAfterBootSettled(page, { expectSignal = true, timeoutMs = BOOT_SETTLE_CAP_MS, shellTimeoutMs = SHELL_QUIET_CAP_MS } = {}) {
  const settled = await waitBootSettled(page, { expectSignal, timeoutMs });
  const quiet = await waitShellQuiet(page, { timeoutMs: shellTimeoutMs });
  let bootSettledAtArm = settled.bootSettled;
  if (expectSignal) {
    const signal = await page.evaluate(readBootSignal);
    if (signal.kind === 'invalid') throw signalError(signal);
    bootSettledAtArm = signal.kind === 'boolean' ? signal.value : 'absent';
    if (bootSettledAtArm !== true) throw new Error(`boot-settled arm: the signal was ${bootSettledAtArm} at the arm, after the quiet wait (boot work restarted)`);
  }
  return { ...quiet, ...settled, bootSettledAtArm };
}

/**
 * After readiness: the end of the last long task before the main thread first
 * stays quiet for `quietMs`, as ms after `originAbs` (page clock). Capped by `timeoutMs`.
 */
export async function waitUiQuiet(page, readyAbs, originAbs, { quietMs = 500, timeoutMs = UI_QUIET_CAP_MS } = {}) {
  const started = Date.now();
  for (;;) {
    const s = await page.evaluate(() => ({ now: performance.now(), tasks: globalThis.__benchLongTasks ?? [] }));
    const after = s.tasks.filter(([start, dur]) => start + dur > readyAbs);
    const lastEnd = Math.max(readyAbs, ...after.map(([start, dur]) => start + dur));
    const timedOut = Date.now() - started >= timeoutMs;
    if (s.now - lastEnd >= quietMs || timedOut) {
      return { uiQuietMs: lastEnd - originAbs, longTasksAfterReady: after.length, longTaskMsAfterReady: after.reduce((a, [, d]) => a + d, 0), uiQuietTimedOut: timedOut && s.now - lastEnd < quietMs };
    }
    await page.waitForTimeout(100);
  }
}
