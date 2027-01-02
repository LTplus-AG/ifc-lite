/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * InstancedShards section (cache v10). GPU-instanced occurrences are rendered from
 * compact IFNS shards that are NOT part of the flat geometry section, so without
 * persisting them a cache reload would silently drop all opaque repeated geometry.
 *
 * Format: a length-prefixed blob array — uint32 shard count, then per shard a uint32
 * byte length followed by the raw IFNS bytes (already a self-contained wire format,
 * so no re-encode is needed). Restored shards are fed back through the renderer's
 * normal `decodeInstancedShard` → `addInstancedShard` path.
 */
import { BufferWriter, BufferReader } from '../utils/buffer-utils.js';

export function writeInstancedShards(
  writer: BufferWriter,
  shards: ReadonlyArray<ArrayBuffer>,
): void {
  writer.writeUint32(shards.length);
  for (const shard of shards) {
    const bytes = new Uint8Array(shard);
    writer.writeUint32(bytes.length);
    writer.writeBytes(bytes);
  }
}

// BufferReader.readBytes slices into fresh storage. An override can instead
// lend us a view, even one that covers its entire backing buffer.
const ownedRead = BufferReader.prototype.readBytes;

export function readInstancedShards(reader: BufferReader): ArrayBuffer[] {
  const count = reader.readUint32();
  const out: ArrayBuffer[] = [];
  for (let i = 0; i < count; i++) {
    // Keep the shard-specific diagnostics for truncated cache sections (#1238).
    if (reader.remaining < 4) {
      throw new Error(`Truncated InstancedShards: missing length for shard ${i}/${count}`);
    }
    const len = reader.readUint32();
    if (len > reader.remaining) {
      throw new Error(
        `Truncated InstancedShards: shard ${i} declares ${len} bytes but only ${reader.remaining} remain`,
      );
    }
    const readBytes = reader.readBytes;
    const bytes = Reflect.apply(readBytes, reader, [len]);
    if (readBytes === ownedRead && bytes.buffer instanceof ArrayBuffer
      && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
      out.push(bytes.buffer);
    } else {
      // Node Buffer.slice() aliases the source. Copy only the borrowed span.
      out.push(new Uint8Array(bytes).buffer);
    }
  }
  return out;
}
