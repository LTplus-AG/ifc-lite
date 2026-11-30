// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Splits a decoded SSE body into complete lines, in time linear in its size.
 *
 * The readers used to append every chunk to one string and split the whole
 * buffer again on each read. A `Batch` event is one `data:` line, and a
 * processed model replayed as one batch is hundreds of MB of base64 on that
 * line: every read then re-scanned (and flattened) everything received so
 * far, which grows with the square of the line length. Only the new chunk is
 * searched for a newline here, and a line's parts are joined once.
 */
export class SseLineBuffer {
  private parts: string[] = [];

  /** The lines `chunk` completes, without their `\n`. A trailing partial line is kept for the next push. */
  push(chunk: string): string[] {
    const lines: string[] = [];
    let from = 0;
    for (let at = chunk.indexOf('\n'); at !== -1; at = chunk.indexOf('\n', from)) {
      const head = chunk.slice(from, at);
      if (this.parts.length > 0) {
        this.parts.push(head);
        lines.push(this.parts.join(''));
        this.parts = [];
      } else {
        lines.push(head);
      }
      from = at + 1;
    }
    if (from < chunk.length) this.parts.push(chunk.slice(from));
    return lines;
  }

  /** The partial line held back (what a stream that ended without a newline left). */
  rest(): string {
    return this.parts.join('');
  }
}
