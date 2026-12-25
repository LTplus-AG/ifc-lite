/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Snapshot metadata, generation comparison, conditional-error detection, and
 * internal room-release hooks for `S3Persistence`.
 */

import { randomBytes } from 'node:crypto';
import type { Persistence } from './persistence.js';
import { mergeUpdateFrames } from './persistence.js';

/** Valid empty Yjs state update (2 bytes). Safe for older servers to apply. */
export const EMPTY_YJS_UPDATE: Uint8Array = mergeUpdateFrames([]);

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

/** True when a store stripped metadata and only the 2-byte empty tombstone body remains. */
export function isUnlabelledEmptyTombstone(snap: SnapObject): boolean {
  return (
    !snap.dropped &&
    snap.life === undefined &&
    snap.gen === undefined &&
    bytesEqual(snap.bytes, EMPTY_YJS_UPDATE)
  );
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
 * True only when `current` carries a different, freshly-created (non-adopted)
 * `snap-life` than `expected`. A life first adopted from an unlabelled snapshot
 * (written by an older server during rolling upgrade) is NOT treated as a
 * replaced room so a live server's edits are merged rather than dropped.
 */
export function isDifferentRoomLife(expected: SnapMeta | null, current: SnapMeta | null): boolean {
  return (
    expected !== null &&
    expected.life !== undefined &&
    current !== null &&
    current.life !== undefined &&
    current.life !== expected.life &&
    !current.adopted
  );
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
