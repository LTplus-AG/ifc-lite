/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dataset attribution preserved by context documents and snapshots.
 *
 * Provider clients supply these records; the context format owns their shape.
 * The existing Swiss client's attribution is structurally compatible. A verified
 * terms date records a review, not a grant of processing or redistribution rights.
 */
export interface SiteContextAttribution {
  /** Stable source dataset key, qualified by its provider where necessary. */
  datasetId: string;
  /** Source credit to display wherever the corresponding context is shown. */
  text: string;
  /** Licence label as stated by the source. */
  licence: string;
  /** Source terms URL, retained for review and redistribution decisions. */
  termsUrl: string;
  /** Source obligations or restrictions beyond naming the source. */
  restrictions: string[];
  /** ISO review date, or null when the terms have not been verified. */
  termsVerifiedOn: string | null;
}
