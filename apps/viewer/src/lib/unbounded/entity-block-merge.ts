/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Joins neighbouring blocks of an index that has no room left (#14661).
 *
 * The scanner closes a block wherever the ids jump back. A file that jumps back every few records has millions of tiny
 * blocks. Joined, they say less precisely where an id is, so a lookup reads more. That is why only an index that is
 * full is joined, and no more than it takes to have room again.
 */

/** Blocks in the order of the file. */
export interface BlockColumns {
  minIds: Uint32Array;
  maxIds: Uint32Array;
  startLo: Uint32Array;
  startHi: Uint32Array;
  byteLens: Uint32Array;
}

const TWO32 = 2 ** 32;
/**
 * The scanner leaves out a record whose id needs more than 32 bits, and the mesher refuses every byte range with one in
 * it. `#4294967296=;` is the shortest. Blocks with room for it between them stay apart.
 */
const SKIPPED_RECORD_BYTES = 13;

/**
 * Each step joins blocks up to `bytes` together, unless more than `gap` ids lie between them. Each of those ids would
 * be looked for in the joined block for nothing. 64 bytes hold about one record, so a gap is at most as wide as the ids
 * of one block. The last steps are for files whose neighbouring records have unrelated ids. No step exceeds the 256 KiB
 * of an ordinary block.
 */
export const MERGE_STEPS: readonly { bytes: number; gap: number }[] = [
  ...[1, 2, 4, 8, 16, 32, 64, 128, 256].map(kib => ({ bytes: kib * 1024, gap: kib * 16 })),
  ...[2 ** 16, 2 ** 20, 2 ** 24, TWO32].map(gap => ({ bytes: 256 * 1024, gap })),
];

/** Join the first `count` blocks in place. Returns how many are left. */
export function mergeNeighbours(blocks: BlockColumns, count: number, bytes: number, gap: number): number {
  const { minIds, maxIds, startLo, startHi, byteLens } = blocks;
  let last = -1, lastStart = 0, lastEnd = 0;
  for (let i = 0; i < count; i++) {
    const min = minIds[i]!, max = maxIds[i]!, start = startHi[i]! * TWO32 + startLo[i]!, end = start + byteLens[i]!;
    const between = start - lastEnd;
    lastEnd = end;
    if (last >= 0 && end - lastStart <= bytes && between < SKIPPED_RECORD_BYTES && min - maxIds[last]! <= gap && minIds[last]! - max <= gap) {
      if (min < minIds[last]!) minIds[last] = min;
      if (max > maxIds[last]!) maxIds[last] = max;
      byteLens[last] = end - lastStart;
      continue;
    }
    last++;
    lastStart = start;
    minIds[last] = min;
    maxIds[last] = max;
    startLo[last] = startLo[i]!;
    startHi[last] = startHi[i]!;
    byteLens[last] = byteLens[i]!;
  }
  return last + 1;
}
