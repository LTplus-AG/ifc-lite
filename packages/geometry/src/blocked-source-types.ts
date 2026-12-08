/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight types and guards for shared block-compressed OOC source backings.
 *
 * Kept separate from `blocked-source.ts` so main-thread pool orchestration does
 * not pull `fflate` / `lz4-block` / `out-of-core` into the eager startup bundle.
 */

export interface BlockedSourceTransfer {
  kind: 'blocked';
  blocks: Uint8Array;
  index: Uint32Array;
  storedMask: Uint8Array;
  blockSize: number;
  totalLength: number;
  contentKey: string;
}

export type SharedSourceBacking = SharedArrayBuffer | BlockedSourceTransfer;

export function isBlockedSourceTransfer(value: unknown): value is BlockedSourceTransfer {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<BlockedSourceTransfer>;
  return candidate.kind === 'blocked'
    && candidate.blocks instanceof Uint8Array
    && candidate.index instanceof Uint32Array
    && candidate.storedMask instanceof Uint8Array
    && typeof candidate.blockSize === 'number'
    && typeof candidate.totalLength === 'number'
    && typeof candidate.contentKey === 'string';
}

/** Decompressed-block cache each meshing worker keeps over a block-compressed source. */
export const DEFAULT_WORKER_BLOCK_CACHE_BYTES = 48 * 1024 * 1024;

export function sharedSourceByteLength(source: SharedSourceBacking): number {
  return isBlockedSourceTransfer(source) ? source.totalLength : source.byteLength;
}
