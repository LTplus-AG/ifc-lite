// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Reading the parquet-stream body must take time linear in a line's length.
 * A `Batch` event is one `data:` line, and a processed model replayed as one
 * batch is hundreds of MB on that line. The reader used to append each chunk
 * to one string and split the whole buffer again on every read, which is
 * quadratic in the line length (and was most of what a federation slot
 * allocated). These feed one long line in small chunks and count how many
 * characters `String.prototype.split` and `indexOf` are asked to scan.
 */

import { afterEach, describe, it, expect } from 'vitest';
import { consumeParquetStream } from './parquet-stream-events.js';
import type { ParquetBatch } from './types.js';

function chunkedResponse(text: string, size: number): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < text.length; at += size) controller.enqueue(encoder.encode(text.slice(at, at + size)));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
const split = String.prototype.split;
const indexOf = String.prototype.indexOf;
afterEach(() => { String.prototype.split = split; String.prototype.indexOf = indexOf; });

/** Characters `split` and `indexOf` scan while `run` reads the stream. */
async function scanned(run: () => Promise<unknown>): Promise<number> {
  let chars = 0;
  String.prototype.split = function (this: string, ...args: Parameters<string['split']>) { chars += this.length; return split.apply(this, args); } as typeof split;
  String.prototype.indexOf = function (this: string, ...args: Parameters<string['indexOf']>) { chars += this.length; return indexOf.apply(this, args); } as typeof indexOf;
  try { await run(); } finally { String.prototype.split = split; String.prototype.indexOf = indexOf; }
  return chars;
}

describe('consumeParquetStream line reading', () => {
  // A long event line whose content the result reports (a 300k-character cache key), between ordinary events.
  const key = 'k'.repeat(300_000);
  const text = frame({ type: 'start', cache_key: key, total_estimate: 1 })
    + frame({ type: 'progress', processed: 1, total: 1 })
    + frame({ type: 'complete', stats: { total_meshes: 0 }, metadata: { schema: 'IFC4' } });

  it('reads every event whatever the chunk size', async () => {
    for (const size of [1, 13, 4096, text.length]) {
      const batches: ParquetBatch[] = [];
      const result = await consumeParquetStream(chunkedResponse(text, size), (b) => batches.push(b), 0);
      expect(result.cache_key).toBe(key); // the long line arrived whole, not cut at a chunk boundary
      expect(result.metadata).toEqual({ schema: 'IFC4' });
      expect(batches).toEqual([]);
    }
  });

  it('scans a long line a bounded number of times, not once per chunk', async () => {
    const chars = await scanned(() => consumeParquetStream(chunkedResponse(text, 1000), () => {}, 0));
    // 300 chunks of 1000 characters. Re-splitting the growing buffer on every read scans about
    // 300 * 300k / 2 = 45M characters; reading linearly scans each character a few times.
    expect(chars).toBeLessThan(5 * text.length);
    // And it did scan the input: a reader that stopped using split/indexOf would pass the upper bound at zero.
    expect(chars).toBeGreaterThanOrEqual(text.length);
  });
});
