/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure shard-range alignment constants and partitioning for file-backed scans.
 *
 * Kept separate from `shard-file-scan.ts` so the main-thread worker pool can
 * align shard ranges without pulling the worker-only `FileReaderSync` + LZ4
 * compressor into the viewer's eager startup bundle.
 */

/** Align shard splits to 1 MiB — exact multiple of 16 KiB blocks and 1 MiB SHA chunks. */
export const FILE_SHARD_ALIGN_BYTES = 1024 * 1024;
/** 16 KiB LZ4 block size: 4x faster random sparse misses and 4x more cached blocks vs 64 KiB for ~3% ratio delta. */
export const FILE_SHARD_BLOCK_SIZE = 16 * 1024;

/** Partition `[0, fileSize)` into non-empty ranges aligned to 1 MiB boundaries. */
export function alignFileShardRanges(fileSize: number, count: number): Array<[number, number]> {
  if (fileSize <= 0) return [[0, 0]];
  const fullUnits = Math.floor(fileSize / FILE_SHARD_ALIGN_BYTES);
  const req = Number.isFinite(count) ? Math.floor(count) : 1;
  const effCount = Math.max(1, Math.min(req, Math.max(1, fullUnits)));
  if (effCount === 1) return [[0, fileSize]];
  const ranges: Array<[number, number]> = [];
  let prev = 0;
  for (let i = 0; i < effCount; i++) {
    const end = i + 1 === effCount
      ? fileSize
      : Math.floor(((i + 1) * fullUnits) / effCount) * FILE_SHARD_ALIGN_BYTES;
    ranges.push([prev, end]);
    prev = end;
  }
  return ranges;
}
