// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Fetch the exact release again when an older fallback server is in use
 * (#14675).
 *
 * npm gets a new server-bin version before its server archives are built, so
 * an install in between ends up with the previous server. A later start tries
 * the exact release again. It never stands in the way of that start: the
 * attempt is limited in time, attempts are spaced out, and any failure leaves
 * the caller with the server it already has.
 */

import { rmSync } from 'fs';
import { readFile, writeFile } from 'fs/promises';
import { join } from 'path';
import { HttpStatusError, serverReleaseTag } from './release-fallback.js';

/** How long GitHub may take to answer, and how long the whole attempt may take. */
const ANSWER_TIMEOUT_MS = 5_000;
const ATTEMPT_TIMEOUT_MS = 60_000;

/** The wait doubles after every attempt, up to a day for versions that never get an archive. */
const FIRST_WAIT_MS = 10 * 60 * 1000;
const LONGEST_WAIT_MS = 24 * 60 * 60 * 1000;

interface RetryState {
  version: string;
  attempts: number;
  lastAttemptAt: number;
  reason: string;
}

export type RetryOutcome =
  | { installed: true }
  /** `nextAttemptAt` is null when attempts cannot be recorded, so none are made. */
  | { installed: false; reason: string; nextAttemptAt: Date | null };

function errorText(error: unknown): string {
  // The first line carries the cause; the rest is advice for a manual install.
  return (error instanceof Error ? error.message : String(error)).split('\n')[0];
}

async function readState(file: string, version: string): Promise<RetryState | null> {
  try {
    const state = JSON.parse(await readFile(file, 'utf-8')) as Partial<RetryState> | null;
    if (
      state?.version === version &&
      Number.isSafeInteger(state.attempts) &&
      Number.isFinite(state.lastAttemptAt) &&
      typeof state.reason === 'string'
    ) {
      return state as RetryState;
    }
  } catch {
    // swallow-ok: no attempt recorded yet, or an unreadable record: attempt now
  }
  return null;
}

function nextAttemptTime(state: RetryState): number {
  return state.lastAttemptAt + Math.min(FIRST_WAIT_MS * 2 ** (state.attempts - 1), LONGEST_WAIT_MS);
}

/**
 * Run `install` if an attempt is due. `install` must stop when the signal
 * aborts or the deadline (epoch milliseconds) passes, and call `onResponse`
 * once the server has answered.
 */
export async function retryExactRelease(
  cacheDir: string,
  version: string,
  install: (limits: { signal: AbortSignal; deadline: number }, onResponse: () => void) => Promise<void>
): Promise<RetryOutcome> {
  const file = join(cacheDir, 'fallback-retry.json');
  const now = Date.now();
  const previous = await readState(file, version);
  // A record from the future means the clock was changed; it must not block attempts.
  if (previous && previous.lastAttemptAt <= now && now < nextAttemptTime(previous)) {
    return { installed: false, reason: previous.reason, nextAttemptAt: new Date(nextAttemptTime(previous)) };
  }

  const state: RetryState = {
    version,
    attempts: (previous?.attempts ?? 0) + 1,
    lastAttemptAt: now,
    reason: 'the attempt was interrupted',
  };
  // Recorded before going online: an attempt that crashes still counts, and
  // where nothing can be recorded nothing could be installed either.
  try {
    await writeFile(file, JSON.stringify(state));
  } catch (error) {
    return { installed: false, reason: `the package's cache folder is not writable (${errorText(error)})`, nextAttemptAt: null };
  }

  const deadline = now + ATTEMPT_TIMEOUT_MS;
  const tooSlow = `the attempt took longer than ${ATTEMPT_TIMEOUT_MS / 1000} seconds`;
  const controller = new AbortController();
  const abortAfter = (ms: number, reason: string) => setTimeout(() => controller.abort(new Error(reason)), ms);
  const answerTimer = abortAfter(ANSWER_TIMEOUT_MS, `GitHub did not answer within ${ANSWER_TIMEOUT_MS / 1000} seconds`);
  const attemptTimer = abortAfter(ATTEMPT_TIMEOUT_MS, tooSlow);
  try {
    await install({ signal: controller.signal, deadline }, () => clearTimeout(answerTimer));
  } catch (error) {
    if (controller.signal.aborted) state.reason = errorText(controller.signal.reason);
    else if (Date.now() >= deadline) state.reason = tooSlow;
    else if (error instanceof HttpStatusError && error.status === 404) {
      state.reason = `release ${serverReleaseTag(version)} has no binary for this platform yet`;
    } else state.reason = errorText(error);
    try {
      await writeFile(file, JSON.stringify(state));
    } catch (writeError) {
      // The attempt itself is already recorded; only its reason is lost.
      console.warn(`Warning: could not update ${file}: ${errorText(writeError)}`);
    }
    return { installed: false, reason: state.reason, nextAttemptAt: new Date(nextAttemptTime(state)) };
  } finally {
    clearTimeout(answerTimer);
    clearTimeout(attemptTimer);
  }

  try {
    rmSync(file, { force: true });
  } catch (error) {
    // Harmless: it is only read while a fallback is in use.
    console.warn(`Warning: could not remove ${file}: ${errorText(error)}`);
  }
  return { installed: true };
}
