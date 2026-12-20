/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The fail-closed error thrown by the `pr-review-signal-*.mjs` modules and
 * re-exported from `pr-review-signal.mjs`. The named `reason` tags are listed
 * in the header of `scripts/lib/pr-review-signal.mjs`.
 */

/** Thrown for every fail-closed condition; `reason` is the machine-readable tag. */
export class ReviewSignalError extends Error {
  /**
   * @param {string} reason - one of the named tags listed in the header of `pr-review-signal.mjs`.
   * @param {string} message - human-facing text, always naming the remedy.
   */
  constructor(reason, message) {
    super(message);
    this.name = 'ReviewSignalError';
    this.reason = reason;
  }
}
