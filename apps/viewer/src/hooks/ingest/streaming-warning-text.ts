/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The two streaming warnings #15124 left in the worker's own words (#14777). */

import { resolve } from '../../i18n/registry.js';
import { refusalFrom, shownRefusal } from '../../lib/refusal.js';
import { isLostStorageError } from '../../lib/unbounded/opfs-storage-error.js';
import { FramedLookupError } from '../../lib/unbounded/unbounded-framed-tiles.js';

export function streamingWarningText(error: Error): string {
  if (error.name === 'FramedLookupError' || error instanceof FramedLookupError) {
    return resolve('unboundedStreaming.warning.lookupFailed');
  }
  if (error.name === 'QuotaExceededError') {
    return resolve('unboundedStreaming.warning.notStored');
  }
  if (isLostStorageError(error)) {
    return resolve('unboundedStreaming.error.storageLost');
  }
  return shownRefusal(refusalFrom(error));
}
