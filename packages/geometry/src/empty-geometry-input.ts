/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Only after a jobless scan. A STEP file can legitimately have no geometry.
 * Leave record recovery and IFCZIP extraction to the parser. */
export function checkEmptyGeometryInput(bytes: Uint8Array): void {
  if (!bytes.length) return console.warn('IFC input is empty (0 bytes). Supply IFC STEP bytes.');
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4) {
    return console.warn('IFCZIP archive supplied to geometry. Unwrap it with @ifc-lite/parser before loading geometry.');
  }
  // Copy only the prefix: browser decoders may reject shared views. A comment
  // or whitespace may continue beyond it, and callers can pass raw records.
  const head = new TextDecoder().decode(new Uint8Array(bytes.subarray(0, 256))).trimStart();
  if (head.includes('ISO-10303-21') || head.startsWith('/*') || head.startsWith('#')) return;
  if (!head && bytes.length > 256) return;
  return console.warn('No geometry found. Expected IFC STEP bytes starting with ISO-10303-21.');
}
