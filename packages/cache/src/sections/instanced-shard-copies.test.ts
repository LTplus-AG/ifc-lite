/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { deepStrictEqual } from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { expect, it, vi } from 'vitest';
import { BufferReader, BufferWriter } from '../utils/buffer-utils.js';
import { readInstancedShards, writeInstancedShards } from './instanced-shards.js';

function encode(shards: ArrayBuffer[]) {
  const writer = new BufferWriter(128);
  writeInstancedShards(writer, shards);
  return writer.build();
}

it('copies each instanced shard once when restoring a cache section (#15259)', () => {
  const count = 32;
  const length = 8192;
  const shards = Array.from({ length: count }, (_, i) => new Uint8Array(length).fill(i).buffer);
  const section = encode(shards);
  const reader = new BufferReader(section);
  const control = new BufferReader(section);
  control.position = 8; // skip the count and first length
  const slice = vi.spyOn(Uint8Array.prototype, 'slice');
  let calibration: number, copies: number, restored: ArrayBuffer[];
  const slicedBuffers: ArrayBufferLike[] = [];
  try {
    control.readBytes(length);
    calibration = slice.mock.calls.length;
    slice.mockClear();
    restored = readInstancedShards(reader);
    copies = slice.mock.calls.length;
    for (const result of slice.mock.results) {
      if (result.type === 'return') slicedBuffers.push(result.value.buffer);
    }
  } finally {
    slice.mockRestore();
  }
  expect(calibration).toBe(1);
  expect(reader.remaining).toBe(0);
  deepStrictEqual(restored, shards);
  expect(copies).toBe(count * calibration);
  expect(slicedBuffers).toHaveLength(count);
  for (let i = 0; i < count; i++) {
    expect(restored[i]).toBe(slicedBuffers[i]);
  }
});

it('keeps shards transferable independently of the cache, siblings and trailing sections (#15259)', () => {
  const writer = new BufferWriter(64);
  writer.writeUint8(99);
  writeInstancedShards(writer, [new Uint8Array([1, 2]).buffer, new ArrayBuffer(0), new Uint8Array([3]).buffer]);
  writer.writeUint8(42);
  const cache = writer.build();
  const before = cache.slice(0);
  const reader = new BufferReader(cache);
  reader.position = 1;
  const [first, empty, last] = readInstancedShards(reader);
  expect(empty.byteLength).toBe(0);
  const moved = structuredClone(first, { transfer: [first] });
  expect(first.byteLength).toBe(0);
  expect(new Uint8Array(moved)).toEqual(new Uint8Array([1, 2]));
  new Uint8Array(last)[0] = 7;
  expect(reader.readUint8()).toBe(42);
  deepStrictEqual(cache, before);
});

class BorrowingReader extends BufferReader {
  constructor(private readonly payload: Uint8Array) {
    super(encode([new ArrayBuffer(payload.length)]));
  }
  override readBytes(length: number): Uint8Array {
    this.position += length;
    return this.payload;
  }
}

it('copies borrowed views from an overriding reader, including full-buffer views (#15259)', () => {
  const source = new Uint8Array([9, 2, 3, 8]);
  for (const view of [source, source.subarray(1, 3)]) {
    const reader = new BorrowingReader(view);
    const [shard] = readInstancedShards(reader);
    expect(reader.remaining).toBe(0);
    deepStrictEqual(new Uint8Array(shard), view);
    expect(shard).not.toBe(source.buffer);
  }
});

function checkBorrowedShard(view: Uint8Array, expected: number[]) {
  const source = new Uint8Array(view.buffer);
  const before = [...source];
  const reader = new BorrowingReader(view);
  const [shard] = readInstancedShards(reader);
  expect(reader.remaining).toBe(0);
  expect(shard).toBeInstanceOf(ArrayBuffer);
  deepStrictEqual([...new Uint8Array(shard)], expected);
  expect(shard).not.toBe(view.buffer);

  const moved = structuredClone(shard, { transfer: [shard] });
  expect(shard.byteLength).toBe(0);
  const bytes = new Uint8Array(moved);
  deepStrictEqual([...bytes], expected);
  bytes.fill(0);
  deepStrictEqual([...source], before);
}

it('copies only the borrowed span of a Node Buffer override (#15259)', () => {
  const source = new Uint8Array([9, 2, 3, 8]);
  checkBorrowedShard(Buffer.from(source.buffer, 1, 2), [2, 3]);
});

it('keeps a full-span Node Buffer override attached when the shard transfers (#15259)', () => {
  const source = new Uint8Array([9, 2, 3, 8]);
  checkBorrowedShard(Buffer.from(source.buffer), [9, 2, 3, 8]);
});

it('returns a private transferable shard from a SharedArrayBuffer override (#15259)', () => {
  const source = new Uint8Array(new SharedArrayBuffer(4));
  source.set([9, 2, 3, 8]);
  checkBorrowedShard(source.subarray(1, 3), [2, 3]);
});

it('preserves empty sections and zero-length shards from sparse input (#15259)', () => {
  expect(readInstancedShards(new BufferReader(encode([])))).toEqual([]);
  const sparse = new Array<ArrayBuffer>(2);
  sparse[1] = new Uint8Array([7]).buffer;
  const restored = readInstancedShards(new BufferReader(encode(sparse)));
  deepStrictEqual(restored, [new ArrayBuffer(0), sparse[1]]);
});

it('rejects a short payload before reading it (#15259)', () => {
  const reader = new BufferReader(encode([new ArrayBuffer(4)]).slice(0, -1));
  expect(() => readInstancedShards(reader)).toThrow('Truncated InstancedShards: shard 0 declares 4 bytes but only 3 remain');
  expect(reader.remaining).toBe(3);
});
