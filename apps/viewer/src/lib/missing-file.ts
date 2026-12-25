/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One rule for a file of this app that could not be loaded: a lazy chunk
 * (./chunk-version-skew.ts), an engine binary or a worker script
 * (./wasm-version-skew.ts), or a failure its caller caught (#14702).
 *
 * - A newer version is live and nothing is open: reload onto it, within the
 *   caller's reload budget.
 * - A newer version is live and something is open: ask the user to reload.
 * - The live version is this one, or that could not be found out: a reload
 *   cannot help, or might not. Nothing is reloaded and no reload is suggested;
 *   the user reads that the function is unavailable and keeps the open work.
 *
 * Every failure gets its message, also a repeat a second later.
 */

import { isWorkerScriptSkewMessage } from '@ifc-lite/geometry';
import { resolve as translate } from '@/i18n/registry';
import { refusal, type Refusal } from './refusal';
import { isChunkLoadError } from './chunk-load-error.js';
import { checkLiveVersion } from './live-version.js';
import { isStaleDeploymentError, reportMissingFile, reportOfflineChunkFailure, reportStaleDeployment, retractStaleDeployment } from './stale-deployment.js';

/** `reload`: the page reloads or its refusal is shown. `newer`, `offline`: a notice says what to do. */
export type MissingFileOutcome = 'reload' | 'newer' | 'unavailable' | 'offline';

/** Stands for a worker script the engine reported missing. No browser says which one. */
export const MISSING_WORKER_SCRIPT = Symbol('worker script missing');

export interface MissingFileOptions {
  /** What failed: the error, its text, or {@link MISSING_WORKER_SCRIPT}. Tells one failure from another. */
  failure?: unknown;
  /** Reload within a budget. Called only for a newer version with nothing open. Without it the notice asks. */
  reload?: () => void;
  /** The caller shows `failure` itself, so no notice repeats it. A newer version is still announced. */
  shownByCaller?: boolean;
  /** Nothing failed for the user (a stylesheet that only missed its preload): no notice at all. */
  silent?: boolean;
}

// ../components/StaleDeploymentNotice.tsx connects the store, so this module stays free of it.
// Until then everything counts as open: no reload takes away what nobody could look at. An app that
// never connects it has no notice either (the embedded viewer), so a failure there is its caller's to show.
let readOpenWork: (() => boolean) | null = null;
export function setOpenWorkSource(read: () => boolean): void {
  readOpenWork = read;
}

/** One failure often arrives twice, thrown to its caller and broadcast by the engine. The caller's message is enough. */
const shownByCallers = new Set<{ failure: unknown }>();

function isSameFailure(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return false;
  if (a === b) return true;
  const isWorker = (failure: unknown) => failure === MISSING_WORKER_SCRIPT || isWorkerScriptSkewMessage(failure);
  if (isWorker(a) || isWorker(b)) return isWorker(a) && isWorker(b);
  // One missing chunk is one error object, and two can read the same: Safari names no file.
  if (isChunkLoadError(a) || isChunkLoadError(b)) return false;
  // The engine broadcasts its text; what its caller catches may be wrapped.
  const [x, y] = [a, b].map((failure) => failure instanceof Error ? failure.message : String(failure));
  return x !== '' && y !== '' && (x.includes(y) || y.includes(x));
}

export async function recoverMissingFile({ failure, reload, shownByCaller = false, silent = false }: MissingFileOptions = {}): Promise<MissingFileOutcome> {
  const offline = (): boolean => {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) return false;
    if (!silent) reportOfflineChunkFailure();
    return true;
  };
  if (offline()) return 'offline';
  const shown = { failure };
  if (shownByCaller) shownByCallers.add(shown);
  try {
    const live = await checkLiveVersion();
    // Asked again: the connection may have dropped during the check, which then found out nothing.
    if (offline()) return 'offline';
    if (live === 'same') retractStaleDeployment();
    if (live !== 'newer') {
      if (!silent && !shownByCaller && ![...shownByCallers].some((other) => isSameFailure(failure, other.failure))) reportMissingFile();
      return 'unavailable';
    }
    // Asked after the check: a model may have been opened meanwhile.
    if (reload && readOpenWork && !readOpenWork()) {
      reload();
      return 'reload';
    }
    if (!silent) reportStaleDeployment();
    return 'newer';
  } finally {
    // A turn later: the other half of the same failure may be resolving from the same check.
    if (shownByCaller) setTimeout(() => shownByCallers.delete(shown), 0);
  }
}

/**
 * Whether a worker's `onerror` means that its script, or one that script imports, did not load: it did not arrive, or
 * what arrived is no usable script. Browsers fire the same plain event for both. Code that ran and crashed fires an
 * `ErrorEvent`, which has a `message` even if it says nothing.
 */
export function isMissingWorkerScript(event: Event): boolean {
  return !('message' in event);
}

/** The text for a caller that shows its own failure, or null when `err` is something else. */
export function describeMissingFile(err: unknown): string | null {
  if (!isStaleDeploymentError(err)) return null;
  void recoverMissingFile({ failure: err, shownByCaller: true });
  return translate('viewerShell.missingFile.message');
}

/** {@link describeMissingFile} for a caller that keeps the reason and words it when it is shown. */
export const missingFileRefusal = (err: unknown): Refusal | null =>
  describeMissingFile(err) === null ? null : refusal('viewerShell.missingFile.message');

/**
 * Load-failure routing for the model loader: `true` when a notice tells the user
 * what to do (a newer version, or no connection), so the caller skips its error
 * card. Otherwise the card reports the failure, worded by ./load-error-message.ts:
 * also in an app without the notice, where nobody else would say it (#14899).
 */
export async function surfaceStaleDeployment(err: unknown): Promise<boolean> {
  if (!isStaleDeploymentError(err)) return false;
  return await recoverMissingFile({ failure: err, shownByCaller: true }) !== 'unavailable' && readOpenWork !== null;
}
