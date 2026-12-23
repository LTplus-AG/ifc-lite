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

import { resolve as translate } from '@/i18n/registry';
import { checkLiveVersion } from './live-version.js';
import { isStaleDeploymentError, reportMissingFile, reportOfflineChunkFailure, reportStaleDeployment } from './stale-deployment.js';

/** `reload`: the page reloads or its refusal is shown. `newer`, `offline`: a notice says what to do. */
export type MissingFileOutcome = 'reload' | 'newer' | 'unavailable' | 'offline';

export interface MissingFileOptions {
  /** Reload within a budget. Called only for a newer version with nothing open. Without it the notice asks. */
  reload?: () => void;
  /** The caller shows the failure itself, so the notice need not repeat it. A newer version is still announced. */
  shownByCaller?: boolean;
  /** Nothing failed for the user (a stylesheet that only missed its preload): no notice at all. */
  silent?: boolean;
}

// ../components/StaleDeploymentNotice.tsx connects the store, so this module stays free of it.
// Until then everything counts as open: no reload takes away what nobody could look at.
let readOpenWork: () => boolean = () => true;
export function setOpenWorkSource(read: () => boolean): void {
  readOpenWork = read;
}

/** One failure often arrives twice, thrown to its caller and broadcast by the engine. The caller's message is enough. */
let shownByCallers = 0;

export async function recoverMissingFile({ reload, shownByCaller = false, silent = false }: MissingFileOptions = {}): Promise<MissingFileOutcome> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (!silent) reportOfflineChunkFailure();
    return 'offline';
  }
  if (shownByCaller) shownByCallers += 1;
  try {
    const live = await checkLiveVersion();
    if (live !== 'newer') {
      if (!silent && shownByCallers === 0) reportMissingFile();
      return 'unavailable';
    }
    // Asked after the check: a model may have been opened meanwhile.
    if (reload && !readOpenWork()) {
      reload();
      return 'reload';
    }
    if (!silent) reportStaleDeployment();
    return 'newer';
  } finally {
    // A turn later: the other half of the same failure may be resolving from the same check.
    if (shownByCaller) setTimeout(() => { shownByCallers -= 1; }, 0);
  }
}

/** The text for a caller that shows its own failure, or null when `err` is something else. */
export function describeMissingFile(err: unknown): string | null {
  if (!isStaleDeploymentError(err)) return null;
  void recoverMissingFile({ shownByCaller: true });
  return translate('viewerShell.missingFile.message');
}

/**
 * Load-failure routing for the model loader: `true` when a notice tells the user
 * what to do (a newer version, or no connection), so the caller skips its error
 * card. Otherwise the card reports the failure, worded by ./load-error-message.ts.
 */
export async function surfaceStaleDeployment(err: unknown): Promise<boolean> {
  if (!isStaleDeploymentError(err)) return false;
  return await recoverMissingFile({ shownByCaller: true }) !== 'unavailable';
}
