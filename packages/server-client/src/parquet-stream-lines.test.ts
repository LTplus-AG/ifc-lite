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

import { afterEach, describe, it, expect, vi } from 'vitest';
import { consumeParquetStream } from './parquet-stream-events.js';
import type { ParquetBatch } from './types.js';

/** `text` encoded once and delivered `size` BYTES at a time, so multi-byte characters straddle chunk boundaries. */
function chunkedResponse(text: string, size: number): Response {
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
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
  afterEach(() => { vi.restoreAllMocks(); });
  const stream = (key: string) => frame({ type: 'start', cache_key: key, total_estimate: 1 })
    + frame({ type: 'progress', processed: 1, total: 1 })
    + frame({ type: 'complete', stats: { total_meshes: 0, note: key.slice(0, 40) }, metadata: { schema: 'IFC4', name: 'Haus €' } });

  /** Read `text` in `size`-byte chunks; every event the result reports must be intact and nothing may be skipped as malformed. */
  async function readsIntact(key: string, size: number) {
    const warn = vi.spyOn(console, 'warn');
    const batches: ParquetBatch[] = [];
    const result = await consumeParquetStream(chunkedResponse(stream(key), size), (b) => batches.push(b), performance.now());
    expect(result.cache_key, `start event, ${size}-byte chunks`).toBe(key);
    expect(result.stats, `complete event, ${size}-byte chunks`).toEqual({ total_meshes: 0, note: key.slice(0, 40) });
    expect(result.metadata, `complete event, ${size}-byte chunks`).toEqual({ schema: 'IFC4', name: 'Haus €' });
    expect(batches).toEqual([]);
    expect(warn, `no event skipped as malformed with ${size}-byte chunks`).not.toHaveBeenCalled();
    warn.mockRestore();
  }

  it('reassembles every event intact at every split point, multi-byte characters included', async () => {
    // é (2 bytes), € (3 bytes) and 😀 (4 bytes, a surrogate pair): chunks of 1..13 bytes cut each of them at every offset.
    const key = 'Haus-é-€-😀-'.repeat(8);
    for (let size = 1; size <= 13; size++) await readsIntact(key, size);
  });

  it('reassembles a long line intact at network-sized chunks', async () => {
    // 300k characters with a multi-byte character every 1000, so many chunk boundaries fall inside one.
    const key = Array.from({ length: 300 }, (_, i) => 'k'.repeat(997) + (i % 2 ? '€' : '😀')).join('');
    for (const size of [997, 4096, 65_536]) await readsIntact(key, size);
  });

  it('scans a long line a bounded number of times, not once per chunk', async () => {
    const text = stream('k'.repeat(300_000));
    const chars = await scanned(() => consumeParquetStream(chunkedResponse(text, 1000), () => {}, performance.now()));
    // 300 chunks of 1000 bytes. Re-splitting the growing buffer on every read scans about
    // 300 * 300k / 2 = 45M characters; reading linearly scans each character a few times.
    expect(chars).toBeLessThan(5 * text.length);
    // And it did scan the input: a reader that stopped using split/indexOf would pass the upper bound at zero.
    expect(chars).toBeGreaterThanOrEqual(text.length);
  });
});
