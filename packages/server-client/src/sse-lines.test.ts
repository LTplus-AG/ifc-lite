// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, it, expect } from 'vitest';
import { SseLineBuffer } from './sse-lines.js';

/** Every line `text` holds, fed in pieces of `size` characters. */
function feed(text: string, size: number): { lines: string[]; rest: string } {
  const buffer = new SseLineBuffer();
  const lines: string[] = [];
  for (let at = 0; at < text.length; at += size) lines.push(...buffer.push(text.slice(at, at + size)));
  return { lines, rest: buffer.rest() };
}

describe('SseLineBuffer', () => {
  const text = 'event: a\ndata: {"type":"start"}\n\ndata: ' + 'x'.repeat(5000) + '\ndata: tail';

  it('yields the same lines as splitting the whole text, however it is chunked', () => {
    const expected = text.split('\n');
    const rest = expected.pop();
    for (const size of [1, 2, 7, 64, 4096, text.length]) {
      expect(feed(text, size)).toEqual({ lines: expected, rest });
    }
  });

  it('keeps empty lines, which separate SSE events', () => {
    expect(feed('a\n\nb\n', 3).lines).toEqual(['a', '', 'b']);
  });

  it('joins a long line from many small chunks without rescanning it', () => {
    const line = 'data: ' + 'y'.repeat(200_000);
    const buffer = new SseLineBuffer();
    const indexOf = String.prototype.indexOf;
    let scanned = 0;
    String.prototype.indexOf = function (this: string, ...args: Parameters<string['indexOf']>) { scanned += this.length; return indexOf.apply(this, args); };
    let out: string[] = [];
    try {
      for (let at = 0; at < line.length; at += 1000) out = out.concat(buffer.push(line.slice(at, at + 1000)));
      out = out.concat(buffer.push('\n'));
    } finally {
      String.prototype.indexOf = indexOf;
    }
    expect(out).toEqual([line]);
    expect(scanned).toBeLessThan(2 * line.length); // each character is searched once, not once per chunk
  });
});
