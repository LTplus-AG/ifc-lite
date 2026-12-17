/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { inflateSync } from 'node:zlib';

// jsPDF may put a nested /DecodeParms dictionary after /Length. Track
// each dictionary separately so its entries cannot change the outer size.
function* streamBodies(raw: string) {
  const lengths: (number | undefined)[] = [];
  const tokens = /<<|>>(?:\s*stream\r?\n)?|\/Length\s+(\d+)(?=\s*(?:\/|>>))|%[^\r\n]*|<[\da-fA-F\s]*>|\(/g;
  for (let token = tokens.exec(raw); token; token = tokens.exec(raw)) {
    if (token[0] === '(') {
      // Literal strings may contain delimiters and escaped parentheses.
      let depth = 1;
      while (depth && tokens.lastIndex < raw.length) {
        const c = raw[tokens.lastIndex++];
        if (c === '\\') tokens.lastIndex++;
        else if (c === '(') depth++;
        else if (c === ')') depth--;
      }
    } else if (token[0] === '<<') lengths.push(undefined);
    else if (token[0].startsWith('>>')) {
      const length = lengths.pop();
      if (token[0] === '>>') continue;
      const start = tokens.lastIndex;
      const end = length === undefined ? raw.indexOf('\nendstream', start) : start + length;
      if (end < start || !(raw.startsWith('\nendstream', end) || raw.startsWith('\r\nendstream', end))) continue;
      tokens.lastIndex = end;
      yield { start, end };
    } else if (token[1] && lengths.length) {
      lengths[lengths.length - 1] = Number(token[1]);
    }
  }
}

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
  let result = '';
  let copied = 0;
  for (const { start, end } of streamBodies(raw)) {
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
