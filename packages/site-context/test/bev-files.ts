/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The BEV's download service with made-up ground, written down block by block as it is asked for. */

import { crc32, deflateRawSync } from 'node:zlib';
import { expect } from 'vitest';

export type Ground = (east: number, north: number) => number | null;

const BLOCK = 512, SIZES = [50_001, 25_000, 12_500];
const NODATA = -9999;
/** Every block gets the same room, so its place in the file follows from its number. */
const ROOM = 1_300_000;

/** LZW without a single repetition: nine-bit codes, and the table cleared before they would grow. */
function lzw(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil((bytes.length + Math.ceil(bytes.length / 200) + 2) * 9 / 8));
  let at = 0, buffer = 0, held = 0;
  const put = (code: number) => {
    buffer = (buffer << 9 | code) & 0x1ffff;
    for (held += 9; held >= 8; held -= 8) out[at++] = buffer >>> (held - 8);
  };
  bytes.forEach((byte, i) => { if (i % 200 === 0) put(256); put(byte); });
  put(257);
  if (held) out[at++] = buffer << (8 - held);
  return out.subarray(0, at);
}

/** Heights as TIFF's floating point predictor stores them: the bytes by weight, each as the step from the one before. */
function predict(heights: Float32Array): Uint8Array {
  const out = new Uint8Array(heights.length * 4), view = new DataView(heights.buffer), row = BLOCK * 4;
  for (let i = 0; i < heights.length; i++) for (let byte = 0; byte < 4; byte++) {
    out[Math.floor(i / BLOCK) * row + byte * BLOCK + i % BLOCK] = view.getUint8(i * 4 + 3 - byte);
  }
  for (let start = 0; start < out.length; start += row) for (let i = start + row - 1; i > start; i--) out[i] -= out[i - 1];
  return out;
}

class File {
  private readonly head: Uint8Array;
  private readonly blocks = new Map<number, Uint8Array>();
  private readonly levels: Array<{ size: number; across: number; first: number }> = [];

  constructor(private readonly e: number, private readonly n: number, private readonly ground: Ground, shift: number, private readonly room: number) {
    let blocks = 0;
    for (const size of SIZES) {
      const across = Math.ceil(size / BLOCK);
      this.levels.push({ size, across, first: blocks });
      blocks += across * across;
    }
    this.head = new Uint8Array(1200 + blocks * 12);
    const view = new DataView(this.head.buffer);
    const big = (at: number, value: number) => view.setBigUint64(at, BigInt(value), true);
    view.setUint32(0, 0x002b4949, true); view.setUint32(4, 8, true); big(8, 16);
    const [extra, arrays] = [1000, 1200];
    [1, 1, 0].forEach((value, i) => view.setFloat64(extra + i * 8, value, true));
    [0, 0, 0, e - 0.5 + shift, n + 50_000.5, 0].forEach((value, i) => view.setFloat64(extra + 24 + i * 8, value, true));
    [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, 3035].forEach((value, i) => view.setUint16(extra + 72 + i * 2, value, true));
    let at = 16;
    this.levels.forEach(({ size, across, first }, level) => {
      const count = across * across, offsets = arrays + first * 12, lengths = offsets + count * 8;
      const tags: Array<[tag: number, type: number, count: number, value: number]> = [
        [256, 3, 1, size], [257, 3, 1, size], [258, 3, 1, 32], [259, 3, 1, 5], [262, 3, 1, 1], [277, 3, 1, 1], [317, 3, 1, 3],
        [322, 3, 1, BLOCK], [323, 3, 1, BLOCK], [324, 16, count, offsets], [325, 4, count, lengths], [339, 3, 1, 3],
        ...(level ? [] : [[33550, 12, 3, extra], [33922, 12, 6, extra + 24], [34735, 3, 16, extra + 72]] as Array<[number, number, number, number]>),
      ];
      big(at, tags.length);
      tags.forEach(([tag, type, amount, value], i) => {
        const entry = at + 8 + i * 20;
        view.setUint16(entry, tag, true); view.setUint16(entry + 2, type, true); big(entry + 4, amount); big(entry + 12, value);
      });
      at += 16 + tags.length * 20;
      big(at - 8, level < 2 ? at : 0);
      for (let i = 0; i < count; i++) {
        big(offsets + i * 8, this.head.length + (first + i) * room);
        view.setUint32(lengths + i * 4, room, true);
      }
    });
    expect(at).toBeLessThan(extra);
  }

  get length() { return this.head.length + SIZES.reduce((sum, size) => sum + Math.ceil(size / BLOCK) ** 2, 0) * this.room; }

  private block(index: number): Uint8Array {
    let data = this.blocks.get(index);
    if (data) return data;
    const { size, across, first } = this.levels.filter(level => level.first <= index).at(-1)!;
    const step = 50_001 / size;
    const [row, col] = [Math.floor((index - first) / across) * BLOCK, (index - first) % across * BLOCK];
    data = lzw(predict(Float32Array.from({ length: BLOCK * BLOCK }, (_, i) => {
      const x = col + i % BLOCK, y = row + Math.floor(i / BLOCK);
      return x >= size || y >= size ? 0 : this.ground(this.e - 0.5 + (x + 0.5) * step, this.n + 50_000.5 - (y + 0.5) * step) ?? NODATA;
    })));
    expect(data.length).toBeLessThan(this.room);
    this.blocks.set(index, data);
    return data;
  }

  read(start: number, end: number): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(end - start + 1);
    out.set(this.head.subarray(start, end + 1));
    for (let index = Math.max(0, Math.floor((start - this.head.length) / this.room)); this.head.length + index * this.room <= end; index++) {
      const from = this.head.length + index * this.room, data = this.block(index);
      const skip = Math.max(0, start - from);
      if (skip < data.length) out.set(data.subarray(skip, Math.max(skip, end + 1 - from)), from + skip - start);
    }
    return out;
  }
}

/** A ZIP of deflated files, laid out as the BEV's. */
export function zip(files: Record<string, Uint8Array>): Uint8Array<ArrayBuffer> {
  const local: Buffer[] = [], directory: Buffer[] = [];
  let at = 0;
  for (const [name, bytes] of Object.entries(files)) {
    const packed = deflateRawSync(bytes), head = Buffer.alloc(30), entry = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0); entry.writeUInt32LE(0x02014b50, 0);
    for (const [to, from] of [[head, 8], [entry, 10]] as const) {
      to.writeUInt16LE(8, from); to.writeUInt32LE(crc32(bytes), from + 6); to.writeUInt32LE(packed.length, from + 10);
      to.writeUInt32LE(bytes.length, from + 14); to.writeUInt16LE(name.length, from + 18);
    }
    entry.writeUInt32LE(at, 42);
    local.push(head, Buffer.from(name), packed); directory.push(entry, Buffer.from(name));
    at += 30 + name.length + packed.length;
  }
  const end = Buffer.alloc(22), entries = Buffer.concat(directory);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(directory.length / 2, 8); end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(entries.length, 12); end.writeUInt32LE(at, 16);
  return Uint8Array.from(Buffer.concat([...local, entries, end]));
}

/** The raster of the Höhen-Grid with other values: one row to a strip, 9999 where there is none. */
export function heightRaster(value: (row: number, col: number) => number | null, west = 9.496875): Uint8Array {
  const [cols, rows, data] = [1231, 649, 8192];
  const bytes = new Uint8Array(data + cols * rows * 4), view = new DataView(bytes.buffer);
  const [offsets, lengths, scale, tie, keys] = [1024, 3700, 6400, 6424, 6472];
  view.setUint32(0, 0x002a4949, true); view.setUint32(4, 8, true);
  const tags = [[256, 3, 1, cols], [257, 3, 1, rows], [258, 3, 1, 32], [259, 3, 1, 1], [262, 3, 1, 1], [273, 4, rows, offsets], [277, 3, 1, 1],
    [278, 3, 1, 1], [279, 4, rows, lengths], [339, 3, 1, 3], [33550, 12, 3, scale], [33922, 12, 6, tie], [34735, 3, 12, keys]];
  view.setUint16(8, tags.length, true);
  tags.forEach(([tag, type, count, at], i) => {
    view.setUint16(10 + i * 12, tag, true); view.setUint16(12 + i * 12, type, true);
    view.setUint32(14 + i * 12, count, true); view.setUint32(18 + i * 12, at, true);
  });
  [22.5 / 3600, 15 / 3600, 0].forEach((step, i) => view.setFloat64(scale + i * 8, step, true));
  [0, 0, 0, west, 49.05 + 7.5 / 3600, 0].forEach((at, i) => view.setFloat64(tie + i * 8, at, true));
  [1, 1, 0, 2, 1024, 0, 1, 2, 1025, 0, 1, 1].forEach((key, i) => view.setUint16(keys + i * 2, key, true));
  for (let row = 0; row < rows; row++) {
    view.setUint32(offsets + row * 4, data + row * cols * 4, true); view.setUint32(lengths + row * 4, cols * 4, true);
    for (let col = 0; col < cols; col++) view.setFloat32(data + (row * cols + col) * 4, value(row, col) ?? 9999, true);
  }
  return bytes;
}
export const heightArchive = (...raster: Parameters<typeof heightRaster>) => zip({ 'Aktualitaetsstand.txt': new Uint8Array(150), 'GV_Hoehengrid_V1.tif': heightRaster(...raster) });

/** `shift` moves the files off their published place. `room` is the length the files give for each block. `heights` answers for the Höhen-Grid. */
export function serveBev(ground: Ground, { shift = 0, room = ROOM, heights }: { shift?: number; room?: number; heights?: () => Response } = {}) {
  const files = new Map<string, File>();
  const requests: Array<{ file: string; range: string | null }> = [];
  const heightRequests: Array<{ url: string; headers: string[]; method?: string }> = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    const headers = new Headers(init?.headers);
    expect([...headers.keys()].filter(name => name !== 'range'), 'the service refuses any other header of a browser').toEqual([]);
    if (heights && String(input).includes('Hoehen_Grid')) {
      heightRequests.push({ url: String(input), headers: [...headers.keys()], method: init?.method });
      return heights();
    }
    const match = /^https:\/\/data\.bev\.gv\.at\/download\/ALS\/DTM\/20250915\/ALS_DTM_CRS3035RES50000mN(\d+)E(\d+)\.tif$/.exec(String(input));
    expect(match, String(input)).not.toBeNull();
    const [, n, e] = match!;
    const file = files.get(`${n}/${e}`) ?? new File(Number(e), Number(n), ground, shift, room);
    files.set(`${n}/${e}`, file);
    const range = headers.get('range');
    requests.push({ file: `N${n}E${e}`, range });
    if (init?.method === 'HEAD') return new Response(null, { headers: { etag: '"1"', 'content-length': String(file.length) } });
    const asked = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
    expect(asked, 'never a whole file').not.toBeNull();
    const [start, end] = [Number(asked![1]), Number(asked![2])];
    return new Response(file.read(start, end), { status: 206, headers: { etag: '"1"', 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${file.length}` } });
  };
  return { fetch, requests, heightRequests };
}
