/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-certify` accepts only ASCII in a string of the DATA section. A character that is written directly in UTF-8 is not
 * reported as an error here, so a string without any other fault stays open. This is ordinary TypeScript and not proved.
 */

import { isUtf8 } from 'node:buffer';

// Two bytes per character, without the surrogates D800 to DFFF.
const BMP = '(?:[0-9A-CEF][0-9A-F]{3}|D[0-7][0-9A-F]{2})';
/** Some plain characters, one doubled sign or one directive, with upper-case hexadecimal digits as the standard asks. Of `\X2\` and `\X4\` it is only the start. */
const UNIT = /[ -&(-[\]-~]+|''|\\\\|\\[NF]\\|\\P([A-I])\\|\\S\\([ -~])|\\X\\[0-9A-F]{2}|\\X([24])\\/y;
/** One character between `\X2\` or `\X4\` and `\X0\`. */
const WIDE = { 2: new RegExp(BMP, 'y'), 4: new RegExp(`0000${BMP}|00(?:0[1-9A-F]|10)[0-9A-F]{4}`, 'y') };
/** The characters that ISO 8859-3, -6, -7 and -8 leave unassigned, by the letter of the part. The other parts have none. */
const UNASSIGNED: Record<string, RegExp | undefined> = {
  C: /[%.>CPcp]/, F: /[!-#%-+.-:<->@[-_s-~]/, G: /[.R]/, H: /[!?-^{|]/,
};

/** Behind the `\X0\` that ends the characters from `at` on, or -1. A loop, because one pattern for all of them overflows the stack in a text of some megabytes. */
function wideEnd(text: string, at: number, one: RegExp): number {
  let end = at;
  for (one.lastIndex = at; one.test(text); one.lastIndex = end) end = one.lastIndex;
  return end > at && text.startsWith('\\X0\\', end) ? end + 4 : -1;
}

/** Whether characters written directly in UTF-8 are the only fault of a string. `inner` is what stands between its apostrophes, with one character per byte. */
export function onlyDirect(inner: string): boolean {
  // In UTF-8 the byte C2 only ever starts a character, so this finds the control characters U+0080 to U+009F.
  if (!/[\x80-\xff]/.test(inner) || !isUtf8(Buffer.from(inner, 'latin1')) || /\xc2[\x80-\x9f]/.test(inner)) return false;
  let part = 'A';
  for (let at = 0; at < inner.length;) {
    UNIT.lastIndex = at;
    const unit = UNIT.exec(inner);
    if (!unit) {
      if (inner.charCodeAt(at++) < 0x80) return false;
      continue;
    }
    at = UNIT.lastIndex;
    if (unit[1]) part = unit[1];
    else if (unit[2] && UNASSIGNED[part]?.test(unit[2])) return false;
    else if (unit[3]) {
      at = wideEnd(inner, at, WIDE[unit[3] as '2' | '4']);
      if (at < 0) return false;
    }
  }
  return true;
}

/** What to say about a string for which `onlyDirect` holds. `place` is its record. It names the first such character and its escape. */
export function openDirect(text: string, place: string): string {
  const [sign] = /[\u{80}-\u{10FFFF}]/u.exec(Buffer.from(text, 'latin1').toString('utf8')) ?? [''];
  const code = sign.codePointAt(0)!, hex = code.toString(16).toUpperCase();
  const escape = `${code > 0xffff ? `\\X4\\${hex.padStart(8, '0')}` : `\\X2\\${hex.padStart(4, '0')}`}\\X0\\`;
  return `At least one text in this file contains a special character that is written directly in UTF-8, such as "${sign}" in ${place}. `
    + 'This check does not judge that yet, so the file was not fully checked. That says nothing about its quality. '
    + `Write the character as \`${escape}\`, and check the file again.`;
}
