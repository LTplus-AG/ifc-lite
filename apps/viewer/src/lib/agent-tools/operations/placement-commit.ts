/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { StoredModelChangeRefused } from '@/lib/geometry-backing/stored-model-residency';
import type { ViewerOperationContext } from './contract';
import { unavailable } from './refusals';

/**
 * Commit a native placement command. One on a model reopened from its stored copy first waits for that model's
 * shapes (#14787); a refusal after the wait changed nothing, so it is reported as unavailable, not as a failed commit.
 */
export async function commitPlacement<T>(c: ViewerOperationContext, command: () => void | Promise<void>, result: () => T): Promise<T> {
  return c.commitAsync(async () => {
    try {
      const pending = command();
      if (pending) await pending;
    } catch (error) {
      throw error instanceof StoredModelChangeRefused ? unavailable(error.message) : error;
    }
    return result();
  });
}
