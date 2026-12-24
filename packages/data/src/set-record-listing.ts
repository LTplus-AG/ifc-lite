/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Asks a property or quantity reader for the set records an element has,
 * not for their values (#15076).
 *
 * A reader leaves out a set with nothing to show: an empty one, or one with
 * only `IfcPhysicalComplexQuantity` members. A deletion by name is about such
 * a set too. The question passes through the host's own reader, whose
 * signature has no room for it, so it holds for the synchronous call.
 */
let listing = false;

/** Runs `read` with every reader in it giving set records, without values. */
export function listSetRecords<T>(read: () => T): T {
  const before = listing;
  listing = true;
  try {
    return read();
  } finally {
    listing = before;
  }
}

/** True inside {@link listSetRecords}. */
export function isListingSetRecords(): boolean {
  return listing;
}
