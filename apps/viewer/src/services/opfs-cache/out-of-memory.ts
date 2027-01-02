/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How browsers word it; a worker passes on the message alone. Not every RangeError counts: a damaged copy that is decoded
 * gives one too ("Offset is outside the bounds"), and has to be deleted.
 */
const OUT_OF_MEMORY = /out of memory|allocation (failed|size)|could not allocate|insufficient memory/i;

/** Whether `error`, or what caused it, is memory that ran out: nothing is wrong with what was being read, so a stored copy must be kept (#14787). */
export function isOutOfMemory(error: unknown): boolean {
  for (let cause = error, depth = 0; cause instanceof Error && depth < 5; cause = cause.cause, depth++) {
    if (OUT_OF_MEMORY.test(cause.message)) return true;
  }
  return false;
}
