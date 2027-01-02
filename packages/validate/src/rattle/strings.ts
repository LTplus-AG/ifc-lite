/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a text that `ifc-schema-check` (`ifc-certify` in v0.1.0 and v0.2.0) would not accept means for the result, in the HEADER and in the DATA section.
 * It checks only the strings of the DATA section. For the header there is the
 * scan below. It follows the same rules, but it is ordinary TypeScript and not proved, so it never reports a violation.
 */

import { isUtf8 } from 'node:buffer';
import type { SourceSpan } from './protocol.js';

/**
 * - `utf-8`: characters outside ASCII that are written as UTF-8 and not as an escape.
 * - `other-encoding`: bytes from 0x80 that are not UTF-8, such as Latin-1. Their meaning depends on the reader.
 * - `control`: a control character, such as a line break or a tab, and nothing worse. U+0080 to U+009F in UTF-8 count too.
 * - `escape`: a backslash that starts no valid directive, or one without its end.
 */
export type StringFault = 'utf-8' | 'other-encoding' | 'control' | 'escape';

/** `finding`: a confirmed error. `open`: the file is not fully checked. `note`: it is only named. `allowed`: nothing to say. */
export type StringResult = 'finding' | 'open' | 'note' | 'allowed';

/**
 * The rule, in one place. Characters that stand directly in UTF-8 are not reported as an error at any level.
 * `ifc-schema-check` (`ifc-certify` in earlier releases) rejects these bytes in every file, so it gives no usable answer for such a text in DATA. In the header
 * they are only named, except at 4;1 to 4;3: these levels came with the third edition of ISO 10303-21, which lets a file hold them.
 * That edition also says that a reader ignores control characters (clause 5.2), so in DATA they are no confirmed error either.
 */
export function stringResult(fault: StringFault, section: 'HEADER' | 'DATA', level?: string): StringResult {
  if (fault === 'control') return 'open';
  if (fault !== 'utf-8') return section === 'DATA' ? 'finding' : 'open';
  if (section === 'DATA') return 'open';
  return level !== undefined && /^4;[123]$/.test(level) ? 'allowed' : 'note';
}

export interface HeaderString extends SourceSpan {
  fault: StringFault;
  /** The header record that holds it, such as `FILE_NAME`. */
  record: string;
}

// Two bytes per character, without the surrogates D800 to DFFF.
const BMP = '(?:[0-9A-CEF][0-9A-F]{3}|D[0-7][0-9A-F]{2})';
/** Some plain characters, one doubled sign or one directive of a text, with upper-case hexadecimal digits as the standard asks. Of `\X2\` and `\X4\` it is only the start. */
const UNIT = /[ -&(-[\]-~]+|''|\\\\|\\[NF]\\|\\P([A-I])\\|\\S\\([ -~])|\\X\\[0-9A-F]{2}|\\X([24])\\/y;
/** One character between `\X2\` or `\X4\` and `\X0\`. */
const WIDE = { 2: new RegExp(BMP, 'y'), 4: new RegExp(`0000${BMP}|00(?:0[1-9A-F]|10)[0-9A-F]{4}`, 'y') };

/** Behind the `\X0\` that ends the characters from `at` on, or -1. A loop, because one pattern for all of them overflows the stack in a text of some megabytes. */
function wideEnd(text: string, at: number, one: RegExp): number {
  let end = at;
  for (one.lastIndex = at; one.test(text); one.lastIndex = end) end = one.lastIndex;
  return end > at && text.startsWith('\\X0\\', end) ? end + 4 : -1;
}

/** The operands of `\S\` that ISO 8859-3, -6, -7 and -8 leave unassigned. The other parts have none. */
const UNASSIGNED: Record<string, RegExp | undefined> = {
  C: /[%.>CPcp]/, F: /[!-#%-+.-:<->@[-_s-~]/, G: /[.R]/, H: /[!?-^{|]/,
};

/**
 * Reads the text whose first character is at `from`, unit by unit from left to right. `end` is behind the apostrophe that
 * closes it, or -1. This is the only place that decides where a text ends, so `\N\\S\'` holds an operand and no end.
 */
function readText(text: string, from: number): { end: number; fault?: StringFault } {
  let page = 'A', escape = false, high = false, control = false;
  for (let at = from; at < text.length;) {
    UNIT.lastIndex = at;
    const unit = UNIT.exec(text);
    if (!unit) {
      const code = text.charCodeAt(at++);
      if (code === 0x27) {
        if (escape) return { end: at, fault: 'escape' };
        const inner = high ? text.slice(from, at - 1) : '', utf8 = isUtf8(Buffer.from(inner, 'latin1'));
        // In UTF-8 the byte C2 only ever starts a character, so this finds U+0080 to U+009F.
        if (control || (utf8 && /\xc2[\x80-\x9f]/.test(inner))) return { end: at, fault: 'control' };
        return { end: at, fault: high ? (utf8 ? 'utf-8' : 'other-encoding') : undefined };
      }
      if (code >= 0x80) high = true;
      else if (code < 0x20 || code === 0x7f) control = true;
      else escape = true;
      continue;
    }
    at = UNIT.lastIndex;
    if (unit[1]) page = unit[1];
    else if (unit[2] && UNASSIGNED[page]?.test(unit[2])) escape = true;
    else if (unit[3]) {
      const end = wideEnd(text, at, WIDE[unit[3] as '2' | '4']);
      if (end < 0) escape = true;
      else at = end;
    }
  }
  return { end: -1 };
}

/**
 * What is wrong with the text between two apostrophes, or undefined when it follows the standard. The worst fault counts.
 * The text is read without its control characters, so one inside a directive does not count as a malformed directive.
 */
export function stringFault(text: string): StringFault | undefined {
  // oxlint-disable-next-line no-control-regex -- these are the characters to leave out
  const bare = text.replace(/[\x00-\x1f\x7f]+/g, '');
  const read = readText(`${bare}'`, 0), fault = read.end === bare.length + 1 ? read.fault : 'escape';
  return bare !== text && (fault === undefined || fault === 'utf-8') ? 'control' : fault;
}

export interface HeaderScan {
  /** The malformed texts. */
  strings: HeaderString[];
  /** The implementation level, such as `2;1`. Undefined unless exactly one correct FILE_DESCRIPTION gives it. */
  level?: string;
  /** Where the reading stopped, when it did not reach the end of the section. Then nobody has read what follows. */
  stopped?: { at: number; record: string };
}

/** Reads the header once. `header` holds one character per byte. Everything after the HEADER section is ignored. */
export function scanHeader(header: string): HeaderScan {
  const strings: HeaderString[] = [];
  // `shape` is every FILE_DESCRIPTION without spaces, with one apostrophe for each correct text. `last` is its last text.
  let depth = 0, record = '', shape = '', last = '';
  for (let i = 0; i < header.length;) {
    const c = header[i];
    if (c === "'") {
      const { end, fault } = readText(header, i + 1);
      if (end < 0) return { strings, stopped: { at: i, record } };
      if (fault) strings.push({ start: i, end, fault: stringFault(header.slice(i + 1, end - 1)) ?? fault, record });
      if (record === 'FILE_DESCRIPTION') {
        shape += fault ? '?' : c;
        last = header.slice(i + 1, end - 1);
      }
      i = end;
    } else if (header.startsWith('/*', i)) {
      const end = header.indexOf('*/', i + 2);
      if (end < 0) return { strings, stopped: { at: i, record } };
      i = end + 2;
    } else if (/[\w!]/.test(c)) {
      const start = i;
      while (i < header.length && /[\w!]/.test(header[i])) i++;
      if (depth === 0) record = header.slice(start, i).toUpperCase();
      else if (record === 'FILE_DESCRIPTION') shape += 'w';
    } else {
      if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (c === ';' && record === 'ENDSEC') {
        // One record, a list and then a correct text, which holds no other white space than spaces. Everything else declares no level.
        return { strings, level: /^\(\([^()]*\),'\);$/.test(shape) ? last.trim() : undefined };
      }
      if (record === 'FILE_DESCRIPTION' && !/\s/.test(c)) shape += c;
      i++;
    }
  }
  return { strings, stopped: { at: header.length, record } };
}

/** Characters that are invisible, turn the reading direction around or sit on the character before them. */
const UNSEEN = /[\p{C}\p{Z}\p{M}\p{Default_Ignorable_Code_Point}]/u;
const UNSEEN_IN_TEXT = /\p{C}|(?! )\p{Z}|\p{Default_Ignorable_Code_Point}|(?<![\p{L}\p{N}\p{M}])\p{M}/gu;
const byNumber = (sign: string) => `U+${sign.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

/** The start of a text for a message, on one line. What nobody can see stands there by its number. */
export function showText(text: string): string {
  const bytes = Buffer.from(text, 'latin1'), start = bytes.subarray(0, 80);
  return (isUtf8(bytes) ? start.toString('utf8').replace(/\uFFFD+$/, '') : start.toString('latin1')) // without a character that the cut split
    // oxlint-disable-next-line no-control-regex -- these are the characters to make visible
    .replace(/[\x00-\x1f\x7f-\x9f]/g, sign => `<${sign.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}>`)
    .replace(UNSEEN_IN_TEXT, sign => `<${byNumber(sign)}>`);
}

/** How a message shows one character, and how a file has to write it. */
function direct(sign: string): { sign: string; escape: string } {
  const code = sign.codePointAt(0)!, hex = code.toString(16).toUpperCase();
  return {
    sign: UNSEEN.test(sign) ? byNumber(sign) : sign,
    escape: `${code > 0xffff ? `\\X4\\${hex.padStart(8, '0')}` : `\\X2\\${hex.padStart(4, '0')}`}\\X0\\`,
  };
}

/** The first character of a text that stands there directly in UTF-8. */
function firstDirect(text: string): { sign: string; escape: string } {
  return direct(/[\u{80}-\u{10FFFF}]/u.exec(Buffer.from(text, 'latin1').toString('utf8'))![0]);
}

/** What to say about a text in DATA that holds characters directly in UTF-8. `place` is its record. */
export function openDirect(text: string, place: string): string {
  const { sign, escape } = firstDirect(text);
  return `At least one text in this file contains a special character that is written directly in UTF-8, such as "${sign}" in ${place}. `
    + 'This check does not judge that yet, so the file was not fully checked. That says nothing about its quality. '
    + `Write the character as \`${escape}\`, and check the file again.`;
}

/** What to say about a text in DATA that holds a control character, which a reader ignores by the third edition. */
export const openControl = (place: string): string =>
  `At least one text in this file contains a line break, a tab or another control character, the first in ${place}. `
  + 'This check does not judge that yet, so the file was not fully checked. That says nothing about its quality. '
  + 'Remove the character, and check the file again.';

/** Where the first byte of a text stands that belongs to no character in UTF-8. */
function firstForeign(bytes: Buffer): number {
  // The decoder puts U+FFFD in its place, which a text can also hold as a character of its own: EF BF BD.
  const text = bytes.toString('utf8');
  let at = 0, from = 0;
  for (let next = text.indexOf('\ufffd'); next >= 0; next = text.indexOf('\ufffd', from)) {
    at += Buffer.byteLength(text.slice(from, next));
    if (bytes.readUIntBE(at, Math.min(3, bytes.length - at)) !== 0xefbfbd) break;
    at += 3;
    from = next + 1;
  }
  return at;
}

/** What to say about a text in DATA with a byte that is neither ASCII nor UTF-8. `start` is where the text stands in the file. */
export function foreignByte(text: string, place: string, start: number): string {
  const bytes = Buffer.from(text, 'latin1'), at = firstForeign(bytes), byte = bytes[at];
  // Most programs that write such bytes mean Windows-1252. Five of its places are empty.
  const meant = new TextDecoder('windows-1252').decode(bytes.subarray(at, at + 1)), { sign, escape } = direct(meant);
  return `The text in ${place} contains the byte ${byte.toString(16).toUpperCase()} (at byte ${start + at} of the file), which is neither ASCII nor UTF-8. `
    + 'Different programs can read it as different characters, so the receiver may see wrong text. '
    + (/\p{Cc}/u.test(meant) ? '' : `If it stands for "${sign}", write \`${escape}\` instead. `)
    + 'A new export from the program that wrote the file may also solve this.';
}

function notedDirect(text: string, record: string): string {
  const { sign, escape } = firstDirect(text);
  return `At least one text in the file header contains a special character that is written directly in UTF-8, such as "${sign}" in ${record}. `
    + `This check does not judge that, and it does not change the result. Other programs may read it differently. To be safe, write the character as \`${escape}\`.`;
}

const FAULT: Record<Exclude<StringFault, 'utf-8'>, string> = {
  'other-encoding': 'holds bytes that are neither ASCII nor UTF-8', control: 'holds a control character', escape: 'holds a malformed escape',
};

/** The name of a header record comes from the file and can have any length, so only the known ones are shown. */
const headerRecord = (record: string): string => (/^FILE_(?:DESCRIPTION|NAME|SCHEMA)$/.test(record) ? record : 'a header record');

/** What to say about the texts of the header. The programs do not look at them, so without `open` such a file would pass. */
export function checkHeaderStrings(header: string, { strings, level, stopped }: HeaderScan): { open?: string; note?: string } {
  const out: { open?: string; note?: string } = {};
  const noted = strings.find(({ fault }) => stringResult(fault, 'HEADER', level) === 'note');
  if (noted) out.note = notedDirect(header.slice(noted.start, noted.end), headerRecord(noted.record));
  const malformed = strings.flatMap(({ fault, ...string }) => (fault === 'utf-8' ? [] : [{ ...string, fault }]));
  if (malformed.length > 0) {
    const [{ start, end, fault, record }] = malformed;
    out.open = `${malformed.length} string${malformed.length === 1 ? '' : 's'}, the first in ${headerRecord(record)} at bytes ${start} to ${end}, which ${FAULT[fault]}: ${showText(header.slice(start, end))}`;
  }
  if (stopped) {
    const unread = `the end of the section was not found, so not every string was read. The reading stopped${stopped.record && ` in ${headerRecord(stopped.record)}`} at byte ${stopped.at}`;
    out.open = out.open ? `${out.open}. Also, ${unread}` : unread;
  }
  return out;
}
