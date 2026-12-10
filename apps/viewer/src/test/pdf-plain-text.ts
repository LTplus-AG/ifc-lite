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
  return raw.replace(/stream\r?\n([\s\S]*?)\r?\nendstream/g, (whole, body: string) => {
    try {
      return `stream\n${inflateSync(Buffer.from(body, 'latin1')).toString('latin1')}\nendstream`;
    } catch {
      return whole;
    }
  });
}
