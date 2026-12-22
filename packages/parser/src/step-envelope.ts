/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isKeywordLeadByte, isSpaceByte, opensLiteralOrComment, skipTrivia } from './step-lexing.js';
import { headerScan, skipOutsideRecord } from './step-header-quotes.js';

/**
 * Check section markers in their lexical context without decoding the whole file.
 * `dataContent`: the DATA section holds something other than whitespace and comments.
 */
export function inspectStepEnvelope(bytes: Uint8Array): { data: boolean; footer: boolean; dataContent: boolean } {
  const len = bytes.length;
  let depth = 0;
  let header = false;
  let headerEnded = false;
  let data = false;
  let inData = false;
  let dataContent = false;
  let lastSyntax = 59;
  const strings = headerScan();
  const keyword = (at: number, word: string): number => {
    if (at > 0 && (isKeywordLeadByte(bytes[at - 1]) || (bytes[at - 1] >= 48 && bytes[at - 1] <= 57) || bytes[at - 1] === 95)) return -1;
    for (let j = 0; j < word.length; j++) if (bytes[at + j] !== word.charCodeAt(j)) return -1;
    const after = skipTrivia(bytes, at + word.length, len);
    return !after.stop && bytes[after.next] === 59 ? after.next + 1 : -1;
  };
  for (let i = 0; i < len;) {
    if (opensLiteralOrComment(bytes, i, len)) {
      if (data) strings.over = true;
      const skip = skipOutsideRecord(bytes, i, len, strings);
      if (bytes[i] === 39 && inData) dataContent = true; // a quote is content, even one left unterminated
      if (skip.stop) return { data, footer: false, dataContent };
      if (skip.unclosed) { depth = 0; lastSyntax = 59; } // at a line break or a `;`
      else if (bytes[i] === 39) lastSyntax = 39;
      i = skip.next;
      continue;
    }
    const byte = bytes[i];
    if (byte === 40) depth++;
    else if (byte === 41) depth--;
    else if (byte === 59 && !data) depth = 0; // a header statement with a parenthesis missing
    if (depth === 0 && lastSyntax === 59) {
      let end: number;
      if (byte === 72 && (end = keyword(i, 'HEADER')) >= 0) { if (inData) dataContent = true; header = true; lastSyntax = 59; i = end; continue; }
      if (byte === 69 && (end = keyword(i, 'ENDSEC')) >= 0) {
        if (header) { header = false; headerEnded = true; }
        inData = false;
        lastSyntax = 59; i = end;
        continue;
      }
      if (byte === 68 && headerEnded && !header && (end = keyword(i, 'DATA')) >= 0) {
        if (inData) dataContent = true; // a second section opener inside DATA is content, not an empty section
        data = true; inData = true; lastSyntax = 59; i = end; continue;
      }
      if (byte === 69 && (end = keyword(i, 'END-ISO-10303-21')) >= 0) {
        const tail = skipTrivia(bytes, end, len);
        return { data, footer: !tail.stop && tail.next === len, dataContent };
      }
    }
    if (!isSpaceByte(byte)) { lastSyntax = byte; if (inData) dataContent = true; }
    i++;
  }
  return { data, footer: false, dataContent };
}
