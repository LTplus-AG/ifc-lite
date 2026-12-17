/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { inflateSync } from 'node:zlib';

/**
 * A PDF as latin1 text with every Flate-compressed stream replaced by its
 * inflated content, so tests can read operators (`m`, `l`, `S`, `w`, `Tj`) off
 * a document whether or not jsPDF compressed it. A stream that does not
 * inflate (an embedded image, an uncompressed content stream) is kept as is.
 */
export function pdfPlainText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString('latin1');
  // jsPDF writes a direct byte length. Latin1 maps each byte to one code
  // unit, including a final checksum byte that happens to be CR (#13963).
  const streams = /\bstream\r?\n/g;
  let result = '';
  let copied = 0;
  for (let match = streams.exec(raw); match; match = streams.exec(raw)) {
    const start = streams.lastIndex;
    const dictStart = raw.lastIndexOf('<<', match.index);
    const dictionary = dictStart < copied ? '' : raw.slice(dictStart, match.index);
    const length = /\/Length\s+(\d+)(?=\s*(?:\/|>>))/.exec(dictionary);
    const end = length ? start + Number(length[1]) : raw.indexOf('\nendstream', start);
    if (end < start || !(raw.startsWith('\nendstream', end) || raw.startsWith('\r\nendstream', end))) continue;
    streams.lastIndex = end;
    try {
      const text = inflateSync(bytes.subarray(start, end)).toString('latin1');
      result += raw.slice(copied, start) + text;
      copied = end;
    } catch {
      // swallow-ok: leave non-Flate data in the original byte range.
    }
  }
  return result + raw.slice(copied);
}
