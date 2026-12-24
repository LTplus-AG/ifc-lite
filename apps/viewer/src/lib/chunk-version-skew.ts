/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Recover from JS/CSS "deployment skew": a tab open across a production deploy
 * holds an entry chunk whose lazy imports point at content-hashed asset URLs the
 * new deploy rotated away. The lazy `import()` then 404s and Vite dispatches
 * `vite:preloadError`. The asset is gone for good, so the only fix is to reload
 * the document and pull the current deployment's HTML plus its fresh asset URLs.
 *
 * This is the JS sibling of ./wasm-version-skew.ts, which does the same for the
 * `ifc-lite_bg.wasm` engine binary (fetched inside a worker, so invisible to
 * `vite:preloadError`).
 *
 * ## Why `preventDefault()` is not a free "we own the recovery" switch
 *
 * Vite's generated preload helper calls its error handler from TWO places:
 *
 * ```js
 * function handlePreloadError(err) {
 *   const e = new Event('vite:preloadError', { cancelable: true });
 *   e.payload = err;
 *   window.dispatchEvent(e);
 *   if (!e.defaultPrevented) throw err;      // <-- preventDefault() => returns undefined
 * }
 * return promise.then((res) => {
 *   for (const item of res || []) {
 *     if (item.status !== 'rejected') continue;
 *     handlePreloadError(item.reason);       // arm 1: a CSS <link> preload failed
 *   }
 *   return baseModule().catch(handlePreloadError); // arm 2: the import itself failed
 * });
 * ```
 *
 * In **arm 1** suppressing the throw is harmless and useful: Vite carries on to
 * call `baseModule()`, so a stylesheet that merely failed to warm the cache
 * cannot fail the import on its own.
 *
 * In **arm 2** the handler's return value *is* the resolved module namespace.
 * Calling `preventDefault()` there makes a failed `import()` **resolve with
 * `undefined`** instead of rejecting - and because `window.location.reload()` is
 * asynchronous, every consumer awaiting that chunk keeps running for the
 * hundreds of milliseconds before the navigation commits, dereferencing
 * `undefined`:
 *
 *   - `React.lazy(() => import(...))` -> `_result.default` ->
 *     `TypeError: Cannot read properties of undefined (reading 'default')` - an
 *     UNCAUGHT render-phase throw that tears the tree down (issue #1941)
 *   - `const { fn } = await import(...)` ->
 *     `TypeError: Cannot destructure property 'fn' of '(intermediate value)' as
 *     it is undefined.` (issue #1938)
 *   - `import('maplibre-gl').then(ml => new ml.Map(...))` ->
 *     `TypeError: Cannot read properties of undefined (reading 'Map')`, which
 *     LocationMap's GPU `try/catch` then misread as a WebGL failure and latched
 *     for the session (issue #1926)
 *
 * None of those describe what went wrong, none are actionable, and each new
 * call site mints a fresh error-tracking issue. So: `preventDefault()` only on
 * arm 1. On arm 2 the import is left to reject, which is both the truth and the
 * shape every call site already handles - a React error boundary for `lazy`, a
 * `catch` at the await sites.
 *
 * The reload is still ours: only onto a newer version and only with nothing open
 * (./missing-file.ts, #14702), and still bounded: debounced per tab, and refused
 * outright when the attempt cannot be recorded (a permanently-missing chunk
 * would otherwise reload forever). What the rejection costs us is telemetry
 * noise from an outcome the user never sees - handled by
 * {@link shouldSuppressChunkSkewNoise} below rather than by lying to the module
 * graph.
 */
import { reloadKeepingOpenModels } from './reload-resume.js';
import { isCssPreloadFailure } from './chunk-load-error.js';
import { recoverMissingFile } from './missing-file.js';
import { isStaleDeploymentError, reportOfflineChunkFailure, reportStaleDeployment } from './stale-deployment.js';

/**
 * sessionStorage key holding the epoch-ms of the last chunk-skew reload.
 *
 * A TIMESTAMP, not a counter. The counter this replaces was reset on every mount
 * ("the entry executed, so the prior reload succeeded"), which is sound for the
 * ENTRY chunk that `index.html`'s boot watchdog guards, but not for a LAZY one:
 * the entry always executes, and the lazy chunk is not even requested until
 * after mount. The budget was therefore always fresh by the time the failure
 * happened, so a permanently-missing chunk (a genuinely broken deploy, a proxy
 * blocking the asset) reloaded in a tight loop on a blank page rather than
 * surfacing after one try. Reproduced in a browser against a 404ing lazy chunk.
 *
 * Debouncing on time fixes that and keeps the property the counter was there
 * for: a successful reload lands well inside the window, so it is never spent
 * twice on one skew, while a genuinely new deploy later in a long session still
 * gets to recover. Same policy, same reasoning as ./wasm-version-skew.ts.
 */
const RELOAD_TS_KEY = 'ifclite:chunk-skew-reload-ts';

/**
 * Minimum gap between chunk-skew reloads in one tab. Matches the wasm sibling:
 * long enough that one skew cannot spend two reloads, short enough that a second
 * deploy during a long session can still self-heal.
 */
const RELOAD_DEBOUNCE_MS = 60_000;

/** The `vite:preloadError` event, which carries the underlying error on `payload`. */
export interface VitePreloadErrorEvent extends Event {
  payload?: unknown;
}

export interface ChunkSkewDeps {
  now: () => number;
  reload: () => void;
  isReloadPending: (now: number) => boolean;
  /** Has a chunk-skew reload already run inside the debounce window? */
  hasRecentReload: (now: number) => boolean;
  /** Persist the attempt. Returning false VETOES the reload (storage unavailable). */
  rememberReload: (now: number) => boolean;
  /** Record that a reload is in flight, so consequential exceptions can be dropped. */
  markReloadPending: (now: number) => void;
  /** The reload was refused: ask the user to reload instead (#10684). */
  reportRefused: (reason: 'offline' | 'reload-unavailable') => void;
  reportIfReloadStalls?: () => void;
}

const defaultDeps: ChunkSkewDeps = {
  now: () => Date.now(),
  isReloadPending: (now) => isWithinReloadWindow(now, reloadPendingSince),
  reload: () => reloadKeepingOpenModels('automatic'),
  reportIfReloadStalls: () => {
    // A completed reload discards this timer. Only broken imports need a
    // manual recovery action if the original page stays open.
    if (noticeForReload === reloadPendingSince) return;
    noticeForReload = reloadPendingSince;
    afterChunkReloadWindow(() => {
      if (isOffline()) reportOfflineChunkFailure();
      else reportStaleDeployment();
    });
  },
  hasRecentReload: (now) => {
    try {
      const raw = sessionStorage.getItem(RELOAD_TS_KEY);
      if (raw == null) return false;
      const ts = Number(raw);
      // `elapsed >= 0` is not pedantry: a stored timestamp in the FUTURE (an NTP
      // correction, a VM resume, a user changing the clock) makes `elapsed`
      // negative, which satisfies the `<` on its own and would pin this tab at
      // "recently reloaded" until wall time caught up - disabling skew recovery
      // for hours. Treat a future stamp as stale and allow the reload. Matches
      // the same guard in shouldSuppressChunkSkewNoise below.
      const elapsed = now - ts;
      return Number.isFinite(ts) && elapsed >= 0 && elapsed < RELOAD_DEBOUNCE_MS;
    } catch (err) {
      // Private mode / sandboxed frame / "block all cookies". Treated as
      // "recently reloaded" so the reload is refused: rememberReload would fail
      // too, and an unrecordable attempt must never be performed.
      console.warn('[chunk-reload] sessionStorage unreadable; letting preload error surface', err);
      return true;
    }
  },
  rememberReload: (now) => {
    try {
      sessionStorage.setItem(RELOAD_TS_KEY, String(now));
      // Confirm the write actually stuck: some embedders accept `setItem` and
      // silently discard it, which would leave the reload unbounded.
      return sessionStorage.getItem(RELOAD_TS_KEY) === String(now);
    } catch (err) {
      console.warn('[chunk-reload] sessionStorage unwritable; letting preload error surface', err);
      return false;
    }
  },
  markReloadPending: (now) => {
    reloadPendingSince = now;
  },
  reportRefused: (reason) => {
    if (reason === 'offline') reportOfflineChunkFailure();
    else reportStaleDeployment();
  },
};

/** What the handler decided, exposed for tests and for the caller's own logging. */
export type ChunkSkewOutcome =
  /** The error surfaces, with a reload notice for chunk-load failures. */
  | 'surfaced'
  /** A reload was triggered or is already in flight. */
  | 'reloaded';

/**
 * Spend the reload budget on one `vite:preloadError`, once a newer version is known
 * to be live and nothing is open. Exported with injectable deps so the policy is
 * unit-testable without a real `window`.
 */
export function handlePreloadError(
  event: VitePreloadErrorEvent,
  deps: ChunkSkewDeps = defaultDeps,
): ChunkSkewOutcome {
  // Arm 1 only (see the module doc): suppressing Vite's re-throw here keeps a
  // failed stylesheet preload from failing an import that would have succeeded.
  // Decided BEFORE the reload budget, because it is about what the import
  // resolves to, not about whether we reload.
  const css = isCssPreloadFailure(event.payload);
  if (css) event.preventDefault();
  return reloadWithinBudget(deps, !css);
}

/** The check that decides whether a reload follows. */
let deciding: Promise<unknown> | null = null;

/** A lazy chunk did not load. Reloads, asks, or says it is unavailable, unless the caller says that itself (./missing-file.ts). */
export function recoverChunkLoad(failure: unknown, shownByCaller = false): void {
  decideReload(failure, true, () => { reloadWithinBudget(defaultDeps, true); }, shownByCaller);
}

function decideReload(failure: unknown, needsNotice: boolean, reload: () => void, shownByCaller = false): void {
  const decision = recoverMissingFile({ failure, reload, shownByCaller, silent: !needsNotice })
    .finally(() => { if (deciding === decision) deciding = null; });
  deciding = decision;
}

/** Apply the same reload budget to Vite events and recognized lazy rejections. */
function reloadWithinBudget(deps: ChunkSkewDeps, needsNotice: boolean): ChunkSkewOutcome {
  const now = deps.now();
  if (isOffline()) {
    if (needsNotice) deps.reportRefused('offline');
    return 'surfaced';
  }
  if (deps.isReloadPending(now)) {
    if (needsNotice) deps.reportIfReloadStalls?.();
    return 'reloaded';
  }
  if (deps.hasRecentReload(now) || !deps.rememberReload(now)) {
    if (needsNotice) deps.reportRefused('reload-unavailable');
    return 'surfaced';
  }

  deps.markReloadPending(now);
  if (needsNotice) deps.reportIfReloadStalls?.();
  deps.reload();
  return 'reloaded';
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

// ── Telemetry noise suppression ─────────────────────────────────────────────
// Between `reload()` and the navigation actually committing, the document keeps
// running: pending microtasks resolve, React commits a frame, timers fire. Every
// consumer still waiting on the chunk that just 404'd fails in that window. Those
// failures are consequences of a condition we have ALREADY fixed - the tab is
// about to come back on fresh assets - so they are pure noise, and each distinct
// call site mints its own error-tracking issue (and its own auto-filed GitHub
// issue) for the same one bug. That is how #1926, #1938 and #1941 arrived as
// three unrelated-looking TypeErrors.
//
// The gate is TIME, not message matching, and deliberately so: the consequences
// carry arbitrary messages ("Cannot read properties of undefined (reading
// 'Map')") that share no vocabulary with the cause, so any matcher would have to
// enumerate call sites and would silently rot as new ones are added.
//
// Two properties keep this from hiding real breakage:
//   - The flag lives in MODULE MEMORY, never in storage, so it cannot outlive
//     the document. A reload always lands with a clean slate.
//   - It is only ever set on the path that actually reloads. When the budget is
//     spent (`surfaced`) - i.e. a reload already failed to fix this, the
//     genuinely-broken-deploy case - nothing is suppressed and every exception
//     reaches error tracking, which is exactly when we need to hear about it.
let reloadPendingSince: number | null = null;
let noticeForReload: number | null = null;

/** One reload serves every missing file: ./wasm-version-skew.ts shares the mark (#14702). */
export const pendingReload = {
  isPending: defaultDeps.isReloadPending,
  mark: defaultDeps.markReloadPending,
  reportIfStalled: () => defaultDeps.reportIfReloadStalls?.(),
};

/**
 * Upper bound on the suppression window. `reload()` normally commits in tens of
 * milliseconds, but a `beforeunload` prompt or a slow server can stretch it  -
 * and if the navigation is cancelled outright it would never end at all. After
 * this long, errors surface again even though the flag was set.
 */
const RELOAD_SUPPRESSION_WINDOW_MS = 10_000;

export interface ChunkSkewNoiseDeps {
  now: () => number;
  reloadPendingSince: () => number | null;
}

const defaultNoiseDeps: ChunkSkewNoiseDeps = {
  now: () => Date.now(),
  reloadPendingSince: () => reloadPendingSince,
};

/**
 * Decide whether a captured PostHog event is collateral from an in-flight
 * chunk-skew reload and should be dropped. Returns `true` to DROP.
 *
 * Only `$exception` events are eligible: a `$pageleave` or a product event fired
 * in the same window is still true and still worth having.
 */
export function shouldSuppressChunkSkewNoise(
  event: { event?: string; properties?: Record<string, unknown> } | null,
  deps: ChunkSkewNoiseDeps = defaultNoiseDeps,
): boolean {
  if (!event || event.event !== '$exception') return false;
  return isWithinReloadWindow(deps.now(), deps.reloadPendingSince());
}

function isWithinReloadWindow(now: number, since: number | null): boolean {
  if (since === null) return false;
  const elapsed = now - since;
  // A clock that jumped backwards would make `elapsed` negative and suppress
  // indefinitely; treat anything outside the forward window as "not pending".
  return elapsed >= 0 && elapsed < RELOAD_SUPPRESSION_WINDOW_MS;
}

/** Run only if the tab remains open: no reload was decided, or its suppression window expired. */
export function afterChunkReloadWindow(callback: () => void): void {
  if (deciding) {
    void deciding.then(() => afterChunkReloadWindow(callback));
    return;
  }
  const now = Date.now();
  const since = reloadPendingSince;
  if (since !== null && isWithinReloadWindow(now, since)) {
    setTimeout(callback, RELOAD_SUPPRESSION_WINDOW_MS - (now - since));
  } else {
    callback();
  }
}

let optionalImports = 0;
const handledOptionalFailures = new Set<unknown>();

/** An optional chunk has an in-page fallback. Its own caller handles the import failure. */
export async function importOptionalChunk<T>(load: () => Promise<T>, report: (error: unknown) => void): Promise<T | null> {
  optionalImports++;
  try {
    return await load();
  } catch (error) {
    handledOptionalFailures.add(error);
    setTimeout(() => handledOptionalFailures.delete(error), 0);
    report(error);
    return null;
  } finally {
    optionalImports--;
  }
}

let installed = false;

/**
 * Wire the `vite:preloadError` recovery. Idempotent; call once at app boot. No-op
 * outside a browser window (SSR / tests without a DOM).
 *
 * Complements the inline boot self-heal in `index.html`, which handles the ENTRY
 * chunk failing to load; this handles a LAZY chunk (exporters / ids / bcf /
 * sandbox ...) 404ing after a newer deploy ships fresh hashes mid-session.
 */
export function installChunkVersionSkewRecovery(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('vite:preloadError', (event) => {
    const failure = event as VitePreloadErrorEvent;
    const css = isCssPreloadFailure(failure.payload);
    // Now, not after the check below: Vite reads it as soon as this returns.
    if (css) event.preventDefault();
    // Vite reports every import that rejects, also a module that arrived and then threw. That is a bug, not a missing file.
    if (!isStaleDeploymentError(failure.payload)) return;
    const recover = () => decideReload(failure.payload, !css, () => { handlePreloadError(failure); });
    if (optionalImports && !css) {
      // Vite dispatches before rejecting the import. Give the optional caller's
      // catch a turn to claim this exact error without swallowing Vite's rejection.
      setTimeout(() => {
        if (!handledOptionalFailures.has(failure.payload)) recover();
      }, 0);
      return;
    }
    recover();
  });
}

/** Test-only: reset the install guard and the in-flight reload flag. */
export function __resetChunkVersionSkewForTests(): void {
  installed = false;
  reloadPendingSince = null;
  deciding = null;
}

/**
 * Test-only: drive the module-private in-flight flag directly.
 *
 * The flag is normally set by {@link handlePreloadError} through its default
 * deps, which need a real `window` and `sessionStorage`. This lets the
 * `before_send` wiring in ./analytics.ts be tested for what it actually has to
 * guarantee - that the gate is CONNECTED - without a DOM.
 */
export function __setChunkReloadPendingForTests(now: number | null): void {
  reloadPendingSince = now;
}
