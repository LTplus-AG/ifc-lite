/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';
import { BufferReader, BufferWriter } from './buffer-utils.js';

// #15259. Each cached mesh carries a length-prefixed IFC type.
it('allocates a single UTF-8 codec per direction across many mesh type fields', () => {
  const types = Array.from({ length: 512 }, (_, i) => i % 2 ? 'IfcWall' : 'IfcWindow');
  let encoders = 0;
  let decoders = 0;
  const decoded: string[] = [];
  let sample: string;
  let control: number[];
  let remaining: number;
  try {
    vi.stubGlobal('TextEncoder', class extends TextEncoder {
      constructor() { super(); encoders++; }
    });
    vi.stubGlobal('TextDecoder', class extends TextDecoder {
      constructor(...args: ConstructorParameters<typeof TextDecoder>) { super(...args); decoders++; }
    });
    // Calibrate both counters with the real codecs before measuring the cache.
    sample = new TextDecoder().decode(new TextEncoder().encode('IfcSlab'));
    control = [encoders, decoders];
    encoders = 0;
    decoders = 0;
    const writer = new BufferWriter(64);
    for (const type of types) writer.writeString(type);
    const reader = new BufferReader(writer.build());
    for (let i = 0; i < types.length; i++) decoded.push(reader.readString());
    remaining = reader.remaining;
  } finally {
    vi.unstubAllGlobals();
  }
  expect(sample).toBe('IfcSlab');
  expect(control).toEqual([1, 1]);
  expect(decoded).toEqual(types);
  expect(remaining).toBe(0);
  expect([encoders, decoders]).toEqual([1, 1]);
});

it('keeps UTF-8 lengths, empty fields and replacement characters across chunk boundaries', () => {
  const writer = new BufferWriter(8);
  writer.writeString('é');
  writer.writeString('');
  writer.writeString('\ud800');
  writer.writeString('🚪');
  const buffer = writer.build();
  expect([...new Uint8Array(buffer)]).toEqual([
    2, 0, 0, 0, 0xc3, 0xa9,
    0, 0, 0, 0,
    3, 0, 0, 0, 0xef, 0xbf, 0xbd,
    4, 0, 0, 0, 0xf0, 0x9f, 0x9a, 0xaa,
  ]);
  const reader = new BufferReader(buffer);
  expect(Array.from({ length: 4 }, () => reader.readString())).toEqual(['é', '', '\ufffd', '🚪']);
  expect(reader.remaining).toBe(0);
});

it('resets partial sequences and BOM handling per field and checks lengths before decoding', () => {
  const reader = new BufferReader(Uint8Array.of(
    1, 0, 0, 0, 0xc3,
    1, 0, 0, 0, 0xa9,
    4, 0, 0, 0, 0xef, 0xbb, 0xbf, 65,
    4, 0, 0, 0, 0xef, 0xbb, 0xbf, 66,
    2, 0, 0, 0, 67,
  ).buffer);
  expect(Array.from({ length: 4 }, () => reader.readString())).toEqual(['\ufffd', '\ufffd', 'A', 'B']);
  expect(() => reader.readString()).toThrow(/need 2 bytes at offset 30, only 1 remain/);
  expect(reader.remaining).toBe(1);
});
