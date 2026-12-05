/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parseRGBE, type Texture } from '@meimu/mutracer';

const MAX_HEADER_BYTES = 64 * 1024;
const MAX_DIMENSION = 8192;
// MuTracer expands every pixel to four float32 channels. Bound the allocation
// independently of the compressed file size.
const MAX_PIXELS = 16 * 1024 * 1024;

/** Check packet extents before invoking MuTracer's decoder. */
export function decodePhotorealHdri(buffer: ArrayBuffer): Texture | undefined {
  const bytes = new Uint8Array(buffer);
  const header = bytes.subarray(0, MAX_HEADER_BYTES);
  let layoutStart = header.indexOf(10);
  while (layoutStart !== -1 && header[layoutStart + 1] !== 10) {
    layoutStart = header.indexOf(10, layoutStart + 1);
  }
  if (layoutStart === -1) return;
  layoutStart += 2;
  const layoutEnd = header.indexOf(10, layoutStart);
  if (layoutEnd === -1) return;
  const layout = /^-Y ([1-9]\d*) \+X ([1-9]\d*)$/.exec(new TextDecoder().decode(header.subarray(layoutStart, layoutEnd)));
  if (!layout) return;
  const height = Number(layout[1]);
  const width = Number(layout[2]);
  if (width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) return;
  let offset = layoutEnd + 1;
  for (let y = 0; y < height; y++) {
    if (offset + 4 > bytes.length) return;
    // Match the Radiance marker in the patched MuTracer decoder.
    if (width >= 8 && bytes[offset] === 2 && bytes[offset + 1] === 2 && (bytes[offset + 2] & 128) === 0) {
      if (bytes[offset + 2] * 256 + bytes[offset + 3] !== width) return;
      offset += 4;
      for (let channel = 0; channel < 4; channel++) {
        let x = 0;
        while (x < width) {
          const code = bytes[offset++];
          if (!code) return;
          const count = code > 128 ? code - 128 : code;
          x += count;
          offset += code > 128 ? 1 : count;
          if (x > width || offset > bytes.length) return;
        }
      }
    } else {
      let x = 0;
      let shift = 0;
      while (x < width) {
        if (offset + 4 > bytes.length) return;
        if (bytes[offset] === 1 && bytes[offset + 1] === 1 && bytes[offset + 2] === 1) {
          if (x === 0 || shift > 24) return;
          x += bytes[offset + 3] * 2 ** shift;
          if (x > width) return;
          shift += 8;
        } else {
          x++;
          shift = 0;
        }
        offset += 4;
      }
    }
  }
  return parseRGBE(buffer);
}
