/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Recover from a missing engine binary or worker script. The usual cause is
 * "deployment skew": a tab that has been open across a production
 * deploy holds JS referencing a content-hashed `ifc-lite_bg-<hash>.wasm` that
 * the new deploy rotated away. The lazy fetch 404s (served as `text/plain`), so
 * `WebAssembly.instantiateStreaming` throws
 * `unsupported MIME type 'text/plain' … expected 'application/wasm'` and the
 * engine never initializes (issue #1363).
 *
 * That asset is gone for good, so a same-URL retry can't help — the only fix is
 * to reload the document so the browser pulls the current deployment's HTML and
 * its fresh asset URLs. A live version that lacks the file looks the same and is
 * not fixed by a reload, so ./missing-file.ts checks first, and never reloads
 * over open work (#14702). The `@ifc-lite/geometry` engine broadcasts
 * {@link WASM_ASSET_UNAVAILABLE_EVENT} when it hits this; we also watch the
 * global error channels as a backstop for any wasm asset (parser, direct
 * imports) that bubbles unhandled.
 *
 * The reload is debounced per tab so a genuinely broken deploy (where the new
 * assets are also unreachable) can't spin in a reload loop.
 */

import { safeStorageGet, safeStorageSet } from '@/utils/safeStorage';
import {
  isWasmAssetUnavailableError,
  isWorkerScriptSkewMessage,
  WASM_ASSET_UNAVAILABLE_EVENT,
} from '@ifc-lite/geometry';
import { pendingReload } from './chunk-version-skew.js';
import { reloadKeepingOpenModels } from './reload-resume.js';
import { MISSING_WORKER_SCRIPT, willReloadByItself, recoverMissingFile } from './missing-file.js';
import { reportStaleDeployment } from './stale-deployment.js';

/** sessionStorage key holding the epoch-ms of the last skew-triggered reload. */
const RELOAD_TS_KEY = 'ifclite:wasm-skew-reload-ts';

/**
 * Minimum gap between skew reloads in one tab. A successful reload fixes the
 * skew well within this window; a still-broken deploy is therefore allowed to
 * surface its error instead of looping. After the window elapses, a genuinely
 * new deploy later in a long session can recover again.
 */
const RELOAD_DEBOUNCE_MS = 60_000;

function recentlyReloaded(now: number): boolean {
  try {
    const raw = sessionStorage.getItem(RELOAD_TS_KEY);
    if (raw == null) return false;
    const ts = Number(raw);
    // A stored timestamp in the FUTURE (an NTP correction, a VM resume, a user
    // changing the clock) makes the difference negative, which satisfies the
    // `<` on its own and would pin this tab at "recently reloaded" until wall
    // time caught up, disabling wasm skew recovery for hours. Treat a future
    // stamp as stale. Same guard as ./chunk-version-skew.ts.
    const elapsed = now - ts;
    return Number.isFinite(ts) && elapsed >= 0 && elapsed < RELOAD_DEBOUNCE_MS;
  } catch {
    return false;
  }
}

function markReloaded(now: number): boolean {
  try {
    sessionStorage.setItem(RELOAD_TS_KEY, String(now));
    return true;
  } catch {
    // sessionStorage blocked (private mode / sandboxed embed without
    // allow-same-origin / "block all cookies"). If we cannot RECORD a reload
    // we must not PERFORM one: a permanent failure (CSP-blocked worker, proxy
    // rewriting assets) would otherwise reload on every occurrence with no
    // debounce at all. Mirrors the vite:preloadError policy in bootstrap.tsx.
    return false;
  }
}

export interface VersionSkewDeps {
  now: () => number;
  reload: () => void;
  hasRecentReload: (now: number) => boolean;
  /** Persist the reload attempt. Returning false VETOES the reload (storage unavailable). */
  rememberReload: (now: number) => boolean;
  /** The reload the page is already waiting for, whichever file asked for it. */
  pending?: { isPending: (now: number) => boolean; mark: (now: number) => void; reportIfStalled: () => void };
}

const defaultDeps: VersionSkewDeps = {
  now: () => Date.now(),
  pending: pendingReload,
  // Keep the open models: the boot reopens them (./reload-resume.ts).
  reload: () => reloadKeepingOpenModels('automatic'),
  hasRecentReload: recentlyReloaded,
  rememberReload: markReloaded,
};

/**
 * If `err` carries the stale-deployment WASM signature, reload the page once
 * (debounced per tab). Production calls it only once ./missing-file.ts found a
 * newer version live and nothing open. Returns `true` when a reload was triggered. Exposed with
 * injectable deps for unit testing; production callers omit `deps`.
 */
export function recoverFromWasmVersionSkew(
  err: unknown,
  deps: VersionSkewDeps = defaultDeps,
): boolean {
  if (!isWasmAssetUnavailableError(err)) return false;
  return attemptBoundedReload(deps);
}

/**
 * Reload for an event the geometry library ALREADY classified as version skew
 * (`detail.kind === 'worker-script'`): a worker script that failed to load
 * fires `onerror` with an EMPTY message, so re-running the message matcher
 * here would reject exactly the case the event exists for. The classification
 * is trusted; safety comes from the bounded reload policy instead — at most
 * one reload per debounce window, and none at all when the attempt cannot be
 * recorded. A rare false positive (a worker OOM-killed before its first post,
 * a CSP-blocked spawn) therefore costs one debounced reload, not a loop.
 */
export function recoverFromWorkerScriptSkew(deps: VersionSkewDeps = defaultDeps): boolean {
  return attemptBoundedReload(deps);
}

function attemptBoundedReload(deps: VersionSkewDeps): boolean {
  const now = deps.now();
  if (deps.pending?.isPending(now)) {
    deps.pending.reportIfStalled();
    return true;
  }
  if (deps.hasRecentReload(now)) return false;
  if (!deps.rememberReload(now)) return false;
  deps.pending?.mark(now);
  deps.pending?.reportIfStalled();
  deps.reload();
  return true;
}

function recoverIfWasmMissing(err: unknown): void {
  if (isWasmAssetUnavailableError(err)) recoverOrAsk(err, () => recoverFromWasmVersionSkew(err));
}

/** Reload refused (already spent in this window, or storage blocked): the notice asks the user instead (#5609). */
function recoverOrAsk(failure: unknown, attemptReload: () => boolean): void {
  void recoverMissingFile({ failure, reload: () => { if (!attemptReload()) reportStaleDeployment(); } });
}

let installed = false;

/**
 * Wire the event-driven + global-backstop recovery. Idempotent; call once at
 * app boot. No-op outside a browser window (SSR / tests without a DOM).
 */
export function installWasmVersionSkewRecovery(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  // Explicit signal from the geometry engine's init choke points. This covers
  // the common case where the app caught + reported the failure rather than
  // letting it bubble to the global handlers below.
  window.addEventListener(WASM_ASSET_UNAVAILABLE_EVENT, (event) => {
    const detail = (event as CustomEvent<{ message?: string; kind?: string }>).detail;
    if (detail?.kind === 'worker-script') recoverOrAsk(MISSING_WORKER_SCRIPT, () => recoverFromWorkerScriptSkew());
    else recoverIfWasmMissing(detail?.message ?? '');
  });

  // Backstop for any wasm asset error that bubbles unhandled — parser wasm,
  // direct `@ifc-lite/wasm` imports, third-party wasm, etc.
  window.addEventListener('unhandledrejection', (event) => {
    recoverIfWasmMissing(event.reason);
  });
  window.addEventListener('error', (event) => {
    recoverIfWasmMissing(event.error ?? event.message);
  });
}

/** Test-only: reset the install guard so the module can be re-wired. */
export function __resetWasmVersionSkewForTests(): void {
  installed = false;
}

// ── Telemetry noise suppression ──────────────────────────────────────────────
// A version-skew wasm error is AUTO-RECOVERED: the handlers above reload the tab
// onto fresh assets and the engine loads. But the exception is captured (by
// PostHog autocapture, or our own captureException in the load catch) BEFORE the
// reload navigates away, so a 100%-recovered condition still files an
// `$exception` — and every rotated hash mints more. The result is a permanently
// growing error-tracking issue for a class of failure the user never actually
// experiences.
//
// A page that stays (open work, or no newer version known yet, #14702) recovers nothing: its failures are reported.
//
// We drop that noise WITHOUT hiding a genuinely-stuck deploy (new assets also
// unreachable — CSP-blocked worker, a proxy rewriting every wasm to text/plain).
// The distinguisher is recurrence: a recovered skew fires once or twice then is
// gone; a genuine block keeps firing because the reload never fixes it. So we
// suppress only the first few skew exceptions within a short window and let the
// rest surface. The count decays, so a genuinely-new skew later in a long
// session (a second deploy) gets a fresh suppression budget rather than being
// mistaken for a persistent block.
const SKEW_NOISE_COUNT_KEY = 'ifclite:wasm-skew-noise-count';
const SKEW_NOISE_TS_KEY = 'ifclite:wasm-skew-noise-ts';
// Flood cap for the PRE-reload window only: several workers can each throw the
// same skew error in the tick before the reload navigates away. Anything after
// a reload is judged by hasRecentReload above, not by this count.
const SKEW_NOISE_SUPPRESS_MAX = 3;
// Reset the counter when the last skew was longer ago than this, so an unrelated
// later skew is judged on its own recurrence, not a stale count.
const SKEW_NOISE_RESET_MS = 5 * 60_000;

/** Extract the first exception message string from a PostHog `$exception` event. */
function exceptionMessageOf(
  event: { event?: string; properties?: Record<string, unknown> } | null,
): string | undefined {
  if (!event || event.event !== '$exception' || !event.properties) return undefined;
  const list = event.properties.$exception_list;
  if (Array.isArray(list)) {
    for (const e of list) {
      const v = (e as { value?: unknown })?.value;
      if (typeof v === 'string' && v) return v;
    }
  }
  const values = event.properties.$exception_values;
  if (Array.isArray(values) && typeof values[0] === 'string') return values[0];
  return undefined;
}

/** Storage-backed decaying counter of recent skew-noise exceptions. Injectable for tests. */
export interface SkewNoiseDeps {
  now: () => number;
  read: (key: string) => string | null;
  write: (key: string, value: string) => void;
  /** Has a skew-recovery reload already run recently, or will none follow? */
  hasRecentReload: (now: number) => boolean;
}

const defaultNoiseDeps: SkewNoiseDeps = {
  now: () => Date.now(),
  read: (key) => safeStorageGet(key, 'sessionStorage'),
  // No reload is coming, so nothing recovers and the user sees the failure.
  hasRecentReload: (now) => recentlyReloaded(now) || !willReloadByItself(),
  write: (key, value) => { safeStorageSet(key, value, 'sessionStorage'); },
};

/**
 * Decide whether a captured PostHog event is an auto-recovered wasm version-skew
 * exception that should be dropped as noise. Returns `true` to DROP.
 *
 * Safe defaults: a non-skew event is never dropped; if the recurrence counter
 * cannot be persisted (blocked storage) we do NOT suppress — better a little
 * noise than hiding a failure, and a storage-blocked tab never auto-reloads
 * anyway (it surfaces the error for a manual reload), so keeping it is correct.
 */
export function shouldSuppressWasmSkewNoise(
  event: { event?: string; properties?: Record<string, unknown> } | null,
  deps: SkewNoiseDeps = defaultNoiseDeps,
): boolean {
  const message = exceptionMessageOf(event);
  if (message === undefined) return false;
  // Two independent signatures, because the underlying recovery is
  // classified two different ways (#3533). `isWasmAssetUnavailableError`
  // matches the wasm-binary MIME/404 text (#1363). The worker-script variant
  // (`geometry-parallel.ts`'s pre-pass/process-worker `onerror` synthesizing
  // "…worker script failed to load (possibly a stale deployment)") carries
  // none of those tokens — it was classified by KIND on the
  // `WASM_ASSET_UNAVAILABLE_EVENT` the geometry library dispatched (trusted,
  // not re-matched, by `recoverFromWorkerScriptSkew` — see its own doc
  // comment). By the time the exception lands here only the message text
  // survives, so we need `isWorkerScriptSkewMessage` to recognize that same
  // recovered condition — without this, a worker-script skew reloads
  // correctly but still gets captured as if it were unhandled.
  if (!isWasmAssetUnavailableError(message) && !isWorkerScriptSkewMessage(message)) return false;

  const now = deps.now();

  // THE decisive signal: a recovery reload has already run for this episode and
  // we are STILL seeing the error, so the reload did not fix it — this is the
  // genuinely-stuck deploy (CSP-blocked worker, a proxy rewriting every wasm)
  // that must reach error tracking. Surface it immediately rather than spending
  // the suppression budget on it: a stuck user typically hits this once and
  // gives up, so counting it as "noise" would hide exactly the case this gate
  // exists to catch.
  if (deps.hasRecentReload(now)) return false;

  const lastTs = Number(deps.read(SKEW_NOISE_TS_KEY));
  const decayed = !Number.isFinite(lastTs) || now - lastTs > SKEW_NOISE_RESET_MS;
  const prior = decayed ? 0 : Number(deps.read(SKEW_NOISE_COUNT_KEY)) || 0;
  const count = prior + 1;

  // Persist the running count + timestamp, then confirm the write actually
  // stuck. A blocked store (private mode / sandboxed embed) would otherwise
  // pin the count at 1 forever and suppress EVERY skew exception — hiding a
  // genuine persistent block. If we can't bound the count across events we must
  // not suppress: a storage-blocked tab surfaces the error for a manual reload
  // (it never auto-reloads either, per the reload veto above), so keeping the
  // exception is the correct, consistent default.
  deps.write(SKEW_NOISE_COUNT_KEY, String(count));
  deps.write(SKEW_NOISE_TS_KEY, String(now));
  // BOTH reads must confirm. The timestamp is not incidental: if only it fails
  // to persist, every later call sees no `lastTs`, treats the episode as
  // decayed, resets the count to 1 and suppresses forever — the same runaway,
  // just reached through the decay branch instead of the counter.
  if (
    deps.read(SKEW_NOISE_COUNT_KEY) !== String(count) ||
    deps.read(SKEW_NOISE_TS_KEY) !== String(now)
  ) {
    return false;
  }

  return count <= SKEW_NOISE_SUPPRESS_MAX;
}

/** Test-only: clear the noise counter keys via the given deps. */
export function __resetWasmSkewNoiseForTests(deps: SkewNoiseDeps = defaultNoiseDeps): void {
  deps.write(SKEW_NOISE_COUNT_KEY, '0');
  deps.write(SKEW_NOISE_TS_KEY, '0');
}
