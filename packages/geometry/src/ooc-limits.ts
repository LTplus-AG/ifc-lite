/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Out-of-core size limits, with no dependencies, so the main-thread worker planner (`worker-count.ts`) reads them
 * without pulling in the scan or block-codec modules.
 */

/** First margin past a shard's `rangeEnd`; it grows 8x per retry. Records past 1 MiB are rare. */
export const SHARD_WINDOW_MARGIN_BYTES = 1 << 20;
/** The largest margin tried: a window is at most its shard plus this. */
export const SHARD_WINDOW_MAX_MARGIN_BYTES = 64 << 20;
/** SAB shards above this scan as sub-windows, so one window stays small. */
export const SAB_SUB_WINDOW_THRESHOLD_BYTES = 32 << 20;
/** The largest window one shard scan copies into a worker's wasm heap (its range, or sub-window, plus the largest margin). */
export const SHARD_WINDOW_MAX_BYTES = SAB_SUB_WINDOW_THRESHOLD_BYTES + SHARD_WINDOW_MAX_MARGIN_BYTES;
/** Decompressed-block cache each meshing worker keeps over a block-compressed source. */
export const DEFAULT_WORKER_BLOCK_CACHE_BYTES = 48 * 1024 * 1024;
