/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Canonical sorted SAB index construction and shared compressed-block assembly
 * from parallel shard results. Keeps `shard-stitch.ts` and `geometry-parallel.ts`
 * small and independently testable.
 */

import type { BlockedSourceTransfer } from './blocked-source.js';
import { FILE_SHARD_BLOCK_SIZE } from './shard-file-scan.js';

export interface SortedSabIndex {
  ids: Uint32Array;
  starts: Uint32Array;
  lengths: Uint32Array;
  typeIndices?: Uint16Array;
  uniqueCount: number;
}

function allocU32Sab(length: number): Uint32Array {
  return new Uint32Array(
    typeof SharedArrayBuffer !== 'undefined'
      ? new SharedArrayBuffer(length * 4)
      : new ArrayBuffer(length * 4),
  );
}

function allocU16Sab(length: number): Uint16Array {
  return new Uint16Array(
    typeof SharedArrayBuffer !== 'undefined'
      ? new SharedArrayBuffer(length * 2)
      : new ArrayBuffer(length * 2),
  );
}

/**
 * Build ONE ID-ascending, last-wins-deduplicated SAB index shared zero-copy by
 * the sparse pre-pass, every OOC geometry worker, the parser worker, and main.
 *
 * Fast path (~15 ms, zero copies): when `ids` is already strictly ascending
 * (the common case for Revit/ArchiCAD/Tekla/tiled IFCs), returns the input SAB
 * views directly. Otherwise performs a stable 2-pass 16-bit LSD radix sort
 * (~180 ms for 13M entries) and compacts keeping the last occurrence per id.
 */
export function buildSortedSabIndex(
  ids: Uint32Array,
  starts: Uint32Array,
  lengths: Uint32Array,
  typeIndices?: Uint16Array,
): SortedSabIndex {
  const n = ids.length;
  let strictlyAsc = true;
  let nonDecreasing = true;
  for (let i = 1; i < n; i++) {
    if (ids[i] <= ids[i - 1]) {
      strictlyAsc = false;
      if (ids[i] < ids[i - 1]) {
        nonDecreasing = false;
        break;
      }
    }
  }

  if (strictlyAsc) {
    return { ids, starts, lengths, ...(typeIndices ? { typeIndices } : {}), uniqueCount: n };
  }

  if (nonDecreasing) {
    let unique = 0;
    for (let i = 0; i < n; i++) {
      if (i + 1 === n || ids[i] !== ids[i + 1]) unique++;
    }
    const outIds = allocU32Sab(unique);
    const outStarts = allocU32Sab(unique);
    const outLengths = allocU32Sab(unique);
    const outTypes = typeIndices ? allocU16Sab(unique) : undefined;
    let w = 0;
    for (let i = 0; i < n; i++) {
      if (i + 1 === n || ids[i] !== ids[i + 1]) {
        outIds[w] = ids[i];
        outStarts[w] = starts[i];
        outLengths[w] = lengths[i];
        if (outTypes && typeIndices) outTypes[w] = typeIndices[i];
        w++;
      }
    }
    return {
      ids: outIds,
      starts: outStarts,
      lengths: outLengths,
      ...(outTypes ? { typeIndices: outTypes } : {}),
      uniqueCount: unique,
    };
  }

  // Stable 2-pass 16-bit LSD radix sort on row indices [0..n).
  const counts = new Uint32Array(65536);
  let order = new Uint32Array(n);
  let maxId = 0;
  for (let i = 0; i < n; i++) {
    const id = ids[i];
    if (id > maxId) maxId = id;
    counts[id & 0xffff]++;
  }
  let sum = 0;
  for (let b = 0; b < 65536; b++) {
    const c = counts[b];
    counts[b] = sum;
    sum += c;
  }
  for (let i = 0; i < n; i++) {
    const bucket = ids[i] & 0xffff;
    order[counts[bucket]++] = i;
  }

  if (maxId > 0xffff) {
    const tmp = new Uint32Array(n);
    counts.fill(0);
    for (let i = 0; i < n; i++) counts[(ids[order[i]] >>> 16) & 0xffff]++;
    sum = 0;
    for (let b = 0; b < 65536; b++) {
      const c = counts[b];
      counts[b] = sum;
      sum += c;
    }
    for (let i = 0; i < n; i++) {
      const row = order[i];
      const bucket = (ids[row] >>> 16) & 0xffff;
      tmp[counts[bucket]++] = row;
    }
    order = tmp;
  }

  // Count unique IDs keeping the LAST row for each equal ID (stable radix sort preserves file order).
  let unique = 0;
  for (let i = 0; i < n; i++) {
    if (i + 1 === n || ids[order[i]] !== ids[order[i + 1]]) unique++;
  }
  const outIds = allocU32Sab(unique);
  const outStarts = allocU32Sab(unique);
  const outLengths = allocU32Sab(unique);
  const outTypes = typeIndices ? allocU16Sab(unique) : undefined;
  let w = 0;
  for (let i = 0; i < n; i++) {
    if (i + 1 === n || ids[order[i]] !== ids[order[i + 1]]) {
      const row = order[i];
      outIds[w] = ids[row];
      outStarts[w] = starts[row];
      outLengths[w] = lengths[row];
      if (outTypes && typeIndices) outTypes[w] = typeIndices[row];
      w++;
    }
  }
  return {
    ids: outIds,
    starts: outStarts,
    lengths: outLengths,
    ...(outTypes ? { typeIndices: outTypes } : {}),
    uniqueCount: unique,
  };
}

export interface FileShardBlockPiece {
  compressedBlocks: Uint8Array;
  blockSizes: Uint32Array;
  storedMask: Uint8Array;
  sha256ChunkHexes: string[];
}

function bytesToHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

/**
 * Stitch per-shard compressed 64 KiB blocks into ONE SAB-backed
 * {@link BlockedSourceTransfer} and finalize the exact `placement-sha256-1m-v1`
 * identity from the ordered 1 MiB chunk digests.
 */
export async function assembleBlockedSource(
  pieces: readonly FileShardBlockPiece[],
  fileSize: number,
): Promise<{ blockedSource: BlockedSourceTransfer; placementIdentity: string | undefined }> {
  if (!Number.isInteger(fileSize) || fileSize < 0) {
    throw new RangeError(`assembleBlockedSource invalid fileSize: ${fileSize}`);
  }
  let totalCompressed = 0;
  let totalBlocks = 0;
  for (let pi = 0; pi < pieces.length; pi++) {
    const p = pieces[pi];
    if (p.storedMask.length !== p.blockSizes.length) {
      throw new Error(
        `assembleBlockedSource piece ${pi}: storedMask length (${p.storedMask.length}) !== blockSizes length (${p.blockSizes.length})`,
      );
    }
    let pieceBytes = 0;
    for (let i = 0; i < p.blockSizes.length; i++) pieceBytes += p.blockSizes[i];
    if (pieceBytes !== p.compressedBlocks.byteLength) {
      throw new Error(
        `assembleBlockedSource piece ${pi}: sum(blockSizes)=${pieceBytes} !== compressedBlocks.byteLength=${p.compressedBlocks.byteLength}`,
      );
    }
    totalCompressed += p.compressedBlocks.byteLength;
    totalBlocks += p.blockSizes.length;
  }
  const expectedBlocks = Math.ceil(fileSize / FILE_SHARD_BLOCK_SIZE);
  if (totalBlocks !== expectedBlocks) {
    throw new Error(
      `assembleBlockedSource: totalBlocks (${totalBlocks}) !== expected (${expectedBlocks}) for fileSize=${fileSize}`,
    );
  }
  if (totalCompressed > 0xffff_ffff) {
    throw new RangeError(`assembleBlockedSource: compressed payload (${totalCompressed} B) exceeds u32 index capacity`);
  }
  const sabAvailable = typeof SharedArrayBuffer !== 'undefined';
  const blocks = new Uint8Array(
    sabAvailable ? new SharedArrayBuffer(totalCompressed) : new ArrayBuffer(totalCompressed),
  );
  const index = new Uint32Array(
    sabAvailable ? new SharedArrayBuffer((totalBlocks + 1) * 4) : new ArrayBuffer((totalBlocks + 1) * 4),
  );
  const storedMask = new Uint8Array(
    sabAvailable ? new SharedArrayBuffer(totalBlocks) : new ArrayBuffer(totalBlocks),
  );

  let byteCursor = 0;
  let blockCursor = 0;
  const allShaChunks: string[] = [];
  let shaComplete = true;
  for (const p of pieces) {
    blocks.set(p.compressedBlocks, byteCursor);
    storedMask.set(p.storedMask, blockCursor);
    for (let i = 0; i < p.blockSizes.length; i++) {
      index[blockCursor++] = byteCursor;
      byteCursor += p.blockSizes[i];
    }
    if (p.sha256ChunkHexes.length === 0 && p.blockSizes.length > 0) shaComplete = false;
    else for (const h of p.sha256ChunkHexes) allShaChunks.push(h);
  }
  index[blockCursor] = byteCursor;

  let placementIdentity: string | undefined;
  const expectedChunks = Math.ceil(fileSize / (1024 * 1024));
  if (shaComplete && allShaChunks.length === expectedChunks && typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      const joined = [`placement-sha256-1m-v1:${fileSize}`, ...allShaChunks].join(':');
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(joined));
      placementIdentity = `placement-sha256-1m-v1:${bytesToHex(digest)}`;
    } catch (err) {
      console.warn('[shard-stitch-index] SHA-256 finalization failed; degrading placement identity:', err);
    }
  }

  const contentKey = placementIdentity ?? `blocked-${fileSize.toString(16)}-${totalCompressed.toString(16)}`;
  return {
    blockedSource: {
      kind: 'blocked',
      blocks,
      index,
      storedMask,
      blockSize: FILE_SHARD_BLOCK_SIZE,
      totalLength: fileSize,
      contentKey,
    },
    placementIdentity,
  };
}
