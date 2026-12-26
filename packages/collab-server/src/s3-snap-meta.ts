/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Snapshot metadata, generation comparison, conditional-error detection, and
 * internal room-release hooks for `S3Persistence`.
 */

import { randomBytes } from 'node:crypto';
import type { Persistence } from './persistence.js';

/**
 * Prefix for drop tombstone `.snap` bodies: 2-byte empty Yjs update `[0, 0]`
 * followed by an ASCII tag (`ifc-lite-drop:`, 14 bytes) and the 16-byte raw
 * `dropGen` (32 bytes total). Older servers decode `[0, 0]` as an empty Yjs
 * update and ignore the trailing bytes, while every drop generation produces
 * a distinct body and MD5 ETag so `IfMatch` distinguishes consecutive drops.
 */
const TOMBSTONE_PREFIX = Uint8Array.from([
  0, 0, 0x69, 0x66, 0x63, 0x2d, 0x6c, 0x69, 0x74, 0x65, 0x2d, 0x64, 0x72, 0x6f, 0x70, 0x3a,
]);
const TOMBSTONE_BYTES = TOMBSTONE_PREFIX.byteLength + 16;

export function makeDropTombstoneBody(dropGen: string): Uint8Array {
  const out = new Uint8Array(TOMBSTONE_BYTES);
  out.set(TOMBSTONE_PREFIX, 0);
  const genBytes = Buffer.from(dropGen, 'hex');
  out.set(genBytes.subarray(0, 16), TOMBSTONE_PREFIX.byteLength);
  return out;
}

/** True when `bytes` is a drop tombstone written by `makeDropTombstoneBody`. */
export function isDropTombstoneBody(bytes: Uint8Array): boolean {
  if (bytes.byteLength !== TOMBSTONE_BYTES) return false;
  for (let i = 0; i < TOMBSTONE_PREFIX.byteLength; i++) {
    if (bytes[i] !== TOMBSTONE_PREFIX[i]) return false;
  }
  return true;
}

/**
 * 16-byte footer appended after a 16-byte raw `snap-gen` token on live `.snap`
 * bodies (`[...payload, ...16B gen, ...16B footer]`). Yjs v13's `applyUpdate`
 * and `mergeUpdates` stop at the end of the update payload and ignore trailing
 * bytes (so older servers read live snapshots unchanged), while every snapshot
 * generation gets a unique body and MD5 ETag even when two rooms share
 * identical Yjs bytes (e.g. empty `[0, 0]`).
 */
const SNAP_GEN_FOOTER = Uint8Array.from([
  0, 0x69, 0x66, 0x63, 0x2d, 0x6c, 0x69, 0x74, 0x65, 0x2d, 0x67, 0x65, 0x6e, 0x3a, 0x76, 0x31,
]);
const SNAP_GEN_TRAILER_BYTES = 16 + SNAP_GEN_FOOTER.byteLength;
const SNAP_GEN_HEX_RE = /^[0-9a-f]{32}$/i;

export function wrapSnapBody(payload: Uint8Array, gen: string): Uint8Array {
  const out = new Uint8Array(payload.byteLength + SNAP_GEN_TRAILER_BYTES);
  out.set(payload, 0);
  const genBytes = Buffer.from(gen, 'hex');
  out.set(genBytes.subarray(0, 16), payload.byteLength);
  out.set(SNAP_GEN_FOOTER, payload.byteLength + 16);
  return out;
}

/**
 * Strip the 32-byte generation trailer ONLY when BOTH the 16-byte `snap-gen`
 * metadata token AND the 16-byte `SNAP_GEN_FOOTER` match the trailing bytes.
 * When `expectedGen` is absent or mismatched (unwrapped legacy snapshot,
 * `stripMetadata: true`, or a truncated trailer), return `bytes` untouched so
 * an unwrapped payload is never sliced; Yjs v13 ignores trailing bytes after
 * its DeleteSet.
 */
export function unwrapSnapBody(bytes: Uint8Array, expectedGen?: string): Uint8Array {
  if (!expectedGen || !SNAP_GEN_HEX_RE.test(expectedGen)) return bytes;
  if (bytes.byteLength < SNAP_GEN_TRAILER_BYTES) return bytes;
  const footerStart = bytes.byteLength - SNAP_GEN_FOOTER.byteLength;
  for (let i = 0; i < SNAP_GEN_FOOTER.byteLength; i++) {
    if (bytes[footerStart + i] !== SNAP_GEN_FOOTER[i]) return bytes;
  }
  const genBytes = Buffer.from(expectedGen, 'hex');
  const genStart = bytes.byteLength - SNAP_GEN_TRAILER_BYTES;
  for (let i = 0; i < 16; i++) {
    if (bytes[genStart + i] !== genBytes[i]) return bytes;
  }
  return bytes.subarray(0, genStart);
}

/** Internal hook so `Room` releases per-room S3 tracking on close without changing `Persistence`. */
export const RELEASE_ROOM = Symbol('collab-server.releaseRoom');

interface ReleasablePersistence {
  [RELEASE_ROOM]?(roomId: string): void;
}

export function releaseRoomPersistence(persistence: Persistence, roomId: string): void {
  (persistence as ReleasablePersistence)[RELEASE_ROOM]?.(roomId);
}

/**
 * Thrown by `S3Persistence.compact()` when the stored snapshot proves the room
 * was dropped (or dropped and recreated with a different, unadopted `snap-life`).
 * `RoomWriter.closeAndCompact()` recognises this error and skips its fallback
 * `append()` so edits from the deleted room are not mixed into the new one.
 */
export class RoomReplacedError extends Error {
  readonly code = 'ROOM_REPLACED';
  constructor(roomId: string) {
    super(`@ifc-lite/collab-server: room "${roomId}" was deleted and recreated elsewhere`);
    this.name = 'RoomReplacedError';
  }
}

export function isRoomReplacedError(err: unknown): err is RoomReplacedError {
  return (
    err instanceof RoomReplacedError ||
    (typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'ROOM_REPLACED')
  );
}

/** Internal sentinel thrown during `fetchAll` when a listed log frame returns 404. */
export class MissingLogFrameError extends Error {
  constructor(key: string) {
    super(`missing log frame: ${key}`);
    this.name = 'MissingLogFrameError';
  }
}

export interface SnapMeta {
  life?: string;
  /** True when `life` was first assigned onto an existing unlabelled snapshot (older server). */
  adopted?: boolean;
  /** Drop generation (`snap-gen` of the tombstone) that this room life was created after. */
  afterDrop?: string;
  /** True when this instance merged a remote snapshot whose edits are not in its local `Y.Doc`. */
  mergedRemote?: boolean;
  gen?: string;
  dropped?: boolean;
  dropManifest?: string;
  etag?: string;
  versionId?: string;
  /** Retained when a client returns neither metadata nor ETag/VersionId. */
  bytes?: Uint8Array;
}

export interface SnapObject extends SnapMeta {
  bytes: Uint8Array;
}

export function randomToken(): string {
  return randomBytes(16).toString('hex');
}

export function parseSnapMeta(res: unknown): SnapMeta {
  if (!res || typeof res !== 'object') return {};
  const r = res as {
    Metadata?: Record<string, string>;
    ETag?: string;
    VersionId?: string;
  };
  const meta: Record<string, string> = {};
  if (r.Metadata && typeof r.Metadata === 'object') {
    for (const [k, v] of Object.entries(r.Metadata)) {
      if (typeof v === 'string') meta[k.toLowerCase()] = v;
    }
  }
  return {
    life: meta['snap-life'],
    adopted: meta['snap-adopted'] === '1' ? true : undefined,
    afterDrop: meta['snap-after-drop'],
    gen: meta['snap-gen'],
    dropped: meta['snap-dropped'] === '1',
    dropManifest: meta['snap-drop-manifest'],
    etag: typeof r.ETag === 'string' ? r.ETag : undefined,
    versionId: typeof r.VersionId === 'string' ? r.VersionId : undefined,
  };
}

export function toTrackedSnap(snap: SnapObject): SnapMeta {
  const hasHeader = snap.gen !== undefined || snap.etag !== undefined || snap.versionId !== undefined;
  return {
    life: snap.life,
    adopted: snap.adopted,
    afterDrop: snap.afterDrop,
    gen: snap.gen,
    dropped: snap.dropped,
    dropManifest: snap.dropManifest,
    etag: snap.etag,
    versionId: snap.versionId,
    bytes: hasHeader ? undefined : snap.bytes,
  };
}

export function hasHeaderIdentity(meta: SnapMeta | null): boolean {
  return meta === null || meta.gen !== undefined || meta.etag !== undefined || meta.versionId !== undefined;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function snapChanged(before: SnapMeta | null, after: SnapMeta | null): boolean {
  if (before === null && after === null) return false;
  if (before === null || after === null) return true;
  if (Boolean(before.dropped) !== Boolean(after.dropped)) return true;
  if (before.gen !== undefined || after.gen !== undefined) {
    return before.gen !== after.gen || before.life !== after.life;
  }
  if (before.versionId !== undefined || after.versionId !== undefined) {
    if (before.versionId !== after.versionId) return true;
  }
  if (before.etag !== undefined || after.etag !== undefined) {
    return before.etag !== after.etag;
  }
  if (before.bytes !== undefined && after.bytes !== undefined) {
    return !bytesEqual(before.bytes, after.bytes);
  }
  return true;
}

/**
 * True when `current` proves the room was dropped and recreated elsewhere:
 *  - `expected` and `current` have different, unadopted `snap-life` values, OR
 *  - `current` carries an unadopted `snap-after-drop` mark and `expected` was
 *    opened before that drop (append-only `null`, unlabelled legacy snapshot,
 *    or an earlier drop tombstone).
 *
 * A life first adopted from an unlabelled snapshot (older server during rolling
 * upgrade) is NOT treated as a replaced room so live edits are merged rather
 * than dropped.
 */
export function isDifferentRoomLife(
  expected: SnapMeta | null,
  current: SnapMeta | null,
  hadLoadedSnap = false,
): boolean {
  if (current === null || current.adopted) return false;
  if (expected !== null && expected.life !== undefined && current.life !== undefined) {
    return current.life !== expected.life;
  }
  if (current.afterDrop !== undefined) {
    if (expected === null) return hadLoadedSnap;
    if (expected.dropped) return expected.gen !== current.afterDrop;
    return expected.afterDrop !== current.afterDrop;
  }
  return false;
}

export function parseDropManifest(bytes: Uint8Array): string[] {
  const parsed = JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')) as {
    keys?: unknown;
  };
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.keys)) {
    throw new Error('@ifc-lite/collab-server: malformed S3 drop manifest');
  }
  const keys: string[] = [];
  for (const k of parsed.keys) {
    if (typeof k !== 'string') {
      throw new Error('@ifc-lite/collab-server: malformed key in S3 drop manifest');
    }
    keys.push(k);
  }
  return keys;
}

export function concat(arr: Uint8Array[]): Uint8Array {
  const total = arr.reduce((n, a) => n + a.byteLength, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const a of arr) {
    out.set(a, o);
    o += a.byteLength;
  }
  return out;
}

export async function readS3Body(res: unknown): Promise<Uint8Array | null> {
  const body = (res as { Body?: { transformToByteArray?: () => Promise<Uint8Array> } }).Body;
  if (body?.transformToByteArray) {
    return await body.transformToByteArray();
  }
  if (body && typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function') {
    const chunks: Uint8Array[] = [];
    for await (const chunk of body as AsyncIterable<Uint8Array>) chunks.push(chunk);
    return concat(chunks);
  }
  return null;
}

export function isNotFound(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  if (e.name === 'NoSuchKey' || e.Code === 'NoSuchKey' || e.name === 'NotFound' || e.Code === 'NotFound') {
    return true;
  }
  if (e.$metadata?.httpStatusCode === 404) return true;
  return false;
}

export function isPreconditionFailed(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  if (
    e.name === 'PreconditionFailed' ||
    e.Code === 'PreconditionFailed' ||
    e.name === 'ConditionalRequestConflict' ||
    e.Code === 'ConditionalRequestConflict'
  ) {
    return true;
  }
  const status = e.$metadata?.httpStatusCode;
  return status === 412 || status === 409;
}

export function swallowNotFound(err: unknown): void {
  if (isNotFound(err)) return;
  throw err;
}
