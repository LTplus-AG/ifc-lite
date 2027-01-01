/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { OutOfCoreByteSource } from './out-of-core.js';

type ScanSource = Uint8Array | Pick<OutOfCoreByteSource, 'size' | 'read'>;

/** Only after a jobless scan. A STEP file can legitimately have no geometry.
 * Leave record recovery and IFCZIP extraction to the parser. */
export function checkEmptyGeometryInput(source: ScanSource): void {
  const size = 'read' in source ? source.size : source.length;
  const read = (offset: number, length: number) => 'read' in source
    ? source.read(offset, Math.min(size - offset, length)) : source.subarray(offset, offset + length);
  if (!size) return console.warn('IFC input is empty (0 bytes). Supply IFC STEP bytes.');
  const magic = read(0, 4);
  if (magic[0] === 0x50 && magic[1] === 0x4b && magic[2] === 3 && magic[3] === 4) {
    return console.warn('IFCZIP archive supplied to geometry. Unwrap it with @ifc-lite/parser before loading geometry.');
  }
  // Skip STEP whitespace before reading the signature. Keep block-compressed
  // inputs bounded even when the whitespace crosses the block boundary.
  let offset = magic[0] === 0xef && magic[1] === 0xbb && magic[2] === 0xbf ? 3 : 0;
  while (offset < size) {
    const chunk = read(offset, 8192);
    const first = chunk.findIndex(byte => byte !== 32 && (byte < 9 || byte > 13));
    if (first !== -1) {
      const head = new TextDecoder().decode(new Uint8Array(read(offset + first, 256)));
      if (head.includes('ISO-10303-21') || head.startsWith('/*') || head.startsWith('#')) return;
      break;
    }
    if (!chunk.length) break;
    offset += chunk.length;
  }
  return console.warn('No geometry found. Expected IFC STEP bytes starting with ISO-10303-21.');
}
