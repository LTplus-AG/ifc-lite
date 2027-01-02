/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A download has no filesystem modification date. Zero asks the cache to
 * verify its full source hash instead of comparing two download times. */
export function downloadedModelFile(data: BlobPart, name: string, type = ''): File {
  return new File([data], name, { type, lastModified: 0 });
}
