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

import {
  isWasmAssetUnavailableError,
  WASM_ASSET_UNAVAILABLE_EVENT,
} from '@ifc-lite/geometry';
import { pendingReload } from './chunk-version-skew.js';
import { reloadKeepingOpenModels } from './reload-resume.js';
import { MISSING_WORKER_SCRIPT, recoverMissingFile } from './missing-file.js';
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

// Error tracking: while the reload is under way its failures are left out by `shouldSuppressChunkSkewNoise`
// (./chunk-version-skew.ts), which reads the shared `pendingReload`. Whenever the page stays they are reported.
