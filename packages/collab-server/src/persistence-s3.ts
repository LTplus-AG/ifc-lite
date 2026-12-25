/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * S3 persistence backend (spec §12.2).
 *
 * Implements the `Persistence` interface against any S3-compatible
 * object store (AWS S3, R2, MinIO, etc.). To keep `@ifc-lite/collab-server`
 * free of a hard `@aws-sdk/client-s3` dependency, this module accepts
 * a tiny `S3Client`-shaped interface that the deployer fulfils — either
 * by passing the real SDK directly (the AWS SDK satisfies the shape) or
 * by writing a thin shim around their preferred storage client.
 *
 * Layout per room:
 *   - `s3://bucket/<prefix><safeRoomId>.snap`            ← compacted state (raw Yjs bytes) or 32B drop tombstone
 *   - `s3://bucket/<prefix><safeRoomId>.log/<ulid>.bin`  ← rolling log frames
 *   - `s3://bucket/<prefix><safeRoomId>.drop.<gen>`      ← transient manifest during `drop()`
 *
 * Compaction writes `.snap` conditionally (with `snap-life` and `snap-gen`
 * metadata) and deletes only the log keys this server loaded or appended, so
 * concurrent appends from other servers or late saves are never deleted.
 *
 * Room IDs are `encodeURIComponent`-escaped rather than replaced with `_`,
 * so distinct room IDs never collapse to the same storage prefix.
 */

import { randomBytes } from 'node:crypto';

import type { Persistence } from './persistence.js';
import { mergeUpdateFrames } from './persistence.js';
import { compactRoom, type S3CompactHost } from './s3-compact.js';
import { dropRoom, finishDropManifest } from './s3-drop.js';
import { fetchAll, LoadSlots } from './s3-load-slots.js';
import {
  hasHeaderIdentity,
  isDropTombstoneBody,
  isNotFound,
  MissingLogFrameError,
  parseSnapMeta,
  readS3Body,
  RELEASE_ROOM,
  snapChanged,
  toTrackedSnap,
  unwrapSnapBody,
  type SnapMeta,
  type SnapObject,
} from './s3-snap-meta.js';

const MAX_LOAD_ATTEMPTS = 4;

/**
 * Minimum S3 surface we need; AWS SDK satisfies it directly.
 *
 * Multi-server safety for `compact()` and `drop()` relies on conditional
 * `PutObject` headers (`IfMatch` / `IfNoneMatch`) and object `Metadata`
 * (no conditional `DeleteObject` is used). AWS S3, Cloudflare R2, and MinIO
 * enforce conditional `PutObject` atomically.
 *
 * Degraded guarantees when a custom shim lacks features:
 * - Ignores `IfMatch`/`IfNoneMatch` or omits `ETag`: `S3Persistence` still
 *   checks `.snap` before writing and deletes only tracked log keys, but a
 *   narrow TOCTOU window remains between that check and `PutObject`.
 * - Strips/omits `Metadata`: `load()` still checks `.snap` bytes/ETag before
 *   and after listing and retries on 404 log frames, and `compact()` still
 *   merges changed snapshots and deletes only tracked keys; however, `snap-life`
 *   and `snap-dropped` are invisible, so a recreated room cannot be told apart
 *   from a live compaction and a crash mid-drop leaves remaining log frames
 *   readable until `drop()` is retried.
 */
export interface S3LikeClient {
  /** `abortSignal` ends a request whose answer is no longer needed. A client may ignore it. */
  send(command: unknown, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
}

export interface S3Commands {
  PutObjectCommand: new (input: PutObjectInput) => unknown;
  GetObjectCommand: new (input: GetObjectInput) => unknown;
  DeleteObjectCommand: new (input: { Bucket: string; Key: string }) => unknown;
  ListObjectsV2Command: new (input: {
    Bucket: string;
    Prefix?: string;
    ContinuationToken?: string;
  }) => unknown;
  HeadObjectCommand?: new (input: { Bucket: string; Key: string }) => unknown;
}

interface PutObjectInput {
  Bucket: string;
  Key: string;
  Body: Uint8Array | Buffer;
  ContentType?: string;
  Metadata?: Record<string, string>;
  IfMatch?: string;
  IfNoneMatch?: string;
}
interface GetObjectInput {
  Bucket: string;
  Key: string;
}

export interface S3PersistenceOptions {
  client: S3LikeClient;
  commands: S3Commands;
  bucket: string;
  /** Optional key prefix, e.g. `'collab/'`. Default `''`. */
  prefix?: string;
  /** Frame size cap in bytes per log entry. Default 1 MB. */
  frameMaxBytes?: number;
}

export class S3Persistence implements Persistence {
  private readonly client: S3LikeClient;
  private readonly cmds: S3Commands;
  private readonly bucket: string;
  private readonly prefix: string;
  private readonly frameMaxBytes: number;
  private readonly loadSlots = new LoadSlots();
  private readonly knownLogKeys = new Map<string, Set<string>>();
  private readonly knownSnap = new Map<string, SnapMeta | null>();
  private readonly ops: S3CompactHost;
  private appendCounter = 0;

  constructor(opts: S3PersistenceOptions) {
    this.client = opts.client;
    this.cmds = opts.commands;
    this.bucket = opts.bucket;
    this.prefix = opts.prefix ?? '';
    this.frameMaxBytes = opts.frameMaxBytes ?? 1024 * 1024;
    this.ops = {
      snapKey: (id) => this.snapKey(id),
      logPrefix: (id) => this.logPrefix(id),
      dropManifestPrefix: (id) => `${this.prefix}${this.safeRoom(id)}.drop.`,
      dropManifestKey: (id, gen) => `${this.prefix}${this.safeRoom(id)}.drop.${gen}`,
      checkSnap: (id, ref) => this.checkSnap(id, ref),
      getSnapObject: (id) => this.getSnapObject(id),
      getObjectBytes: (key) => this.getObjectBytes(key),
      listAllKeys: (prefix) => this.listAllKeys(prefix),
      putObject: (input) => this.client.send(new this.cmds.PutObjectCommand({ Bucket: this.bucket, ...input })),
      deleteObject: async (key) => {
        await this.client.send(new this.cmds.DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
      },
    };
  }

  /** Clear per-room tracking when `Room` closes so memory stays bounded. */
  [RELEASE_ROOM](roomId: string): void {
    this.knownLogKeys.delete(roomId);
    this.knownSnap.delete(roomId);
  }

  private safeRoom(roomId: string): string {
    return encodeURIComponent(roomId);
  }

  private snapKey(roomId: string): string {
    return `${this.prefix}${this.safeRoom(roomId)}.snap`;
  }

  private logPrefix(roomId: string): string {
    return `${this.prefix}${this.safeRoom(roomId)}.log/`;
  }

  private logKey(roomId: string): string {
    const ts = Date.now().toString().padStart(14, '0');
    this.appendCounter = (this.appendCounter + 1) >>> 0;
    const seq = this.appendCounter.toString(16).padStart(8, '0');
    const rand = randomBytes(8).toString('hex');
    return `${this.logPrefix(roomId)}${ts}-${seq}-${rand}.bin`;
  }

  private trackLogKeys(roomId: string, keys: readonly string[]): void {
    if (keys.length === 0) return;
    let set = this.knownLogKeys.get(roomId);
    if (!set) {
      set = new Set();
      this.knownLogKeys.set(roomId, set);
    }
    for (const k of keys) set.add(k);
  }

  private async getObjectBytes(key: string, abortSignal?: AbortSignal): Promise<Uint8Array | null> {
    try {
      const res = await this.client.send(
        new this.cmds.GetObjectCommand({ Bucket: this.bucket, Key: key }),
        abortSignal && { abortSignal },
      );
      return await readS3Body(res);
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  private async getSnapObject(roomId: string): Promise<SnapObject | null> {
    try {
      const res = await this.client.send(
        new this.cmds.GetObjectCommand({ Bucket: this.bucket, Key: this.snapKey(roomId) }),
      );
      const bytes = await readS3Body(res);
      if (bytes === null) return null;
      const meta = parseSnapMeta(res);
      return { ...meta, bytes: unwrapSnapBody(bytes, meta.gen) };
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  private async checkSnap(roomId: string, reference: SnapMeta | null): Promise<SnapMeta | null> {
    if (this.cmds.HeadObjectCommand && hasHeaderIdentity(reference)) {
      try {
        const res = await this.client.send(
          new this.cmds.HeadObjectCommand({ Bucket: this.bucket, Key: this.snapKey(roomId) }),
        );
        return parseSnapMeta(res);
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    }
    return await this.getSnapObject(roomId);
  }

  private async getLogFrame(key: string, abortSignal?: AbortSignal): Promise<Uint8Array> {
    const bytes = await this.getObjectBytes(key, abortSignal);
    if (bytes === null) throw new MissingLogFrameError(key);
    return bytes;
  }

  private async listAllKeys(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const res = (await this.client.send(
        new this.cmds.ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      )) as {
        Contents?: Array<{ Key?: string }>;
        IsTruncated?: boolean;
        NextContinuationToken?: string;
      };
      for (const c of res.Contents ?? []) {
        if (typeof c.Key === 'string') keys.push(c.Key);
      }
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
    return keys;
  }

  async load(roomId: string): Promise<Uint8Array | null> {
    for (let attempt = 0; attempt < MAX_LOAD_ATTEMPTS; attempt++) {
      const load = {};
      const release = await this.loadSlots.take(load);
      let snap: SnapObject | null = null;
      let keys: string[] = [];
      let after: SnapMeta | null = null;
      let finishManifestOf: SnapMeta | null = null;
      try {
        snap = await this.getSnapObject(roomId);
        if (snap?.dropped && snap.dropManifest) {
          finishManifestOf = snap;
        } else {
          keys = (await this.listAllKeys(this.logPrefix(roomId))).sort();
          after = await this.checkSnap(roomId, snap);
          if (after?.dropped && after.dropManifest && snapChanged(snap, after)) {
            finishManifestOf = after;
          }
        }
      } finally {
        release();
      }
      if (finishManifestOf) {
        if (await finishDropManifest(this.ops, finishManifestOf)) continue;
        if (snap !== finishManifestOf) continue;
        // Manifest is already gone (finished drop tombstone): re-list with
        // load slot held so any new room frames appended after drop are read.
        const releaseAfter = await this.loadSlots.take(load);
        try {
          keys = (await this.listAllKeys(this.logPrefix(roomId))).sort();
          after = await this.checkSnap(roomId, snap);
        } finally {
          releaseAfter();
        }
      }
      if (snapChanged(snap, after)) continue;

      let log: Uint8Array[];
      try {
        log = await fetchAll(keys, this.loadSlots, load, (key, signal) => this.getLogFrame(key, signal));
      } catch (err) {
        if (err instanceof MissingLogFrameError) continue;
        throw err;
      }

      this.knownSnap.set(roomId, snap ? toTrackedSnap(snap) : null);
      this.trackLogKeys(roomId, keys);

      const liveSnap = snap && !snap.dropped && !isDropTombstoneBody(snap.bytes) ? snap.bytes : null;
      const frames = liveSnap ? [liveSnap, ...log] : log;
      if (frames.length === 0) return null;
      return mergeUpdateFrames(frames);
    }
    throw new Error(
      `@ifc-lite/collab-server: S3 load for room "${roomId}" did not observe a consistent snapshot after ${MAX_LOAD_ATTEMPTS} attempts`,
    );
  }

  async append(roomId: string, update: Uint8Array): Promise<void> {
    if (update.byteLength > this.frameMaxBytes) {
      throw new Error(
        `@ifc-lite/collab-server: frame ${update.byteLength}B exceeds frameMaxBytes ${this.frameMaxBytes}`,
      );
    }
    const key = this.logKey(roomId);
    await this.ops.putObject({
      Key: key,
      Body: Buffer.from(update),
      ContentType: 'application/octet-stream',
    });
    this.trackLogKeys(roomId, [key]);
  }

  async compact(roomId: string, mergedState: Uint8Array): Promise<void> {
    await compactRoom(this.ops, this.knownLogKeys, this.knownSnap, roomId, mergedState);
  }

  async drop(roomId: string): Promise<void> {
    this.knownLogKeys.delete(roomId);
    this.knownSnap.delete(roomId);
    await dropRoom(this.ops, roomId);
  }
}
