/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { StoredModelChangeRefused, type CommitGuard } from '@/lib/geometry-backing/stored-model-residency';
import type { ViewerOperationContext } from './contract';
import { stale, unavailable } from './refusals';

/**
 * Commit a native placement command. One on a model reopened from its stored copy first waits for that model's shapes
 * (#14787). Until then nothing is committed: a cancelled call ends the wait, and directly before the change the
 * operation's own checks run once more, among them the edit grant, followed by `stillWanted`. A refusal after the
 * wait changed nothing, so it is not reported as a failed commit.
 */
export async function commitPlacement<T>(
  c: ViewerOperationContext, stillWanted: () => void, command: (guard: CommitGuard) => void | Promise<void>, result: () => T,
): Promise<T> {
  const signals = [c.signal, c.host.lifetimeSignal].filter((signal) => signal !== undefined);
  stillWanted();
  try {
    await command({ signal: AbortSignal.any(signals), commit: (write) => c.commit(() => { stillWanted(); write(); }) });
  } catch (error) {
    if (!(error instanceof StoredModelChangeRefused)) throw error;
    throw error.reason === 'moved' ? stale(error.message) : unavailable(error.message);
  }
  return result();
}
