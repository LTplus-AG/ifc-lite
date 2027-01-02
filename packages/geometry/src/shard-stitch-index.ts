/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Canonical sorted SAB index construction and shared compressed-block assembly
 * from parallel shard results. Keeps `shard-stitch.ts` and `geometry-parallel.ts`
 * small and independently testable.
 */

import type { BlockedSourceTransfer } from './blocked-source-types.js';
import { FILE_SHARD_BLOCK_SIZE } from './shard-file-ranges.js';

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
  if (n > 1) {
    let prev = ids[0];
    for (let i = 1; i < n; i++) {
      const cur = ids[i];
      if (cur <= prev) {
        strictlyAsc = false;
        if (cur < prev) {
          nonDecreasing = false;
          break;
        }
      }
      prev = cur;
    }
  }

  if (strictlyAsc) {
    return { ids, starts, lengths, ...(typeIndices ? { typeIndices } : {}), uniqueCount: n };
  }

  if (nonDecreasing) {
    let unique = 1;
    for (let i = 1, prev = ids[0]; i < n; i++) {
      const cur = ids[i];
      if (cur !== prev) { unique++; prev = cur; }
    }
    const outIds = allocU32Sab(unique), outStarts = allocU32Sab(unique), outLengths = allocU32Sab(unique);
    const outTypes = typeIndices ? allocU16Sab(unique) : undefined;
    let w = 0, curId = ids[0];
    for (let i = 1; i < n; i++) {
      const nextId = ids[i];
      if (nextId !== curId) {
        const last = i - 1;
        outIds[w] = curId; outStarts[w] = starts[last]; outLengths[w] = lengths[last];
        if (outTypes && typeIndices) outTypes[w] = typeIndices[last];
        w++; curId = nextId;
      }
    }
    const last = n - 1;
    outIds[w] = curId; outStarts[w] = starts[last]; outLengths[w] = lengths[last];
    if (outTypes && typeIndices) outTypes[w] = typeIndices[last];
    return { ids: outIds, starts: outStarts, lengths: outLengths, ...(outTypes ? { typeIndices: outTypes } : {}), uniqueCount: unique };
  }

  // Stable 2-pass 16-bit LSD radix sort on row indices [0..n).
  // Compute low & high 16-bit histograms in one linear pass to skip the random gather before pass 2.
  const countsLow = new Uint32Array(65536), countsHigh = new Uint32Array(65536);
  let order = new Uint32Array(n);
  let maxId = 0;
  for (let i = 0; i < n; i++) {
    const id = ids[i];
    if (id > maxId) maxId = id;
    countsLow[id & 0xffff]++;
    countsHigh[id >>> 16]++;
  }
  const maxLow = maxId > 0xffff ? 0xffff : maxId;
  let sum = 0;
  for (let b = 0; b <= maxLow; b++) { const c = countsLow[b]; countsLow[b] = sum; sum += c; }
  for (let i = 0; i < n; i++) order[countsLow[ids[i] & 0xffff]++] = i;

  const maxHigh = maxId >>> 16;
  if (maxHigh > 0) {
    let nonEmptyHigh = 0;
    sum = 0;
    for (let b = 0; b <= maxHigh; b++) {
      const c = countsHigh[b];
      if (c > 0) nonEmptyHigh++;
      countsHigh[b] = sum; sum += c;
    }
    if (nonEmptyHigh > 1) {
      const tmp = new Uint32Array(n);
      for (let i = 0; i < n; i++) {
        const row = order[i];
        tmp[countsHigh[ids[row] >>> 16]++] = row;
      }
      order = tmp;
    }
  }

  // Count unique IDs keeping the LAST row for each equal ID (stable radix sort preserves file order).
  let unique = 1;
  for (let i = 1, prevId = ids[order[0]]; i < n; i++) {
    const cur = ids[order[i]];
    if (cur !== prevId) { unique++; prevId = cur; }
  }
  const outIds = allocU32Sab(unique), outStarts = allocU32Sab(unique), outLengths = allocU32Sab(unique);
  const outTypes = typeIndices ? allocU16Sab(unique) : undefined;
  let w = 0, curRow = order[0], curId = ids[curRow];
  for (let i = 1; i < n; i++) {
    const nextRow = order[i], nextId = ids[nextRow];
    if (nextId !== curId) {
      outIds[w] = curId; outStarts[w] = starts[curRow]; outLengths[w] = lengths[curRow];
      if (outTypes && typeIndices) outTypes[w] = typeIndices[curRow];
      w++;
    }
    curRow = nextRow; curId = nextId;
  }
  outIds[w] = curId; outStarts[w] = starts[curRow]; outLengths[w] = lengths[curRow];
  if (outTypes && typeIndices) outTypes[w] = typeIndices[curRow];
  return { ids: outIds, starts: outStarts, lengths: outLengths, ...(outTypes ? { typeIndices: outTypes } : {}), uniqueCount: unique };
}

export interface FileShardBlockPiece {
  compressedBlocks: Uint8Array;
  blockSizes: Uint32Array;
  storedMask: Uint8Array;
  sha256ChunkHexes: string[];
}

function bytesToHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Streaming pure-JS SHA-256 over byte slices (fallback when WebCrypto is unavailable). */
function sha256FallbackHex(chunks: readonly Uint8Array[]): string {
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const block = new Uint8Array(64);
  let blockLen = 0;
  let totalBytes = 0;
  const compress = (src: Uint8Array, off: number) => {
    for (let i = 0; i < 16; i++) {
      const p = off + i * 4;
      w[i] = ((src[p] << 24) | (src[p + 1] << 16) | (src[p + 2] << 8) | src[p + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  };
  for (const chunk of chunks) {
    totalBytes += chunk.byteLength;
    let pos = 0;
    if (blockLen > 0) {
      const take = Math.min(64 - blockLen, chunk.byteLength);
      block.set(chunk.subarray(0, take), blockLen);
      blockLen += take; pos += take;
      if (blockLen === 64) { compress(block, 0); blockLen = 0; }
    }
    while (pos + 64 <= chunk.byteLength) { compress(chunk, pos); pos += 64; }
    if (pos < chunk.byteLength) {
      block.set(chunk.subarray(pos), 0);
      blockLen = chunk.byteLength - pos;
    }
  }
  block[blockLen++] = 0x80;
  if (blockLen > 56) { block.fill(0, blockLen, 64); compress(block, 0); blockLen = 0; }
  block.fill(0, blockLen, 56);
  const totalBits = BigInt(totalBytes) * 8n;
  const dv = new DataView(block.buffer, block.byteOffset, 64);
  dv.setUint32(56, Number((totalBits >> 32n) & 0xffff_ffffn), false);
  dv.setUint32(60, Number(totalBits & 0xffff_ffffn), false);
  compress(block, 0);
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false); outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false); outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false); outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false); outView.setUint32(28, h7, false);
  return bytesToHex(out);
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
  const expectedBlocks = Math.ceil(fileSize / FILE_SHARD_BLOCK_SIZE);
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
  if (totalBlocks !== expectedBlocks) {
    throw new Error(
      `assembleBlockedSource: totalBlocks (${totalBlocks}) !== expected (${expectedBlocks}) for fileSize=${fileSize}`,
    );
  }
  let checkBlock = 0;
  for (let pi = 0; pi < pieces.length; pi++) {
    const p = pieces[pi];
    for (let i = 0; i < p.blockSizes.length; i++, checkBlock++) {
      const mode = p.storedMask[i];
      if (mode !== 0 && mode !== 1 && mode !== 2) {
        throw new Error(`assembleBlockedSource piece ${pi} block ${i}: unknown storedMask ${mode}`);
      }
      if (mode === 1) {
        const expectedLen = Math.min(FILE_SHARD_BLOCK_SIZE, fileSize - checkBlock * FILE_SHARD_BLOCK_SIZE);
        if (p.blockSizes[i] !== expectedLen) {
          throw new Error(
            `assembleBlockedSource piece ${pi} block ${i}: verbatim block size (${p.blockSizes[i]}) !== expected (${expectedLen})`,
          );
        }
      }
    }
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

  let contentKey = placementIdentity;
  if (!contentKey) {
    const header = new Uint8Array(12);
    const dv = new DataView(header.buffer);
    dv.setUint32(0, Math.floor(fileSize / 0x1_0000_0000), false);
    dv.setUint32(4, fileSize >>> 0, false);
    dv.setUint32(8, totalBlocks >>> 0, false);
    const indexBytes = new Uint8Array(index.buffer, index.byteOffset, index.byteLength);
    contentKey = `blocked-sha256-${sha256FallbackHex([header, storedMask, indexBytes, blocks])}`;
  }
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
