/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A consumer that stored the batches of a cross-batch stream (#5407) replays
 * them with the decoders the package index exports, without the SSE response
 * the live reader needs. The replay must give what the live reader gave on
 * the same server bytes (`__fixtures__/stream-cross-batch.sse`).
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as api from './index.js';
import { SharedShapeTracker } from './parquet-shared-shapes.js';
import { consumeParquetStream } from './parquet-stream-events.js';
import { decodeCrossBatch, decodeCrossBatchShapes, StreamShapeStore } from './parquet-stream-shapes.js';
import type { ParquetBatch } from './types.js';

interface StoredBatch {
  bytes: ArrayBuffer;
  vertexBase: number;
  indexBase: number;
  batchNumber: number;
}

const sse = readFileSync(new URL('./__fixtures__/stream-cross-batch.sse', import.meta.url), 'utf8');

/** What a consumer keeps of each `batch` event: its Parquet bytes and where its tables start. */
function storedBatches(): StoredBatch[] {
  const stored: StoredBatch[] = [];
  for (const line of sse.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const event = JSON.parse(line.slice(5)) as { type: string; data: string; vertex_base: number; index_base: number; batch_number: number };
    if (event.type !== 'batch') continue;
    const bytes = Uint8Array.from(Buffer.from(event.data, 'base64'));
    stored.push({ bytes: bytes.buffer, vertexBase: event.vertex_base, indexBase: event.index_base, batchNumber: event.batch_number });
  }
  return stored;
}

async function live(sharedShapes: boolean): Promise<ParquetBatch[]> {
  const batches: ParquetBatch[] = [];
  await consumeParquetStream(new Response(sse), (b) => batches.push(b), 0, sharedShapes);
  return batches;
}

describe('replaying stored cross-batch batches', () => {
  it('exposes the cross-batch decoders on the package index', () => {
    expect(api.StreamShapeStore).toBe(StreamShapeStore);
    expect(api.SharedShapeTracker).toBe(SharedShapeTracker);
    expect(api.decodeCrossBatch).toBe(decodeCrossBatch);
    expect(api.decodeCrossBatchShapes).toBe(decodeCrossBatchShapes);
  });

  it('rebuilds the flat meshes the live reader gave', async () => {
    const store = new StreamShapeStore();
    const replayed = [];
    for (const b of storedBatches()) replayed.push(await decodeCrossBatch(b.bytes, store, b.vertexBase, b.indexBase, b.batchNumber));

    const expected = await live(false);
    expect(replayed.length).toBeGreaterThanOrEqual(3);
    expect(replayed).toEqual(expected.map((b) => b.meshes));
  });

  it('keeps the shared shape shared, as the live reader does', async () => {
    const store = new StreamShapeStore();
    const tracker = new SharedShapeTracker();
    const replayed = [];
    for (const b of storedBatches()) replayed.push(await decodeCrossBatchShapes(b.bytes, store, tracker, b.vertexBase, b.indexBase, b.batchNumber));

    const expected = await live(true);
    expect(replayed.map((g) => g.meshes)).toEqual(expected.map((b) => b.meshes));
    expect(replayed.map((g) => g.shapes)).toEqual(expected.map((b) => b.shared_shapes ?? []));
    expect(replayed.flatMap((g) => g.shapes).reduce((n, s) => n + s.occurrences.length, 0)).toBe(5);
  });

  it('refuses a stored batch replayed out of order', async () => {
    const [, second] = storedBatches();
    await expect(decodeCrossBatch(second.bytes, new StreamShapeStore(), second.vertexBase, second.indexBase, second.batchNumber)).rejects.toThrow(/batch 2 arrived after batch 0/);
  });
});
