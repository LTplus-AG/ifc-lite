/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Binary format parsing for packed geometry cache shards.
 *
 * Decodes the binary shard format emitted by the native Rust geometry
 * pipeline into GeometryBatch objects consumable by the renderer.
 */

import type { GeometryBatch } from './platform-bridge.js';
import type { MeshData } from './types.js';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/**
 * Convert an unknown payload (ArrayBuffer, Uint8Array, or number[]) into an
 * ArrayBuffer suitable for DataView / TypedArray construction.
 */
export function toArrayBuffer(payload: unknown): ArrayBuffer {
  if (payload instanceof ArrayBuffer) {
    return payload;
  }
  if (payload instanceof Uint8Array) {
    if (
      payload.byteOffset === 0
      && payload.byteLength === payload.buffer.byteLength
      && payload.buffer instanceof ArrayBuffer
    ) {
      return payload.buffer;
    }
    return payload.slice().buffer;
  }
  if (Array.isArray(payload)) {
    return Uint8Array.from(payload as number[]).buffer;
  }
  throw new Error(`Unsupported packed geometry shard payload: ${typeof payload}`);
}

/**
 * Decode a packed geometry cache shard from its binary representation into a
 * GeometryBatch.
 *
 * Binary layout (all little-endian uint32 unless noted):
 *   Header (8 words): magic, version, meshCount, positionsLen, normalsLen,
 *                      indicesLen, processed, total
 *   Mesh table (meshCount * 11 words each): expressId, posOff, posLen, nrmOff,
 *                      nrmLen, idxOff, idxLen, color(r,g,b,a as float32)
 *   Data: positions (Float32), normals (Float32), indices (Uint32)
 */
export function decodePackedGeometryCacheShard(
  payload: unknown,
  jsReceivedTimeMs: number,
  batchSequence: number
): GeometryBatch {
  const buffer = toArrayBuffer(payload);
  const headerBytes = 8 * Uint32Array.BYTES_PER_ELEMENT;
  if (buffer.byteLength < headerBytes) {
    throw new Error('Packed geometry cache shard too small for header');
  }
  const header = new Uint32Array(buffer, 0, 8);
  const [magic, version, meshCount, positionsLen, normalsLen, indicesLen, processed, total] = header;
  if (magic !== 0x49464342) {
    throw new Error('Invalid packed geometry cache shard magic');
  }
  if (version !== 1) {
    throw new Error(`Unsupported packed geometry cache shard version: ${version}`);
  }

  const meshRecordWordLength = 11;
  const meshWordOffset = 8;
  const meshTableWords = meshCount * meshRecordWordLength;
  const dataByteOffset = (meshWordOffset + meshTableWords) * Uint32Array.BYTES_PER_ELEMENT;
  const positionsByteLength = positionsLen * Float32Array.BYTES_PER_ELEMENT;
  const normalsByteLength = normalsLen * Float32Array.BYTES_PER_ELEMENT;
  const indicesByteLength = indicesLen * Uint32Array.BYTES_PER_ELEMENT;
  const positionsOffset = dataByteOffset;
  const normalsOffset = positionsOffset + positionsByteLength;
  const indicesOffset = normalsOffset + normalsByteLength;
  const expectedBytes = indicesOffset + indicesByteLength;
  if (buffer.byteLength < expectedBytes) {
    throw new Error(
      `Packed geometry cache shard truncated: have ${buffer.byteLength}, need ${expectedBytes}`
    );
  }

  const positions = new Float32Array(buffer, positionsOffset, positionsLen);
  const normals = new Float32Array(buffer, normalsOffset, normalsLen);
  const indices = new Uint32Array(buffer, indicesOffset, indicesLen);
  const tableByteOffset = meshWordOffset * Uint32Array.BYTES_PER_ELEMENT;
  const meshes = new Array<MeshData>(meshCount);

  if (IS_LITTLE_ENDIAN) {
    const u32 = new Uint32Array(buffer, tableByteOffset, meshTableWords);
    const f32 = new Float32Array(buffer, tableByteOffset, meshTableWords);
    for (let meshIndex = 0; meshIndex < meshCount; meshIndex += 1) {
      const base = meshIndex * meshRecordWordLength;
      const expressId = u32[base];
      const positionsOffsetWords = u32[base + 1];
      const positionsLengthWords = u32[base + 2];
      const normalsOffsetWords = u32[base + 3];
      const normalsLengthWords = u32[base + 4];
      const indicesOffsetWords = u32[base + 5];
      const indicesLengthWords = u32[base + 6];
      if (
        positionsOffsetWords + positionsLengthWords > positionsLen ||
        normalsOffsetWords + normalsLengthWords > normalsLen ||
        indicesOffsetWords + indicesLengthWords > indicesLen
      ) {
        throw new Error(`Packed geometry cache shard mesh ${meshIndex} pool offset out of bounds`);
      }
      meshes[meshIndex] = {
        expressId,
        positions: positions.subarray(positionsOffsetWords, positionsOffsetWords + positionsLengthWords),
        normals: normals.subarray(normalsOffsetWords, normalsOffsetWords + normalsLengthWords),
        indices: indices.subarray(indicesOffsetWords, indicesOffsetWords + indicesLengthWords),
        color: [f32[base + 7], f32[base + 8], f32[base + 9], f32[base + 10]],
      };
    }
  } else {
    const meshView = new DataView(buffer, tableByteOffset, meshTableWords * Uint32Array.BYTES_PER_ELEMENT);
    for (let meshIndex = 0; meshIndex < meshCount; meshIndex += 1) {
      const base = meshIndex * meshRecordWordLength * Uint32Array.BYTES_PER_ELEMENT;
      const expressId = meshView.getUint32(base, true);
      const positionsOffsetWords = meshView.getUint32(base + 4, true);
      const positionsLengthWords = meshView.getUint32(base + 8, true);
      const normalsOffsetWords = meshView.getUint32(base + 12, true);
      const normalsLengthWords = meshView.getUint32(base + 16, true);
      const indicesOffsetWords = meshView.getUint32(base + 20, true);
      const indicesLengthWords = meshView.getUint32(base + 24, true);
      if (
        positionsOffsetWords + positionsLengthWords > positionsLen ||
        normalsOffsetWords + normalsLengthWords > normalsLen ||
        indicesOffsetWords + indicesLengthWords > indicesLen
      ) {
        throw new Error(`Packed geometry cache shard mesh ${meshIndex} pool offset out of bounds`);
      }
      meshes[meshIndex] = {
        expressId,
        positions: positions.subarray(positionsOffsetWords, positionsOffsetWords + positionsLengthWords),
        normals: normals.subarray(normalsOffsetWords, normalsOffsetWords + normalsLengthWords),
        indices: indices.subarray(indicesOffsetWords, indicesOffsetWords + indicesLengthWords),
        color: [
          meshView.getFloat32(base + 28, true),
          meshView.getFloat32(base + 32, true),
          meshView.getFloat32(base + 36, true),
          meshView.getFloat32(base + 40, true),
        ],
      };
    }
  }

  return {
    meshes,
    progress: {
      processed,
      total,
      currentType: 'cached',
    },
    nativeTelemetry: {
      batchSequence,
      payloadKind: 'packed-cache-shard',
      meshCount,
      positionsLen,
      normalsLen,
      indicesLen,
      chunkReadyTimeMs: 0,
      packTimeMs: 0,
      emitTimeMs: 0,
      emittedTimeMs: 0,
      jsReceivedTimeMs,
    },
  };
}
