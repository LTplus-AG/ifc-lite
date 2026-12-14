/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * E57 binary-section decoder for a single Data3D scan.
 *
 * Walks DataPackets at `entry.binaryFileOffset` (in the LOGICAL post-CRC
 * view) and decodes per-record bytestreams as Float32 / Float64 / Integer /
 * ScaledInteger columns. ScaledInteger is a bit-packed integer with a
 * per-field scale + offset (E57 spec §6.3.4) — common in Faro / Trimble / Leica exports.
 */

import type { DecodedPointChunk, PointCloudBBox } from '../types.js';
import type { Data3DEntry, PrototypeField } from './e57-xml.js';
import {
  floatOrSiPointCapacity,
  readCartesianStream,
  readClassificationStream,
  readIntensityStream,
  resolveScanFields,
  writeColorChannel,
  type ScanFieldSet,
} from './e57-channels.js';

export { resolveScanFields, type ScanFieldSet } from './e57-channels.js';

/** Lightweight 4-byte DataPacket header peek (type + total logical length). */
export interface PacketHeaderPeek {
  /** packetType: 1=data, 2=index, 3=empty. */
  packetType: number;
  /** Total packet length in logical bytes (header field + 1). */
  packetLength: number;
}

/**
 * Read a DataPacket's 4-byte header without decoding its payload. The
 * streaming reader uses this to learn a packet's length up front so it
 * can decide whether the packet fits in the current window before
 * committing to decode it.
 *
 * Packet header (4 bytes):
 *   byte 0:    packetType (1=data, 2=index, 3=empty)
 *   byte 1:    packetFlags (bit 0 = compressorRestart)
 *   bytes 2-3: packetLogicalLength - 1 (LE u16; total packet bytes minus 1)
 */
export function peekPacketHeader(view: DataView, offset: number): PacketHeaderPeek {
  return {
    packetType: view.getUint8(offset),
    packetLength: view.getUint16(offset + 2, true) + 1,
  };
}

/** Result of decoding a single DataPacket. */
export interface DecodedPacket {
  /** packetType: 1=data (positions populated), 2/3=skip (take=0). */
  packetType: number;
  /** Total packet length in logical bytes — advance the cursor by this. */
  packetLength: number;
  /** Records decoded into the channel buffers (0 for non-data packets). */
  take: number;
  /** take*3 cartesian floats (data packets only). */
  positions?: Float32Array;
  /** take*3 colour floats when the scan carries RGB. */
  colors?: Float32Array;
  /** take intensities when the scan carries intensity. */
  intensities?: Uint16Array;
  /** take classifications when the scan carries them. */
  classifications?: Uint8Array;
}

/**
 * Decode ONE DataPacket at `offset` in the logical-byte view `logical`.
 *
 * Non-data packets (index/empty) return `{ packetType, packetLength,
 * take: 0 }` so the caller can skip them by `packetLength`. Data packets
 * decode up to `maxRecords` consecutive records into freshly-allocated,
 * tightly-sized channel buffers — the caller owns striding, pose, and
 * concatenation.
 *
 * Callers must ensure `offset + 4 <= logical.length` (header readable)
 * before calling; this function then bounds-checks the full packet
 * against `logical.length` for data packets.
 */
export function decodeE57Packet(
  logical: Uint8Array,
  view: DataView,
  offset: number,
  fields: ScanFieldSet,
  prototype: PrototypeField[],
  maxRecords: number,
  /**
   * Native (X, Y, Z)-axis offset subtracted from each decoded cartesian
   * coordinate in f64, BEFORE narrowing to the `Float32Array` (extends
   * #1804's LAS/LAZ pattern — see `decodeLasPoints`'s `originOffset` doc).
   *
   * ONLY pass this for a scan with no pose. E57 cartesianX/Y/Z live in the
   * scan's own (typically small, scanner-centred) local frame; a scan
   * `<pose>` rotates+translates that local frame into the file's global
   * frame afterward (`applyPoseInPlace`). Subtracting a global-frame offset
   * from the LOCAL cartesian before that rotation would (a) get the offset
   * rotated along with the points — wrong, since an origin shift must never
   * rotate — and (b) push already-small local values further from zero,
   * making precision worse, not better. For posed scans the offset belongs
   * on the pose's translation instead (applied post-rotation, still in f64,
   * still before the final narrowing) — see `applyPoseInPlace`'s
   * `originOffset` param. Callers (`decodeE57Scan`, `E57StreamingSource`)
   * make this choice based on whether the scan has a pose.
   */
  originOffset?: readonly [number, number, number],
): DecodedPacket {
  const packetType = view.getUint8(offset);
  const packetLength = view.getUint16(offset + 2, true) + 1;
  if (packetType !== 1) {
    // Skip non-data packets (index/empty); they may appear interleaved.
    return { packetType, packetLength, take: 0 };
  }
  const packetEnd = offset + packetLength;
  if (packetEnd > logical.length) {
    throw new Error('E57: DataPacket runs past end of logical bytes');
  }
  // Data packet header beyond the common 4 bytes:
  //   byte 4..5: bytestreamCount (u16 LE)
  //   then `bytestreamCount` × u16 LE = bytestreamByteCount[]
  //   then payload (concatenated bytestreams, in prototype order)
  //
  // CRCs in E57 live at the PAGE level (4 bytes per 1024-byte
  // physical page, stripped by `stripPageCrc` before we get here).
  // There is no per-packet trailing CRC — the bytestreams fill the
  // packet exactly up to `packetEnd`. An earlier version of this
  // code subtracted 4 bytes assuming a packet-level CRC, which
  // false-positived the bounds checks below on real-world Faro /
  // Trimble exports whose last bytestream ends within the final
  // 4 bytes of the packet.
  const payloadEnd = packetEnd;
  if (offset + 6 > payloadEnd) {
    throw new Error('E57: truncated DataPacket header');
  }
  const bytestreamCount = view.getUint16(offset + 4, true);
  if (bytestreamCount !== prototype.length) {
    throw new Error(
      `E57: packet bytestreamCount (${bytestreamCount}) ≠ prototype length (${prototype.length})`,
    );
  }
  const bytestreamLengths: number[] = [];
  let cursor = offset + 6;
  for (let i = 0; i < bytestreamCount; i++) {
    if (cursor + 2 > payloadEnd) {
      throw new Error('E57: truncated bytestream length table');
    }
    bytestreamLengths.push(view.getUint16(cursor, true));
    cursor += 2;
  }
  const fieldOffsets = new Map<string, { start: number; length: number }>();
  let streamCursor = cursor;
  for (let i = 0; i < bytestreamCount; i++) {
    // Each bytestream must fit inside the packet payload — a corrupt
    // file could otherwise have us read into the next packet or
    // even past `logical`.
    if (streamCursor + bytestreamLengths[i] > payloadEnd) {
      throw new Error(
        `E57: bytestream ${prototype[i].name} (${bytestreamLengths[i]} bytes) `
        + `runs past packet payload at offset ${streamCursor}`,
      );
    }
    fieldOffsets.set(prototype[i].name, { start: streamCursor, length: bytestreamLengths[i] });
    streamCursor += bytestreamLengths[i];
  }

  // Per-axis packet capacity varies by field kind: Float uses
  // floor(length / byteSize), ScaledInteger uses floor(length * 8 /
  // bitsPerRecord). Take the min so a mixed-encoding packet picks
  // the shortest stream.
  const { xField, yField, zField } = fields;
  const xPos = fieldOffsets.get('cartesianX')!;
  const yPos = fieldOffsets.get('cartesianY')!;
  const zPos = fieldOffsets.get('cartesianZ')!;
  const xCapacity = floatOrSiPointCapacity(xField, xPos.length);
  const yCapacity = floatOrSiPointCapacity(yField, yPos.length);
  const zCapacity = floatOrSiPointCapacity(zField, zPos.length);
  const pointsInPacket = Math.min(xCapacity, yCapacity, zCapacity);
  const take = Math.min(pointsInPacket, Math.max(0, maxRecords));

  const positions = new Float32Array(take * 3);
  const colors = fields.hasRgb ? new Float32Array(take * 3) : undefined;
  const intensities = fields.hasIntensity ? new Uint16Array(take) : undefined;
  const classifications = fields.hasClassification ? new Uint8Array(take) : undefined;

  const offX = originOffset?.[0] ?? 0;
  const offY = originOffset?.[1] ?? 0;
  const offZ = originOffset?.[2] ?? 0;
  readCartesianStream(logical, view, xField, xPos.start, positions, 0, take, 0, offX);
  readCartesianStream(logical, view, yField, yPos.start, positions, 0, take, 1, offY);
  readCartesianStream(logical, view, zField, zPos.start, positions, 0, take, 2, offZ);

  if (colors && fields.rField && fields.gField && fields.bField) {
    writeColorChannel(view, fieldOffsets.get('colorRed')!.start, fields.rField, colors, 0, take, 0, logical);
    writeColorChannel(view, fieldOffsets.get('colorGreen')!.start, fields.gField, colors, 0, take, 1, logical);
    writeColorChannel(view, fieldOffsets.get('colorBlue')!.start, fields.bField, colors, 0, take, 2, logical);
  }
  if (intensities && fields.iField) {
    readIntensityStream(logical, view, fields.iField, fieldOffsets.get('intensity')!.start, intensities, 0, take);
  }
  if (classifications && fields.cField) {
    readClassificationStream(
      logical, view, fields.cField,
      fieldOffsets.get('classification')!.start,
      classifications, 0, take,
    );
  }

  return { packetType, packetLength, take, positions, colors, intensities, classifications };
}

/**
 * Decode the binary section starting at `entry.binaryFileOffset` in the
 * logical-bytes view. NOTE: `binaryFileOffset` here must already point
 * at the first DataPacket (i.e. AFTER the 32-byte CompressedVector
 * section header) — `decodeE57` does this conversion via
 * `resolveCompressedVectorDataOffset`. Callers passing the raw XML
 * offset directly will see a "bytestreamCount ≠ prototype length"
 * mismatch.
 *
 * Supports Float (single/double), ScaledInteger (bit-packed integer
 * with scale/offset), and Integer for cartesianX/Y/Z + colorRed/
 * Green/Blue + intensity. Other prototype fields are honoured for
 * stride math but discarded.
 *
 * Whole-file path: holds the entire scan in memory. The streaming
 * `E57StreamingSource` shares the per-packet primitives above but reads
 * the binary section incrementally so multi-GB files don't allocate the
 * whole file at once.
 */
export function decodeE57Scan(
  logical: Uint8Array,
  entry: Data3DEntry,
  /**
   * See `decodeE57Packet`'s `originOffset` param. Applied to the decoded
   * cartesian ONLY when `entry.pose` is absent — a posed scan gets the
   * offset applied to the pose translation instead (by the caller, via
   * `applyPoseInPlace`'s `originOffset`), so the un-rotated local cartesian
   * here is intentionally left unshifted when a pose is present.
   */
  originOffset?: readonly [number, number, number],
): DecodedPointChunk {
  const fields = resolveScanFields(entry.prototype);
  const cartesianOffset = entry.pose ? undefined : originOffset;

  // Guard against a header (XML `recordCount`) that declares far more records
  // than the binary section can hold. The XML parser only rejects NaN/negative
  // counts (e57-xml.ts) — it has no access to the file length — so the
  // upper-bound-vs-body check lives here, where `logical` is in hand. Every
  // record occupies at least one bit in the packed bytestream, so recordCount
  // can never exceed `availableBytes * 8`. Without this, a small hostile file
  // could declare a huge count and force a multi-GB `Float32Array` allocation
  // (OOM) before the packet walk ever notices the body is short.
  const availableBytes = logical.length - entry.binaryFileOffset;
  if (!Number.isFinite(entry.recordCount) || entry.recordCount < 0) {
    throw new Error(`E57: invalid recordCount ${entry.recordCount}`);
  }
  if (availableBytes <= 0 || entry.recordCount > availableBytes * 8) {
    throw new Error(
      `E57: declared recordCount ${entry.recordCount} exceeds what the ` +
        `${Math.max(0, availableBytes)}-byte binary section can hold`,
    );
  }

  const positions = new Float32Array(entry.recordCount * 3);
  const colors = fields.hasRgb ? new Float32Array(entry.recordCount * 3) : undefined;
  const intensities = fields.hasIntensity ? new Uint16Array(entry.recordCount) : undefined;
  const classifications = fields.hasClassification ? new Uint8Array(entry.recordCount) : undefined;

  let offset = entry.binaryFileOffset;
  const view = new DataView(logical.buffer, logical.byteOffset, logical.byteLength);
  let written = 0;

  while (written < entry.recordCount && offset < logical.length) {
    if (offset + 4 > logical.length) {
      throw new Error('E57: truncated DataPacket header');
    }
    const packet = decodeE57Packet(
      logical, view, offset, fields, entry.prototype, entry.recordCount - written, cartesianOffset,
    );
    if (packet.packetType !== 1) {
      offset += packet.packetLength;
      continue;
    }
    if (packet.take > 0 && packet.positions) {
      positions.set(packet.positions, written * 3);
      if (colors && packet.colors) colors.set(packet.colors, written * 3);
      if (intensities && packet.intensities) intensities.set(packet.intensities, written);
      if (classifications && packet.classifications) classifications.set(packet.classifications, written);
      written += packet.take;
    }
    offset += packet.packetLength;
  }

  if (written < entry.recordCount) {
    // Real-world files sometimes report counts a few records higher
    // than what's actually stored; trim positions to the actual count
    // so downstream code doesn't see uninitialised tail values.
    return finalize(
      positions.subarray(0, written * 3),
      colors?.subarray(0, written * 3),
      intensities?.subarray(0, written),
      classifications?.subarray(0, written),
      written,
    );
  }
  return finalize(positions, colors, intensities, classifications, entry.recordCount);
}

function finalize(
  positions: Float32Array,
  colors: Float32Array | undefined,
  intensities: Uint16Array | undefined,
  classifications: Uint8Array | undefined,
  pointCount: number,
): DecodedPointChunk {
  return {
    positions: new Float32Array(positions), normalState: 'absent',
    colors: colors ? new Float32Array(colors) : undefined,
    intensities: intensities ? new Uint16Array(intensities) : undefined,
    classifications: classifications ? new Uint8Array(classifications) : undefined,
    pointCount,
    bbox: computeBBox(positions),
  };
}

export function computeBBox(positions: Float32Array): PointCloudBBox {
  // Empty / non-aligned input yields ±Infinity bounds, which poisons
  // camera fit-to-view and section-plane math downstream. Return a
  // finite zero-bbox instead.
  if (positions.length < 3) {
    return { min: [0, 0, 0], max: [0, 0, 0] };
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let any = false;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    // Skip non-finite coords rather than letting them poison the bbox.
    // A single NaN/Infinity from a corrupt scan would otherwise propagate.
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    any = true;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!any) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}
