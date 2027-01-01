/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared binary framing, checksums, and manifest types for the OPFS instant
 * re-open snapshot store.
 *
 * Every binary file (`meta.bin`, `gpu.bin`, `source.bin`) shares one 24-byte
 * little-endian header:
 *   0..3   magic           (u32)
 *   4..7   formatVersion   (u32)
 *   8..11  tableByteLength (u32)
 *   12..15 tableCrc32      (u32)
 *   16..19 payloadChecksum (u32)
 *   20..23 reserved        (u32, 0)
 * Followed by UTF-8 JSON table, zero-padded to 16-byte alignment, then
 * 16-byte-aligned raw binary payloads addressed by `[offset, byteLength]`.
 */

export const OPFS_CACHE_ROOT_DIR = 'ifc-lite-opfs';
export const OPFS_MANIFEST_FILE = 'manifest.json';

/**
 * Bump on any incompatible change to OPFS directory or binary file layout, and
 * when a saved table would keep obsolete values. v8: the spatial tree holds every project of the file (#16085). v7: CPU owner order and chunk checksums for scan alignment.
 * v6: `cpu.bin` persists
 * per-vertex `entityIds` for colour-merged meshes (#14770). v5: a container
 * also lists the elements it aggregates directly (#14614). v4: `elementToStorey`
 * names the storey of a space nested in another space (#14643).
 */
export const OPFS_SNAPSHOT_FORMAT_VERSION = 8;
export const OPFS_GENERATION_LOCK_PREFIX = 'ifc-lite:opfs-generation:';

export const META_MAGIC = 0x4d544649; // "IFTM"
export const GPU_MAGIC = 0x50474649;  // "IFGP"
export const SRC_MAGIC = 0x52534649;  // "IFSR"

export const HEADER_BYTES = 24;
export const PAYLOAD_ALIGN = 16;

export type PayloadRef = [offset: number, byteLength: number];

/** Metadata for one cached model in OPFS. */
export interface OpfsManifestEntry {
  /** Canonical geometry cache key (embeds size, sampled fingerprint, flags, tier, compact). */
  key: string;
  /** Key suffix encoding load options (mergeLayers, skipSmallCuts, tier, compact) — everything except size+fingerprint. */
  optionsKey: string;
  /** Filesystem-safe OPFS subdirectory name holding `meta.bin`, `gpu.bin`, `source.bin`, and `cpu.bin`. */
  dirName: string;
  fileName: string;
  fileSize: number;
  lastModified: number;
  /** Fast 64-bit hex hash of the first min(4096, fileSize) bytes (matches preflight `headBuf`). */
  headHash: string;
  /** Spread-sampled content fingerprint hex (`@ifc-lite/cache`). */
  sampledFingerprint: string;
  /** Placement identity (`v1:<sha256>`) verified lazily in background on hit. */
  fullSourceHash?: string;
  /** `IfcSourceBytes.contentKey` persisted so hit never hashes the full source on main thread. */
  sourceContentKey?: string;
  /** Renderer policy key (`sceneSnapshotKey`) the stored `gpu.bin` was captured under. */
  sceneSnapshotKey: string;
  /**
   * `false`: the writer checked that this model offers no World View, so its scene can draw before the
   * metadata decodes. Absent on entries written before the check was recorded: every section is validated first.
   */
  worldView?: false;
  /** Total OPFS disk footprint of this entry in bytes (metadata, GPU, source, and CPU geometry). */
  totalBytes: number;
  createdAt: number;
  lastAccessedAt: number;
}

export interface OpfsManifest {
  version: number;
  entries: Record<string, OpfsManifestEntry>;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

let crcTable: Uint32Array | undefined;

/** Standard IEEE 802.3 CRC-32 for header tables and small buffers. */
export function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Fast 32-bit word-wise full-payload checksum covering every byte in
 * `[startOffset, startOffset + byteLength)` (runs at > 6 GB/s in V8).
 * Detects bit flips, truncation, and partial writes in ~2 ms on 16 MB.
 */
export function checksumPayload(buffer: ArrayBuffer, startOffset: number, byteLength: number): number {
  const words = byteLength >>> 2;
  let h = (0x811c9dc5 ^ byteLength) >>> 0;
  if ((startOffset & 3) === 0) {
    const u32 = new Uint32Array(buffer, startOffset, words);
    for (let i = 0; i < words; i++) {
      h = Math.imul(h ^ u32[i], 0x01000193) >>> 0;
    }
  } else {
    const view = new DataView(buffer, startOffset, byteLength);
    for (let i = 0; i < words; i++) {
      h = Math.imul(h ^ view.getUint32(i << 2, true), 0x01000193) >>> 0;
    }
  }
  const tail = new Uint8Array(buffer, startOffset + (words << 2), byteLength & 3);
  for (let i = 0; i < tail.length; i++) {
    h = Math.imul(h ^ tail[i], 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Fast dual-32-bit (64-bit hex) hash over the first `min(4096, byteLength)`
 * bytes of a file header (`headBuf`). Zero extra I/O beyond preflight.
 */
export function computeHeadHash(headBuf: ArrayBuffer): string {
  const len = Math.min(headBuf.byteLength, 4096);
  const bytes = new Uint8Array(headBuf, 0, len);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < len; i++) {
    const b = bytes[i];
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (b + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/** Helper to place 16-byte-aligned binary payloads and record `[offset, byteLength]` refs. */
export class PayloadPacker {
  readonly chunks: Uint8Array[] = [];
  totalBytes = 0;

  place(view: ArrayBufferView): PayloadRef {
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    const offset = this.totalBytes;
    if (bytes.byteLength > 0) {
      this.chunks.push(bytes);
      this.totalBytes += bytes.byteLength;
      const pad = -this.totalBytes & (PAYLOAD_ALIGN - 1);
      if (pad > 0) {
        this.chunks.push(new Uint8Array(pad));
        this.totalBytes += pad;
      }
    }
    return [offset, bytes.byteLength];
  }
}

/** Assemble a framed 16-byte-aligned binary section into one contiguous ArrayBuffer. */
export function packFramedSection(
  magic: number,
  version: number,
  tableObj: Record<string, unknown>,
  packer: PayloadPacker,
): ArrayBuffer {
  const tableBytes = utf8Encoder.encode(JSON.stringify({ ...tableObj, payloadBytes: packer.totalBytes }));
  const tablePad = -(HEADER_BYTES + tableBytes.byteLength) & (PAYLOAD_ALIGN - 1);
  const payloadStart = HEADER_BYTES + tableBytes.byteLength + tablePad;
  const totalSize = payloadStart + packer.totalBytes;
  const out = new ArrayBuffer(totalSize);
  const dst = new Uint8Array(out);
  dst.set(tableBytes, HEADER_BYTES);
  let cursor = payloadStart;
  for (const chunk of packer.chunks) {
    dst.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  const header = new DataView(out, 0, HEADER_BYTES);
  header.setUint32(0, magic, true);
  header.setUint32(4, version, true);
  header.setUint32(8, tableBytes.byteLength, true);
  header.setUint32(12, crc32(tableBytes), true);
  header.setUint32(16, checksumPayload(out, payloadStart, packer.totalBytes), true);
  header.setUint32(20, 0, true);
  return out;
}

export interface UnpackedSection<T extends { payloadBytes: number }> {
  table: T;
  buffer: ArrayBuffer;
  payloadStart: number;
  payloadBytes: number;
}

/** Validate magic, version, header CRC-32, bounds, and full payload checksum. Returns null on any corruption. */
export function unpackFramedSection<T extends { payloadBytes: number }>(
  buffer: ArrayBuffer,
  expectedMagic: number,
  expectedVersion: number,
  verifyPayload = true,
): UnpackedSection<T> | null {
  const frame = unpackFrameTable<T>(buffer, buffer.byteLength, expectedMagic, expectedVersion);
  if (!frame) return null;
  const { payloadStart, table } = frame;
  if (verifyPayload && checksumPayload(buffer, payloadStart, table.payloadBytes) !== new DataView(buffer).getUint32(16, true)) return null;
  return { ...frame, buffer, payloadBytes: table.payloadBytes };
}

/** Range readers verify the table here and each referenced range separately. */
export function unpackFrameTable<T extends { payloadBytes: number }>(
  buffer: ArrayBuffer, fileSize: number, expectedMagic: number, expectedVersion: number,
): { table: T; payloadStart: number } | null {
  if (buffer.byteLength < HEADER_BYTES) return null;
  const header = new DataView(buffer, 0, HEADER_BYTES);
  if (header.getUint32(0, true) !== expectedMagic) return null;
  if (header.getUint32(4, true) !== expectedVersion) return null;
  const tableLen = header.getUint32(8, true);
  if (HEADER_BYTES + tableLen > buffer.byteLength) return null;
  const tableView = new Uint8Array(buffer, HEADER_BYTES, tableLen);
  if (crc32(tableView) !== header.getUint32(12, true)) return null;
  let table: T;
  try {
    table = JSON.parse(utf8Decoder.decode(tableView)) as T;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // swallow-ok: corrupt header JSON falls back to cache miss / fresh parse
    return null;
  }
  if (!table || typeof table.payloadBytes !== 'number' || !Number.isInteger(table.payloadBytes) || table.payloadBytes < 0) {
    return null;
  }
  const payloadStart = (HEADER_BYTES + tableLen + PAYLOAD_ALIGN - 1) & -PAYLOAD_ALIGN;
  if (payloadStart + table.payloadBytes !== fileSize) return null;
  return { table, payloadStart };
}

/** Validate header CRC-32, version, bounds, and payload checksum off the main thread (inside OPFS worker). */
export function verifyFramedBuffer(buffer: ArrayBuffer, expectedVersion = OPFS_SNAPSHOT_FORMAT_VERSION): boolean {
  if (buffer.byteLength < HEADER_BYTES) return false;
  const header = new DataView(buffer, 0, HEADER_BYTES);
  if (header.getUint32(4, true) !== expectedVersion) return false;
  const tableLen = header.getUint32(8, true);
  if (HEADER_BYTES + tableLen > buffer.byteLength) return false;
  const tableView = new Uint8Array(buffer, HEADER_BYTES, tableLen);
  if (crc32(tableView) !== header.getUint32(12, true)) return false;
  const payloadStart = (HEADER_BYTES + tableLen + PAYLOAD_ALIGN - 1) & -PAYLOAD_ALIGN;
  if (payloadStart > buffer.byteLength) return false;
  const payloadBytes = buffer.byteLength - payloadStart;
  return checksumPayload(buffer, payloadStart, payloadBytes) === header.getUint32(16, true);
}

/** Validate an aligned `[offset, byteLength]` ref inside a section payload. */
export function validPayloadRef(ref: unknown, payloadBytes: number, elementBytes: number): ref is PayloadRef {
  if (!Array.isArray(ref) || ref.length !== 2) return false;
  const [offset, len] = ref;
  return Number.isInteger(offset) && Number.isInteger(len)
    && offset >= 0 && len >= 0
    && (offset & (PAYLOAD_ALIGN - 1)) === 0
    && (len % elementBytes) === 0
    && offset + len <= payloadBytes;
}

/** Deterministic filesystem-safe directory name for a cache key. */
export function entryDirName(key: string): string {
  const bytes = utf8Encoder.encode(key);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (bytes[i] + i), 0x85ebca6b) >>> 0;
  }
  const safePrefix = key.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48);
  return `e_${safePrefix}_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Select the oldest LRU entries (excluding `keepKey`) needed to free at least
 * `needBytes`. Returns `null` if evicting every candidate is still insufficient
 * so callers never delete existing entries when the incoming write cannot fit.
 */
export function selectOpfsEvictionVictims(
  entries: Iterable<OpfsManifestEntry>,
  needBytes: number,
  keepKey: string,
): OpfsManifestEntry[] | null {
  if (needBytes <= 0) return [];
  const candidates = [...entries]
    .filter((e) => e.key !== keepKey)
    .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
  const victims: OpfsManifestEntry[] = [];
  let freed = 0;
  for (const cand of candidates) {
    if (freed >= needBytes) break;
    victims.push(cand);
    freed += cand.totalBytes;
  }
  return freed >= needBytes ? victims : null;
}

/** Whether a file is there. One that the browser refuses to open is. */
export const isThere = (dir: FileSystemDirectoryHandle, name: string): Promise<boolean> =>
  dir.getFileHandle(name).then(() => true, (error: unknown) => (error as { name?: string } | null)?.name !== 'NotFoundError');
