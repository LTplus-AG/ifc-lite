/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * E57 (ASTM E2807-11) streaming source.
 *
 * Unlike a naive "read the whole file, then decode" approach — which
 * allocates the entire file (plus a CRC-stripped copy of it) in one
 * `ArrayBuffer` and dies with "Array buffer allocation failed" on
 * multi-GB scans — this source reads the binary CompressedVector
 * section incrementally:
 *
 *   open():  read the 48-byte FileHeader + the (small) XML section, then
 *            resolve every Data3D scan's binary data offset by reading
 *            just its 32-byte CompressedVector section header.
 *   next():  read a bounded LOGICAL window from the blob (page-CRC
 *            stripped on the fly), walk the DataPackets inside it,
 *            apply stride + per-scan pose, and emit a decoded chunk.
 *
 * Peak memory is therefore ~one window (≤ 16 MiB) plus one output chunk,
 * not the whole file. The per-packet decode primitives are shared with
 * the whole-file `decodeE57Scan` so both paths agree byte-for-byte.
 */

import type { DecodedPointChunk } from '../types.js';
import {
  decodeE57Packet,
  peekPacketHeader,
  resolveScanFields,
  type ScanFieldSet,
} from '../formats/e57-decode.js';
import {
  parseE57FileHeader,
  physicalToLogical,
} from '../formats/e57-page.js';
import {
  parseE57Xml,
  type E57Pose,
  type PrototypeField,
} from '../formats/e57-xml.js';
import { BlobByteSource } from './blob-source.js';
import {
  assertE57XmlMetadataBounds,
  resolveE57ScanDataOffset,
  spatialMetadataFromE57Xml,
} from './e57-metadata.js';
import { readE57LogicalRange, throwIfAborted } from './e57-logical-range.js';
import {
  concatParts,
  estimateBytesPerRecord,
  selectStride,
  type SelectedPart,
} from './e57-chunk-assembly.js';
import type {
  DownsampleHint,
  PointSourceInfo,
  PointSourceSpatialMetadata,
  StreamingPointSource,
} from './types.js';

export { inspectE57SpatialMetadata } from './e57-metadata.js';

/** 1 MiB — always ≥ any single packet (E57 packets are ≤ 64 KiB). */
const MIN_WINDOW_BYTES = 1 << 20;
/** 16 MiB — caps peak window memory per `next()`. */
const MAX_WINDOW_BYTES = 16 << 20;
/** XML is control-plane metadata; a larger section is rejected before allocation. */

/** Pre-resolved plan for one Data3D scan, built once in `open()`. */
interface ScanPlan {
  recordCount: number;
  /** Logical offset of the first DataPacket (post CompressedVector header). */
  dataLogicalOffset: number;
  fields: ScanFieldSet;
  prototype: PrototypeField[];
  pose?: E57Pose;
  /** Estimated logical bytes per record — used only for window sizing. */
  bytesPerRecord: number;
}

export class E57StreamingSource implements StreamingPointSource {
  private bytes: BlobByteSource;
  private downsample: DownsampleHint;
  private label?: string;
  /** Test hook: force a fixed window size to exercise straddle/re-read. */
  private windowBytesOverride?: number;
  /** See `decodeE57Packet`'s `originOffset` param (extends #1804's
   *  LAS/LAZ pattern). Applied per-scan to cartesian (no pose) or pose
   *  translation (posed scan) — see `selectStride`. */
  private originOffset?: readonly [number, number, number];

  private opened = false;
  private pageSize = 1024;
  private fileLogicalSize = 0;
  private scans: ScanPlan[] = [];
  private totalPointCount = 0;
  private hasColor = false;
  private hasIntensity = false;
  private hasClassification = false;
  private spatialMetadata?: PointSourceSpatialMetadata;

  // Streaming cursor.
  private scanIdx = 0;
  private logCursor = 0;
  /** Records consumed of the CURRENT scan (resets at each scan boundary). */
  private recordsWritten = 0;
  /**
   * Cumulative declared `recordCount` of every scan BEFORE the current one.
   * `scanRecordBase + recordsWritten` is the record's index in the merged
   * multi-scan cloud — the phase the stride must align to so downsampling
   * matches the whole-file decoder (which strides the merged cloud globally)
   * rather than restarting the stride phase inside each scan.
   */
  private scanRecordBase = 0;

  constructor(
    blob: Blob,
    options: {
      label?: string;
      downsample?: DownsampleHint;
      windowBytes?: number;
      originOffset?: readonly [number, number, number];
    } = {},
  ) {
    this.bytes = new BlobByteSource(blob);
    this.downsample = options.downsample ?? { stride: 1 };
    this.label = options.label;
    this.windowBytesOverride = options.windowBytes;
    this.originOffset = options.originOffset;
  }

  async open(signal?: AbortSignal): Promise<PointSourceInfo> {
    if (this.opened) return this.toInfo();
    throwIfAborted(signal);

    const headerBytes = await this.bytes.read(0, 64);
    throwIfAborted(signal);
    const header = parseE57FileHeader(headerBytes);
    if (header.pageSize <= 4) {
      throw new Error(`E57: invalid pageSize ${header.pageSize}`);
    }
    this.pageSize = header.pageSize;
    // Prefer the header's logical size; fall back to the blob size mapped
    // through the page math when a producer leaves fileLogicalSize at 0.
    this.fileLogicalSize = header.fileLogicalSize > 0
      ? header.fileLogicalSize
      : physicalToLogical(this.bytes.size, header.pageSize);

    assertE57XmlMetadataBounds(header.xmlLogicalLength, this.fileLogicalSize);
    // `strict: true` — same hazard, same fix, as `inspectE57SpatialMetadata`:
    // a truncated blob must not present as "no CRS". See the cross-caller
    // doc on `readE57LogicalRange`. The point-data reads in `next()` below
    // stay non-strict — they tolerate a short/empty window deliberately,
    // the same documented policy as an over-reported `recordCount`.
    const xmlLogical = await readE57LogicalRange(
      this.bytes, header.xmlLogicalOffset, header.xmlLogicalLength, header.pageSize,
      signal, { strict: true },
    );
    throwIfAborted(signal);
    const xmlText = new TextDecoder().decode(xmlLogical);
    this.spatialMetadata = spatialMetadataFromE57Xml(xmlText);
    const entries = parseE57Xml(xmlText);
    if (entries.length === 0) {
      throw new Error('E57: file contains no Data3D scans');
    }

    const scans: ScanPlan[] = [];
    let total = 0;
    for (const entry of entries) {
      const dataLogicalOffset = await resolveE57ScanDataOffset(this.bytes, entry, header.pageSize, signal);
      const fields = resolveScanFields(entry.prototype);
      scans.push({
        recordCount: entry.recordCount,
        dataLogicalOffset,
        fields,
        prototype: entry.prototype,
        pose: entry.pose,
        bytesPerRecord: estimateBytesPerRecord(entry.prototype),
      });
      total += entry.recordCount;
    }

    this.scans = scans;
    this.totalPointCount = total;
    this.hasColor = scans.some((s) => s.fields.hasRgb);
    this.hasIntensity = scans.some((s) => s.fields.hasIntensity);
    this.hasClassification = scans.some((s) => s.fields.hasClassification);
    this.scanIdx = 0;
    this.logCursor = scans[0].dataLogicalOffset;
    this.recordsWritten = 0;
    this.scanRecordBase = 0;
    this.opened = true;
    return this.toInfo();
  }

  async next(maxPoints: number, signal?: AbortSignal): Promise<DecodedPointChunk | null> {
    throwIfAborted(signal);
    if (!this.opened) {
      throw new Error('E57StreamingSource: open() must be awaited before next()');
    }
    if (!Number.isFinite(maxPoints) || maxPoints <= 0) {
      // 0/negative would emit empty chunks without advancing the cursor,
      // creating a non-terminating loop in the host.
      throw new Error(`E57StreamingSource: maxPoints must be > 0 (got ${maxPoints})`);
    }
    const stride = Math.max(1, this.downsample.stride | 0);

    const parts: SelectedPart[] = [];
    let produced = 0;
    let anyColor = false;
    let anyIntensity = false;
    let anyClassification = false;

    while (produced < maxPoints) {
      throwIfAborted(signal);

      // Skip past any fully-consumed scans, re-seating the cursor on the
      // next scan's data region.
      while (
        this.scanIdx < this.scans.length
        && this.recordsWritten >= this.scans[this.scanIdx].recordCount
      ) {
        // Carry the finished scan's full declared record count into the
        // file-global phase so the next scan keeps striding on the merged
        // cloud's index line (…, k·stride, …) instead of re-aligning to 0.
        this.scanRecordBase += this.scans[this.scanIdx].recordCount;
        this.scanIdx++;
        if (this.scanIdx < this.scans.length) {
          this.logCursor = this.scans[this.scanIdx].dataLogicalOffset;
          this.recordsWritten = 0;
        }
      }
      if (this.scanIdx >= this.scans.length) break; // stream exhausted
      const scan = this.scans[this.scanIdx];

      const windowLen = this.computeWindowLen(scan, maxPoints - produced, stride);
      if (windowLen <= 0) {
        // No file bytes remain for this scan (over-reported recordCount).
        this.recordsWritten = scan.recordCount;
        continue;
      }
      let window = await readE57LogicalRange(this.bytes, this.logCursor, windowLen, this.pageSize);
      throwIfAborted(signal);
      if (window.length === 0) {
        this.recordsWritten = scan.recordCount;
        continue;
      }
      let view = new DataView(window.buffer, window.byteOffset, window.byteLength);

      // Guarantee the first packet fits: if it straddles the window end
      // and we're not at EOF, re-read a window sized to exactly that
      // packet. (With the default ≥1 MiB window this never fires; it
      // matters only for the tiny windows tests use.)
      if (window.length >= 4) {
        const peek0 = peekPacketHeader(view, 0);
        const atEof = this.logCursor + window.length >= this.fileLogicalSize;
        if (peek0.packetLength > window.length && !atEof) {
          window = await readE57LogicalRange(this.bytes, this.logCursor, peek0.packetLength, this.pageSize);
          throwIfAborted(signal);
          view = new DataView(window.buffer, window.byteOffset, window.byteLength);
        }
      }

      let local = 0;
      let progressed = false;
      while (produced < maxPoints && this.recordsWritten < scan.recordCount) {
        if (local + 4 > window.length) break; // header needs more bytes
        const peek = peekPacketHeader(view, local);
        if (local + peek.packetLength > window.length) {
          // Packet straddles the window end. We've already advanced
          // logCursor past every packet consumed so far; break and let
          // the outer loop re-read a fresh window starting at this packet.
          break;
        }
        // Offset goes on the cartesian ONLY when the scan has no pose — a
        // posed scan's cartesian is the local (pre-rotation) frame, so the
        // offset is applied to the pose translation instead, in
        // `selectStride` → `applyPoseInPlace`. See `decodeE57Packet`'s doc.
        const packet = decodeE57Packet(
          window, view, local, scan.fields, scan.prototype, scan.recordCount - this.recordsWritten,
          scan.pose ? undefined : this.originOffset,
        );
        if (packet.packetType !== 1) {
          // Skip non-data packets (index/empty); may appear interleaved.
          local += packet.packetLength;
          this.logCursor += packet.packetLength;
          progressed = true;
          continue;
        }
        if (packet.take > 0 && packet.positions) {
          // Phase the stride on the file-global record index so multi-scan
          // downsampling matches the whole-file decoder, not per-scan.
          const sel = selectStride(
            packet, this.scanRecordBase + this.recordsWritten, stride, scan.pose, this.originOffset,
          );
          if (sel.count > 0) {
            parts.push(sel);
            produced += sel.count;
            if (sel.colors) anyColor = true;
            if (sel.intensities) anyIntensity = true;
            if (sel.classifications) anyClassification = true;
          }
          this.recordsWritten += packet.take;
        }
        local += packet.packetLength;
        this.logCursor += packet.packetLength;
        progressed = true;
      }

      if (!progressed) {
        // Nothing consumable in this window despite bytes remaining —
        // only reachable when the file ends mid-packet (truncated or
        // over-reported recordCount). Drop the scan's phantom tail, like
        // the whole-file decoder trims its under-filled output.
        this.recordsWritten = scan.recordCount;
      }
    }

    if (produced === 0) return null;
    return concatParts(parts, produced, anyColor, anyIntensity, anyClassification);
  }

  close(): void {
    this.opened = false;
    this.scans = [];
    this.scanIdx = 0;
    this.logCursor = 0;
    this.recordsWritten = 0;
    this.scanRecordBase = 0;
  }

  /** Logical bytes to pull on the next read — bounded and EOF-clamped. */
  private computeWindowLen(scan: ScanPlan, remainingPoints: number, stride: number): number {
    const remainingFile = this.fileLogicalSize - this.logCursor;
    if (remainingFile <= 0) return 0;
    if (this.windowBytesOverride && this.windowBytesOverride > 0) {
      return Math.min(this.windowBytesOverride, remainingFile);
    }
    // Aim for ~remainingPoints worth of source records, +15% slack for
    // packet/bytestream-table overhead, clamped to [MIN, MAX].
    const want = remainingPoints * stride * scan.bytesPerRecord * 1.15 + 4096;
    const len = Math.min(MAX_WINDOW_BYTES, Math.max(MIN_WINDOW_BYTES, want));
    return Math.min(len, remainingFile);
  }

  private toInfo(): PointSourceInfo {
    const stride = Math.max(1, this.downsample.stride | 0);
    return {
      totalPointCount: stride === 1
        ? this.totalPointCount
        : Math.ceil(this.totalPointCount / stride),
      // The source-wide bbox is aggregated by the host from each emitted
      // chunk's bbox; we can't know it without decoding, so report a
      // finite zero bbox as the fallback the host only uses if no chunk
      // is ever emitted.
      bbox: { min: [0, 0, 0], max: [0, 0, 0] },
      hasColor: this.hasColor,
      hasClassification: this.hasClassification,
      hasIntensity: this.hasIntensity,
      label: this.label,
      ...(this.spatialMetadata ? { spatialMetadata: this.spatialMetadata } : {}),
    };
  }
}
