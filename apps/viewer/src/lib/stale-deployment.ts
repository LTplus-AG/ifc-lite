/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One answer to "is this tab running an out-of-date deployment?", and one
 * persistent "reload to continue" notice for when it is (#5609). The same place
 * holds the notice for a file that is missing from the version that is live,
 * where a reload cannot help (#14702); ./missing-file.ts decides which it is.
 *
 * A tab left open across a deploy loses its content-hashed assets three ways:
 * a lazy JS/CSS chunk (./chunk-version-skew.ts), the engine binary, and the
 * geometry worker script (both ./wasm-version-skew.ts). With nothing open, each
 * sibling reloads the tab once, debounced. When something is open, or that reload
 * is refused (already spent in this window, or storage blocked so it cannot be
 * bounded), the user gets the next step instead: {@link reportStaleDeployment}
 * raises the notice `StaleDeploymentNotice` renders.
 *
 * No new matchers here: the predicate is the union of the ones the three
 * recovery paths already use, so detection cannot drift between them.
 */

import { isWasmAssetUnavailableError, isWorkerScriptSkewMessage } from '@ifc-lite/geometry';
import { isChunkLoadError } from './chunk-load-error.js';
import { isInvalidArchiveError } from './invalid-archive-errors.js';

/** True when `err` means a file of the app could not be loaded, not that the model or code is broken. */
export function isStaleDeploymentError(err: unknown): boolean {
  // An archive refusal quotes entry names, which are file data and may read like any of these failures.
  if (isInvalidArchiveError(err instanceof Error ? err.message : String(err))) return false;
  return isChunkLoadError(err) || isWorkerScriptSkewMessage(err) || isWasmAssetUnavailableError(err);
}

// Module memory, never storage: a reload is the fix, and it must land clean.
let reported = false;
let offlineChunkFailure = false;
let missingFile = false;
const listeners = new Set<() => void>();

/** Raise the reload notice. Idempotent; the notice stays up until the page reloads or {@link retractStaleDeployment}. */
export function reportStaleDeployment(): void {
  if (reported) return;
  reported = true;
  notifyListeners();
}

/** The site went back to the version of this tab: a reload cannot help any more. Only for a version known to be this one. */
export function retractStaleDeployment(): void {
  if (!reported) return;
  reported = false;
  notifyListeners();
}

export function reportOfflineChunkFailure(): void {
  if (offlineChunkFailure) return;
  offlineChunkFailure = true;
  notifyListeners();
}

/** A file is missing and no newer version is known: say so. Shown again for every failure after the user closed it. */
export function reportMissingFile(): void {
  if (missingFile) return;
  missingFile = true;
  notifyListeners();
}

export function dismissMissingFile(): void {
  if (!missingFile) return;
  missingFile = false;
  notifyListeners();
}

function notifyListeners(): void {
  for (const listener of listeners) listener();
}

export type DeploymentNotice = 'offline' | 'stale' | 'missing' | 'reconnected';

export function getDeploymentNotice(): DeploymentNotice | null {
  if (offlineChunkFailure && typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
  if (reported) return 'stale';
  if (missingFile) return 'missing';
  return offlineChunkFailure ? 'reconnected' : null;
}

export function isStaleDeploymentReported(): boolean {
  return reported;
}

/** `useSyncExternalStore` subscribe. */
export function subscribeStaleDeployment(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window !== 'undefined') {
    window.addEventListener('online', listener);
    window.addEventListener('offline', listener);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', listener);
      window.removeEventListener('offline', listener);
    }
  };
}

/** Test-only: clear the flag between cases. */
export function __resetStaleDeploymentForTests(): void {
  reported = false;
  offlineChunkFailure = false;
  missingFile = false;
}
