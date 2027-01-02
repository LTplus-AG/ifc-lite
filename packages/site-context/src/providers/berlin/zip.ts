/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { inflateMember } from '../zip-member.js';

/** Berlin serves one deflated member per tile. Accept only that ZIP profile. */
export async function* inflateBerlinTile(zip: Uint8Array, name: string | RegExp, maxExpanded: number, signal: AbortSignal) {
  if (zip.length < 98) throw new Error('Truncated Berlin ZIP');
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const end = zip.length - 22;
  const directory = u32(end + 16);
  if (u32(end) !== 0x06054b50 || u32(end + 4) || u16(end + 8) !== 1 || u16(end + 10) !== 1 || u16(end + 20)
    || directory < 30 || directory > end - 46 || directory + u32(end + 12) !== end
    || u32(directory) !== 0x02014b50 || u32(0) !== 0x04034b50 || u32(directory + 42) !== 0
    || u16(directory + 34) || (u16(6) & ~0x806) || u16(8) !== 8 || u16(directory + 10) !== 8
    || u16(directory + 8) !== u16(6)) throw new Error('Unsupported Berlin ZIP layout');
  const start = 30 + u16(26) + u16(28);
  const size = u32(22);
  const member = new TextDecoder().decode(zip.subarray(30, 30 + u16(26)));
  if (start + u32(18) !== directory || size < 1 || size > maxExpanded
    || u32(14) !== u32(directory + 16) || u32(18) !== u32(directory + 20) || size !== u32(directory + 24)
    || directory + 46 + u16(directory + 28) + u16(directory + 30) + u16(directory + 32) !== end
    || (typeof name === 'string' ? member !== name : !name.test(member))
    || new TextDecoder().decode(zip.subarray(directory + 46, directory + 46 + u16(directory + 28))) !== member) {
    throw new Error('Berlin ZIP member identity or expanded byte budget refused');
  }
  yield* inflateMember({ compressed: zip.subarray(start, directory), size, checksum: u32(14) }, 'Berlin', signal);
}
