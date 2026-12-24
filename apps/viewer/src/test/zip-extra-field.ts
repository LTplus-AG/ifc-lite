/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { zipSync, type Zippable, type ZipOptions } from 'fflate';

/** Not assigned to any ZIP extra field. It holds the field's place until it is renamed. */
const PLACEHOLDER_ID = 0xcafe;

/**
 * A ZIP whose every entry carries `field` under the extra-field `id`, in both
 * its local header and the central directory. fflate refuses to write the ZIP64
 * id (0x0001) itself, so the field is written under a free id and then renamed.
 */
export function zipWithExtraField(
  entries: Zippable,
  id: number,
  field: Uint8Array,
  options: ZipOptions = {},
): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(zipSync(entries, { ...options, extra: { [PLACEHOLDER_ID]: field } }));
  const view = new DataView(bytes.buffer);
  const rename = (at: number) => {
    if (view.getUint16(at, true) !== PLACEHOLDER_ID) throw new Error(`no placeholder extra field at byte ${at}`);
    view.setUint16(at, id, true);
  };
  const end = bytes.length - 22;
  let cursor = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    const nameLength = view.getUint16(cursor + 28, true);
    const local = view.getUint32(cursor + 42, true);
    rename(cursor + 46 + nameLength);
    rename(local + 30 + view.getUint16(local + 26, true));
    cursor += 46 + nameLength + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
  }
  return bytes;
}
