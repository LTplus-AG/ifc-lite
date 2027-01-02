/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Cuts the STEP text around a byte range. Latin-1 maps each byte to one character, so offsets stay exact. */

export interface SpanView {
  before: string;
  marked: string;
  after: string;
  /** 1-based position of the first marked byte. */
  line: number;
  column: number;
  /** Text left out at either end. */
  cutBefore: boolean;
  cutAfter: boolean;
}

const latin1 = new TextDecoder('latin1');
const NEWLINE = 10;

/** `context` is the number of whole lines shown on both sides. */
export function spanView(source: Uint8Array, start: number, end: number, context = 2, limit = 600): SpanView | undefined {
  if (!(start >= 0 && start <= end && end <= source.length)) return undefined;
  let from = start;
  for (let lines = 0; from > 0 && start - from < limit; from--) if (source[from - 1] === NEWLINE && lines++ === context) break;
  let to = end;
  for (let lines = 0; to < source.length && to - end < limit; to++) if (source[to] === NEWLINE && lines++ === context) break;
  let line = 1;
  let lineStart = 0;
  for (let at = source.indexOf(NEWLINE); at !== -1 && at < start; at = source.indexOf(NEWLINE, at + 1)) { line++; lineStart = at + 1; }
  const markedEnd = Math.min(end, start + 4 * limit);
  return {
    before: latin1.decode(source.subarray(from, start)), marked: latin1.decode(source.subarray(start, markedEnd)),
    after: markedEnd < end ? '' : latin1.decode(source.subarray(end, to)),
    line, column: start - lineStart + 1,
    cutBefore: from > 0 && source[from - 1] !== NEWLINE, cutAfter: markedEnd < end || (to < source.length && source[to] !== NEWLINE),
  };
}
