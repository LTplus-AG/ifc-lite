/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The die: a patch of the parser's index as it lies in memory, one block per bit.
 *
 * How to read it. Records of the file stand side by side, left to right, in file order. Each is one line of blocks
 * running away from you: its byteLength (Uint32), one byte of the source text, its expressId (Uint32), byteOffset
 * (Uint32) and typeIndex (Uint16), as in packages/parser/src/compact-entity-index-columns.ts. Bytes are
 * little-endian, so the low byte is the nearest; within a byte the high bit is. A raised block with light in it is a 1,
 * a low dark one a 0. The text band is ASCII and reads left to right like the line itself; the
 * camera falls into the decimal point of the hero line, 0x2E, in the hero line's own record.
 */
import type { IndexRows } from '../point/field.js';

export const PITCH = 1.2;
const BYTE_GAP = 0.6;
const AVENUE = 4.8;
/** Side of the square die in level units: the full stop of the hero line. */
export const SIDE = 176;
export const ROWS = 128;
/** Top of the die between the blocks. Level zero is the top of the bit the camera falls into. */
export const FLOOR = -2.3;
export const ZERO = 0.2;

/** The bit at the origin: bit 5 of the byte in the text band, in the hero line's own record. */
const FOCUS = { column: 1, bit: 5, row: 64 };

export interface Column { key: 'text' | 'expressIds' | 'byteOffsets' | 'byteLengths' | 'typeIndices'; bytes: number; height: number }
/** Nearest first. */
export const COLUMNS: readonly Column[] = [
  { key: 'byteLengths', bytes: 4, height: 1.9 },
  { key: 'text', bytes: 1, height: -FLOOR },
  { key: 'expressIds', bytes: 4, height: 1.7 },
  { key: 'byteOffsets', bytes: 4, height: 1.2 },
  { key: 'typeIndices', bytes: 2, height: 1.5 },
];

export interface Cell { column: number; byte: number; /** 7 is the high bit. */ bit: number; z: number }

const layout = (() => {
  const cells: Cell[] = [];
  const avenues: Array<{ column: number; z: number }> = [];
  let away = 0;
  COLUMNS.forEach(({ bytes }, column) => {
    if (column) away += AVENUE;
    avenues.push({ column, z: PITCH / 2 + AVENUE / 2 - away });
    for (let byte = 0; byte < bytes; byte += 1) {
      if (byte) away += BYTE_GAP;
      for (let bit = 7; bit >= 0; bit -= 1) {
        cells.push({ column, byte, bit, z: -away });
        away += PITCH;
      }
    }
  });
  const rowAt = (r: number): number => r * PITCH + Math.floor(r / 8) * BYTE_GAP;
  const dz = cells.find((cell) => cell.column === FOCUS.column && cell.bit === FOCUS.bit)?.z ?? 0;
  const dx = rowAt(FOCUS.row);
  return {
    cells: cells.map((cell) => ({ ...cell, z: cell.z - dz })),
    avenues: avenues.map((avenue) => ({ ...avenue, z: avenue.z - dz })),
    rows: Array.from({ length: ROWS }, (_, r) => rowAt(r) - dx),
  };
})();

export const CELLS = layout.cells;
/** Middle of the clear strip in front of each column. */
export const AVENUES = layout.avenues;
export const ROW_X = layout.rows;

/** Middle of the die, seen from the bit at the origin. */
export const CENTRE = {
  x: (ROW_X[0] + ROW_X[ROWS - 1]) / 2,
  z: (CELLS[0].z + CELLS[CELLS.length - 1].z) / 2,
};

export const valueOf = (index: IndexRows, column: number, row: number): number => index[COLUMNS[column].key][row] ?? 0;

export const bitOf = (index: IndexRows, cell: Cell, row: number): number =>
  Math.floor(valueOf(index, cell.column, row) / 2 ** (cell.byte * 8 + cell.bit)) % 2;

/** Three passes of a running mean: close to a Gaussian and the same cost for any width. */
function blur(source: Float32Array, size: number, radius: number): Float32Array {
  let from = Float32Array.from(source);
  let to = new Float32Array(source.length);
  const width = 2 * radius + 1;
  for (let pass = 0; pass < 6; pass += 1) {
    const [step, line] = pass % 2 ? [size, 1] : [1, size];
    for (let l = 0; l < size; l += 1) {
      let sum = 0;
      for (let i = -radius; i < size; i += 1) {
        if (i + radius < size) sum += from[l * line + (i + radius) * step];
        if (i - radius - 1 >= 0) sum -= from[l * line + (i - radius - 1) * step];
        if (i >= 0) to[l * line + i * step] = sum / width;
      }
    }
    [from, to] = [to, from];
  }
  return from;
}

export const MAP = 1024;

/**
 * The die from above, z downwards. R: the lit faces. G, B, A: the light they leave in the streets close by, over a
 * few blocks, and in the air over a district.
 */
export function paintDie(index: IndexRows): Uint8Array {
  const out = new Uint8Array(MAP * MAP * 4);
  const half = MAP / 2;
  const scale = MAP / SIDE;
  const seed = new Float32Array(half * half);
  const toMap = (v: number, centre: number): number => (v - centre + SIDE / 2) * scale;
  for (const cell of CELLS) {
    for (let r = 0; r < ROWS; r += 1) {
      if (!bitOf(index, cell, r)) continue;
      const x0 = toMap(ROW_X[r] - 0.5, CENTRE.x);
      const z0 = toMap(cell.z - 0.5, CENTRE.z);
      for (let y = Math.floor(z0); y < z0 + scale; y += 1) {
        const covery = Math.min(y + 1, z0 + scale) - Math.max(y, z0);
        for (let x = Math.floor(x0); x < x0 + scale; x += 1) {
          const cover = covery * (Math.min(x + 1, x0 + scale) - Math.max(x, x0));
          out[(y * MAP + x) * 4] = Math.min(255, out[(y * MAP + x) * 4] + cover * 255);
          seed[(y >> 1) * half + (x >> 1)] += cover / 4;
        }
      }
    }
  }
  const near = blur(seed, half, 1);
  const wide = blur(seed, half, 5);
  const air = blur(seed, half, 22);
  for (let y = 0; y < MAP; y += 1) {
    for (let x = 0; x < MAP; x += 1) {
      const from = (y >> 1) * half + (x >> 1);
      const o = (y * MAP + x) * 4;
      out[o + 1] = Math.min(255, near[from] * 255);
      out[o + 2] = Math.min(255, wide[from] * 255);
      out[o + 3] = Math.min(255, air[from] * 255);
    }
  }
  return out;
}
