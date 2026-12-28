/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  S3Persistence,
  type S3Commands,
  type S3LikeClient,
} from '../src/persistence-s3.js';
import { RoomManager } from '../src/room-manager.js';
import { fetchAll, LoadSlots } from '../src/s3-load-slots.js';

/** Real per-transaction update frames, mirroring the server's onDocUpdate. */
function makeFrames(values: number[]): Uint8Array[] {
  const doc = new Y.Doc();
  const frames: Uint8Array[] = [];
  doc.on('update', (u: Uint8Array) => frames.push(u));
  const arr = doc.getArray<number>('log');
  for (const v of values) doc.transact(() => arr.push([v]));
  return frames;
}

/** Apply a loaded blob to a fresh doc and read back the array it encodes. */
function replay(loaded: Uint8Array | null): number[] {
  const doc = new Y.Doc();
  if (loaded) Y.applyUpdate(doc, loaded);
  return doc.getArray<number>('log').toArray();
}

interface FakeS3Entry {
  body: Buffer;
  metadata: Record<string, string>;
  etag: string;
}

function makeEtag(buf: Buffer): string {
  return `"${createHash('md5').update(buf).digest('hex')}"`;
}

/**
 * Tiny in-memory shim that satisfies the S3LikeClient + S3Commands
 * contract. Mirrors AWS S3 semantics for Metadata, ETag, HeadObject,
 * and conditional IfMatch / IfNoneMatch headers.
 */
function makeFakeS3(opts?: { includeHead?: boolean; stripMetadata?: boolean }) {
  const store = new Map<string, FakeS3Entry>();

  class PutObjectCommand {
    constructor(
      public input: {
        Bucket: string;
        Key: string;
        Body: Buffer | Uint8Array;
        ContentType?: string;
        Metadata?: Record<string, string>;
        IfMatch?: string;
        IfNoneMatch?: string;
      },
    ) {}
  }
  class GetObjectCommand {
    constructor(public input: { Bucket: string; Key: string }) {}
  }
  class HeadObjectCommand {
    constructor(public input: { Bucket: string; Key: string }) {}
  }
  class DeleteObjectCommand {
    constructor(public input: { Bucket: string; Key: string; IfMatch?: string }) {}
  }
  class ListObjectsV2Command {
    constructor(
      public input: { Bucket: string; Prefix?: string; ContinuationToken?: string },
    ) {}
  }

  // Page size for the paginated list mock. Real S3 caps at 1000; keep it
  // small so the pagination test doesn't need thousands of keys.
  const PAGE_SIZE = 3;

  const client: S3LikeClient = {
    async send(command) {
      if (command instanceof PutObjectCommand) {
        const { Key, Body, Metadata, IfMatch, IfNoneMatch } = command.input;
        const existing = store.get(Key);
        if (IfNoneMatch === '*' && existing) {
          throw { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } };
        }
        if (IfMatch !== undefined) {
          if (!existing) throw { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } };
          if (existing.etag !== IfMatch) {
            throw { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } };
          }
        }
        const buf = Body instanceof Buffer ? Buffer.from(Body) : Buffer.from(Body);
        const metadata: Record<string, string> = {};
        if (!opts?.stripMetadata && Metadata) {
          for (const [k, v] of Object.entries(Metadata)) metadata[k.toLowerCase()] = v;
        }
        const etag = makeEtag(buf);
        store.set(Key, { body: buf, metadata, etag });
        return { ETag: etag };
      }
      if (command instanceof GetObjectCommand) {
        const entry = store.get(command.input.Key);
        if (!entry) throw { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } };
        return {
          Body: { transformToByteArray: async () => new Uint8Array(entry.body) },
          Metadata: { ...entry.metadata },
          ETag: entry.etag,
        };
      }
      if (command instanceof HeadObjectCommand) {
        const entry = store.get(command.input.Key);
        if (!entry) throw { name: 'NotFound', $metadata: { httpStatusCode: 404 } };
        return {
          Metadata: { ...entry.metadata },
          ETag: entry.etag,
          ContentLength: entry.body.byteLength,
        };
      }
      if (command instanceof DeleteObjectCommand) {
        const { Key, IfMatch } = command.input;
        if (IfMatch !== undefined) {
          const existing = store.get(Key);
          if (!existing) throw { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } };
          if (existing.etag !== IfMatch) {
            throw { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } };
          }
        }
        store.delete(Key);
        return {};
      }
      if (command instanceof ListObjectsV2Command) {
        const prefix = command.input.Prefix ?? '';
        // Deterministic order so the continuation token (an offset) pages
        // through the full key set exactly once, mirroring S3 semantics.
        const matching = Array.from(store.keys())
          .filter((k) => k.startsWith(prefix))
          .sort();
        const offset = command.input.ContinuationToken
          ? Number(command.input.ContinuationToken)
          : 0;
        const page = matching.slice(offset, offset + PAGE_SIZE);
        const nextOffset = offset + page.length;
        const IsTruncated = nextOffset < matching.length;
        return {
          Contents: page.map((Key) => ({ Key })),
          IsTruncated,
          NextContinuationToken: IsTruncated ? String(nextOffset) : undefined,
        };
      }
      throw new Error('unknown command');
    },
  };

  const commands: S3Commands = {
    PutObjectCommand,
    GetObjectCommand,
    DeleteObjectCommand,
    ListObjectsV2Command,
    ...(opts?.includeHead === false ? {} : { HeadObjectCommand }),
  };

  return { client, commands, store };
}

describe('S3Persistence', () => {
  it('append + load round-trip', async () => {
    const { client, commands } = makeFakeS3();
    const p = new S3Persistence({ client, commands, bucket: 'b' });
    expect(await p.load('room')).toBeNull();
    const frames = makeFrames([1, 2, 3]);
    for (const f of frames) await p.append('room', f);
    // Regression: byte-concatenating the frames and applying once would decode
    // only the first update, dropping [2, 3]. Merged frames reconstruct all.
    expect(replay(await p.load('room'))).toEqual([1, 2, 3]);
  });

  it('compact replaces snap and clears the log', async () => {
    const { client, commands, store } = makeFakeS3();
    const p = new S3Persistence({ client, commands, bucket: 'b' });
    await p.append('room', new Uint8Array([1, 2]));
    await p.append('room', new Uint8Array([3, 4]));
    await p.compact('room', new Uint8Array([9, 9, 9, 9]));
    // Expect: snap exists, log dir is empty.
    expect(store.has('room.snap')).toBe(true);
    const logKeys = Array.from(store.keys()).filter((k) => k.startsWith('room.log/'));
    expect(logKeys).toEqual([]);
    const merged = await p.load('room');
    expect(merged).toEqual(new Uint8Array([9, 9, 9, 9]));
  });

  it('load pages through a truncated ListObjectsV2 result (no dropped frames)', async () => {
    const { client, commands } = makeFakeS3();
    const p = new S3Persistence({ client, commands, bucket: 'b' });
    // 7 frames > PAGE_SIZE (3) ⇒ spans 3 list pages. A single-page load
    // would silently drop the tail; assert every frame is replayed in order.
    const values = [1, 2, 3, 4, 5, 6, 7];
    for (const f of makeFrames(values)) await p.append('room', f);
    // Reconstructing the doc proves every frame was listed across pages and
    // merged: a dropped page (or a byte-concat load) would lose mutations.
    expect(replay(await p.load('room'))).toEqual(values);
  });

  it('compact paginates removeLog so no log frames are orphaned', async () => {
    const { client, commands, store } = makeFakeS3();
    const p = new S3Persistence({ client, commands, bucket: 'b' });
    for (let i = 0; i < 7; i++) await p.append('room', new Uint8Array([i]));
    await p.compact('room', new Uint8Array([42]));
    const logKeys = Array.from(store.keys()).filter((k) => k.startsWith('room.log/'));
    expect(logKeys).toEqual([]);
  });

  it('drop removes room logs and leaves only an empty drop tombstone so load returns null', async () => {
    const { client, commands, store } = makeFakeS3();
    const p = new S3Persistence({ client, commands, bucket: 'b', prefix: 'col/' });
    await p.append('room', new Uint8Array([1]));
    await p.compact('room', new Uint8Array([1, 1]));
    await p.append('room', new Uint8Array([2]));
    await p.drop('room');
    const nonTombstone = Array.from(store.keys()).filter((k) => k.includes('room') && k !== 'col/room.snap');
    expect(nonTombstone).toEqual([]);
    const snap = store.get('col/room.snap');
    expect(snap?.metadata['snap-dropped']).toBe('1');
    expect(snap?.body.byteLength).toBe(32);
    const decoded = new Y.Doc();
    Y.applyUpdate(decoded, snap!.body);
    expect(Y.encodeStateAsUpdate(decoded)).toEqual(new Uint8Array([0, 0]));
    expect(await p.load('room')).toBeNull();
  });

  it('load fetches log frames with at most 16 requests at once', async () => {
    const { client: baseClient, commands } = makeFakeS3();
    let getInFlight = 0;
    let peakGetInFlight = 0;
    let totalGets = 0;
    let delayMs = 0;

    const client: S3LikeClient = {
      async send(command) {
        if (command instanceof commands.GetObjectCommand) {
          const key = (command as { input: { Key: string } }).input.Key;
          if (delayMs > 0) {
            if (!key.endsWith('.snap')) {
              totalGets++;
              getInFlight++;
              peakGetInFlight = Math.max(peakGetInFlight, getInFlight);
            }
            await new Promise((r) => setTimeout(r, delayMs));
            if (!key.endsWith('.snap')) getInFlight--;
          }
          return baseClient.send(command);
        }
        if (command instanceof commands.ListObjectsV2Command && delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
        return baseClient.send(command);
      },
    };

    const p = new S3Persistence({ client, commands, bucket: 'b' });
    const values = Array.from({ length: 48 }, (_, i) => i + 1);
    for (const f of makeFrames(values)) await p.append('room', f);

    delayMs = 5;
    const loaded = await p.load('room');

    expect(replay(loaded)).toEqual(values);
    expect(totalGets).toBe(48);
    // Regression: serial load had peakGetInFlight === 1. Bounded pool runs
    // >1 in flight and never exceeds 16.
    expect(peakGetInFlight).toBeGreaterThan(1);
    expect(peakGetInFlight).toBeLessThanOrEqual(16);
  });

  it('load restarts up to 4 attempts on NoSuchKey and throws instead of returning a partial room (#15282)', async () => {
    const { client: baseClient, commands, store } = makeFakeS3();
    const p = new S3Persistence({ client: baseClient, commands, bucket: 'b' });
    for (let i = 0; i < 5; i++) {
      const d = new Y.Doc();
      d.getMap<number>('m').set(`k${i}`, i);
      await p.append('room', Y.encodeStateAsUpdate(d));
      d.destroy();
    }

    const logKeys = Array.from(store.keys()).filter((k) => k.startsWith('room.log/')).sort();
    const vanishedKey = logKeys[2];
    let missingHits = 0;
    const client: S3LikeClient = {
      async send(command) {
        if (
          command instanceof commands.GetObjectCommand &&
          (command as { input: { Key: string } }).input.Key === vanishedKey
        ) {
          missingHits++;
          throw { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } };
        }
        return baseClient.send(command);
      },
    };
    const p2 = new S3Persistence({ client, commands, bucket: 'b' });
    await expect(p2.load('room')).rejects.toThrow(/consistent snapshot after 4 attempts/);
    expect(missingHits).toBe(4);
  });

  it('load succeeds on retry when a concurrent compaction finishes between attempts (#15282)', async () => {
    const { client: baseClient, commands, store } = makeFakeS3();
    const other = new S3Persistence({ client: baseClient, commands, bucket: 'b' });
    for (let i = 0; i < 5; i++) {
      const d = new Y.Doc();
      d.getMap<number>('m').set(`k${i}`, i);
      await other.append('room', Y.encodeStateAsUpdate(d));
      d.destroy();
    }
    const fullState = await other.load('room');
    expect(fullState).not.toBeNull();

    const logKeys = Array.from(store.keys()).filter((k) => k.startsWith('room.log/')).sort();
    const vanishedKey = logKeys[2];
    let triggered = false;
    const client: S3LikeClient = {
      async send(command) {
        if (
          !triggered &&
          command instanceof commands.GetObjectCommand &&
          (command as { input: { Key: string } }).input.Key === vanishedKey
        ) {
          triggered = true;
          await other.compact('room', fullState!);
          throw { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } };
        }
        return baseClient.send(command);
      },
    };
    const loader = new S3Persistence({ client, commands, bucket: 'b' });
    const loaded = await loader.load('room');
    expect(loaded).not.toBeNull();
    const doc = new Y.Doc();
    Y.applyUpdate(doc, loaded!);
    expect(doc.getMap<number>('m').toJSON()).toEqual({ k0: 0, k1: 1, k2: 2, k3: 3, k4: 4 });
    doc.destroy();
  });

  it('load fails promptly on mid-load error, starts no further GETs, and leaves no unhandled rejection', async () => {
    const { client: baseClient, commands } = makeFakeS3();
    const p = new S3Persistence({ client: baseClient, commands, bucket: 'b' });
    for (const f of makeFrames(Array.from({ length: 64 }, (_, i) => i))) {
      await p.append('room', f);
    }

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    let logGetsStarted = 0;
    let getsAfterReject = 0;
    let loadRejected = false;

    const client: S3LikeClient = {
      async send(command) {
        if (command instanceof commands.GetObjectCommand) {
          const key = (command as { input: { Key: string } }).input.Key;
          if (!key.endsWith('.snap')) {
            if (loadRejected) getsAfterReject++;
            const n = ++logGetsStarted;
            if (n === 5) {
              await new Promise((r) => setTimeout(r, 5));
              throw new Error('ECONNRESET: connection dropped');
            }
            if (n === 6 || n === 7) {
              // Secondary in-flight rejections after the first failure must not
              // escape as unhandledRejection.
              await new Promise((r) => setTimeout(r, 20));
              throw new Error('ECONNRESET: sibling socket reset');
            }
            await new Promise((r) => setTimeout(r, 15));
          }
        }
        return baseClient.send(command);
      },
    };

    try {
      const p2 = new S3Persistence({ client, commands, bucket: 'b' });
      await expect(p2.load('room')).rejects.toThrow('ECONNRESET: connection dropped');
      loadRejected = true;
      // Wait past sibling rejection timers to catch any leaked rejections or new GETs.
      await new Promise((r) => setTimeout(r, 50));
      expect(getsAfterReject).toBe(0);
      expect(logGetsStarted).toBeLessThan(64);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  /** A store with one snapshot-less room per count. `gate` holds requests, and all requests are counted. */
  async function gatedRooms(counts: number[]) {
    const { client: base, commands } = makeFakeS3();
    const writer = new S3Persistence({ client: base, commands, bucket: 'b' });
    for (const [room, count] of counts.entries()) {
      for (const f of makeFrames(Array.from({ length: count }, (_, i) => i))) await writer.append(`r${room}`, f);
    }
    const s3 = { open: 0, peak: 0, frames: new Map<string, number>(), failFirstFrame: false, abortable: true };
    let held: { which: 'all' | 'frames'; until: Promise<void> } | null = null;
    const client: S3LikeClient = {
      async send(command, options) {
        s3.peak = Math.max(s3.peak, ++s3.open);
        try {
          const key = command instanceof commands.GetObjectCommand
            ? (command as { input: { Key: string } }).input.Key : '';
          const isFrame = key.endsWith('.bin');
          if (isFrame) {
            const room = key.split('.log/')[0];
            const nth = (s3.frames.get(room) ?? 0) + 1;
            s3.frames.set(room, nth);
            if (s3.failFirstFrame && nth === 1) throw new Error('ECONNRESET');
          }
          if (held && (isFrame || held.which === 'all')) {
            const { until } = held;
            await new Promise<void>((resolve, reject) => {
              void until.then(resolve);
              if (s3.abortable) options?.abortSignal?.addEventListener('abort', () => reject(new Error('AbortError')));
            });
          }
          return await base.send(command);
        } finally {
          s3.open--;
        }
      },
    };
    return Object.assign(s3, {
      persistence: new S3Persistence({ client, commands, bucket: 'b' }),
      /** Hold requests from now on; the result lets them go. */
      hold(which: 'all' | 'frames'): () => void {
        let release = () => {};
        held = { which, until: new Promise((resolve) => { release = () => { held = null; resolve(); }; }) };
        return () => release();
      },
    });
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('gives every opening room a request of its own, however busy a large room is', async () => {
    const s3 = await gatedRooms([60, ...Array.from({ length: 20 }, () => 3)]);
    const release = s3.hold('frames');
    const large = s3.persistence.load('r0');
    await settle();
    expect(s3.open).toBe(16);
    const small = Array.from({ length: 20 }, (_, i) => s3.persistence.load(`r${i + 1}`));
    await settle();
    expect([...s3.frames.values()]).toEqual([16, ...Array.from({ length: 20 }, () => 1)]);
    release();
    expect((await Promise.all(small)).map((state) => replay(state))).toEqual(small.map(() => [0, 1, 2]));
    expect(replay(await large)).toHaveLength(60);
  });

  it('never has more than 40 requests of any kind open for loads, so that saves find a connection', async () => {
    const s3 = await gatedRooms([30, ...Array.from({ length: 59 }, () => 2)]);
    const release = s3.hold('all');
    const loads = Array.from({ length: 60 }, (_, i) => s3.persistence.load(`r${i}`));
    await settle();
    expect(s3.open).toBe(40);
    release();
    expect((await Promise.all(loads)).map((state) => replay(state).length)).toEqual([30, ...Array.from({ length: 59 }, () => 2)]);
    expect(s3.peak).toBe(40);
  });

  it.each([[true, 0], [false, 15]])('a failed load gives its places back (client can end requests: %s)', async (abortable, leftOpen) => {
    const s3 = await gatedRooms([30, 30]);
    s3.failFirstFrame = true;
    s3.abortable = abortable;
    const release = s3.hold('frames');
    for (let attempt = 0; attempt < 60; attempt++) {
      s3.frames.clear();
      await expect(s3.persistence.load('r0')).rejects.toThrow('ECONNRESET');
    }
    await settle();
    expect(s3.open).toBeLessThanOrEqual(leftOpen);
    release();
    await settle();
    expect(s3.open).toBe(0);

    s3.failFirstFrame = false;
    const releaseAgain = s3.hold('frames');
    const load = s3.persistence.load('r1');
    await settle();
    expect(s3.open).toBe(16);
    releaseAgain();
    expect(replay(await load)).toHaveLength(30);
  });

  it('returns results in the order of the keys, whatever order they arrive in', async () => {
    const answers = new Map<string, (value: string) => void>();
    const all = fetchAll(['a', 'b', 'c', 'd'], new LoadSlots(), {}, (key) => new Promise<string>((resolve) => answers.set(key, resolve)));
    await settle();
    for (const key of ['c', 'a', 'd', 'b']) answers.get(key)!(key.toUpperCase());
    expect(await all).toEqual(['A', 'B', 'C', 'D']);
  });

  it.each([1, 2])('sees an update that another server saves just before request %i of a load', async (nth) => {
    const { client: base, commands } = makeFakeS3();
    const other = new S3Persistence({ client: base, commands, bucket: 'b' });
    const [first, second] = makeFrames([1, 2]);
    await other.compact('room', first);
    let requests = 0;
    const client: S3LikeClient = {
      async send(command) {
        if (++requests === nth) await other.append('room', second);
        return base.send(command);
      },
    };
    expect(replay(await new S3Persistence({ client, commands, bucket: 'b' }).load('room'))).toEqual([1, 2]);
  });

  it('does not retry a throttled compaction or load', async () => {
    const { client: base, commands } = makeFakeS3();
    const writer = new S3Persistence({ client: base, commands, bucket: 'b' });
    const [first, second] = makeFrames([1, 2]);
    await writer.append('room', first);
    let throttlePut = false;
    let throttleList = false;
    let snapPuts = 0;
    let lists = 0;
    const client: S3LikeClient = {
      async send(command) {
        if (
          throttlePut &&
          command instanceof commands.PutObjectCommand &&
          (command as { input: { Key: string } }).input.Key === 'room.snap'
        ) {
          snapPuts++;
          await writer.append('room', second);
          throw { name: 'SlowDown', $metadata: { httpStatusCode: 503 } };
        }
        if (throttleList && command instanceof commands.ListObjectsV2Command) {
          lists++;
          throw { name: 'SlowDown', $metadata: { httpStatusCode: 503 } };
        }
        return base.send(command);
      },
    };
    const p = new S3Persistence({ client, commands, bucket: 'b' });
    expect(replay(await p.load('room'))).toEqual([1]);
    throttlePut = true;
    await expect(p.compact('room', first)).rejects.toMatchObject({ name: 'SlowDown' });
    expect(snapPuts).toBe(1);
    throttlePut = false;
    expect(replay(await p.load('room'))).toEqual([1, 2]);
    throttleList = true;
    await expect(p.load('room')).rejects.toMatchObject({ name: 'SlowDown' });
    expect(lists).toBe(1);
  });

  it.each([2, 3, 4, 5, 6, 7])(
    'sees every edit when another server compacts just before request %i of a load (#15282)',
    async (nth) => {
      const { client: base, commands } = makeFakeS3();
      const other = new S3Persistence({ client: base, commands, bucket: 'b' });
      const frames = makeFrames([1, 2, 3, 4, 5]);
      await other.compact('room', frames[0]);
      for (const f of frames.slice(1)) await other.append('room', f);
      const compactedState = await other.load('room');
      expect(compactedState).not.toBeNull();

      let requests = 0;
      let compacting: Promise<void> | null = null;
      const client: S3LikeClient = {
        async send(command) {
          if (compacting) await compacting;
          if (!compacting && ++requests === nth) {
            compacting = other.compact('room', compactedState!);
            await compacting;
          }
          return base.send(command);
        },
      };
      const loader = new S3Persistence({ client, commands, bucket: 'b' });
      expect(replay(await loader.load('room'))).toEqual([1, 2, 3, 4, 5]);
    },
  );

  it('does not mix a dropped room with a recreated room of the same name during a load (#15282)', async () => {
    const { client: base, commands } = makeFakeS3();
    const other = new S3Persistence({ client: base, commands, bucket: 'b' });
    const [oldSnap, oldLog] = makeFrames([1, 2]);
    await other.compact('room', oldSnap);
    await other.append('room', oldLog);

    const [freshFrame] = makeFrames([100]);
    let requests = 0;
    let swapped = false;
    const client: S3LikeClient = {
      async send(command) {
        if (!swapped && ++requests === 2) {
          swapped = true;
          await other.drop('room');
          await other.append('room', freshFrame);
        }
        return base.send(command);
      },
    };
    const loader = new S3Persistence({ client, commands, bucket: 'b' });
    expect(replay(await loader.load('room'))).toEqual([100]);
  });

  it('preserves a frame appended by another server between compact snapshot write and log cleanup (#15282)', async () => {
    const { client: base, commands } = makeFakeS3();
    const other = new S3Persistence({ client: base, commands, bucket: 'b' });
    const [first, second] = makeFrames([1, 2]);
    let appendedBetween = false;
    const client: S3LikeClient = {
      async send(command) {
        const res = await base.send(command);
        if (
          !appendedBetween &&
          command instanceof commands.PutObjectCommand &&
          (command as { input: { Key: string } }).input.Key === 'room.snap'
        ) {
          appendedBetween = true;
          await other.append('room', second);
        }
        return res;
      },
    };
    const compactor = new S3Persistence({ client, commands, bucket: 'b' });
    await compactor.append('room', first);
    await compactor.compact('room', first);
    expect(appendedBetween).toBe(true);
    expect(replay(await other.load('room'))).toEqual([1, 2]);
  });

  it.each([
    ['B compacts first, then A', 'b-first'],
    ['A compacts first, then B', 'a-first'],
  ] as const)(
    'does not lose another server’s compacted edit when two servers loaded S0 (%s) (#15282)',
    async (_label, order) => {
      const { client, commands } = makeFakeS3();
      const seed = new S3Persistence({ client, commands, bucket: 'b' });
      const s0Doc = new Y.Doc();
      s0Doc.getMap<number>('m').set('s0', 0);
      await seed.compact('room', Y.encodeStateAsUpdate(s0Doc));

      const serverA = new S3Persistence({ client, commands, bucket: 'b' });
      const serverB = new S3Persistence({ client, commands, bucket: 'b' });
      const loadedA = await serverA.load('room');
      const loadedB = await serverB.load('room');
      expect(loadedA).not.toBeNull();
      expect(loadedB).not.toBeNull();

      const docA = new Y.Doc();
      Y.applyUpdate(docA, loadedA!);
      const aUpdates: Uint8Array[] = [];
      docA.on('update', (u: Uint8Array) => aUpdates.push(u));
      docA.getMap<number>('m').set('a1', 1);

      const docB = new Y.Doc();
      Y.applyUpdate(docB, loadedB!);
      const bUpdates: Uint8Array[] = [];
      docB.on('update', (u: Uint8Array) => bUpdates.push(u));
      docB.getMap<number>('m').set('b1', 2);

      const runCompact = async (p: S3Persistence, u: Uint8Array, doc: Y.Doc) => {
        await p.append('room', u);
        try {
          await p.compact('room', Y.encodeStateAsUpdate(doc));
        } catch {
          // A conflict refusal that leaves the appended log entry intact is also valid.
        }
      };

      if (order === 'b-first') {
        await runCompact(serverB, bUpdates[0], docB);
        await runCompact(serverA, aUpdates[0], docA);
      } else {
        await runCompact(serverA, aUpdates[0], docA);
        await runCompact(serverB, bUpdates[0], docB);
      }

      const verify = new Y.Doc();
      const finalState = await new S3Persistence({ client, commands, bucket: 'b' }).load('room');
      expect(finalState).not.toBeNull();
      Y.applyUpdate(verify, finalState!);
      expect(verify.getMap<number>('m').toJSON()).toEqual({ s0: 0, a1: 1, b1: 2 });
    },
  );

  it.each(['after-marker', 'after-some-log-deletes', 'before-manifest-delete'] as const)(
    'recovers cleanly when a drop crashes (%s) so later loads see an empty room (#15282)',
    async (crashPoint) => {
      const { client: base, commands, store } = makeFakeS3();
      const setup = new S3Persistence({ client: base, commands, bucket: 'b' });
      const frames = makeFrames([1, 2, 3, 4]);
      await setup.compact('room', frames[0]);
      for (const f of frames.slice(1)) await setup.append('room', f);

      let markerWritten = false;
      let logDeletes = 0;
      const crashingClient: S3LikeClient = {
        async send(command) {
          if (crashPoint === 'after-marker' && markerWritten) {
            throw new Error('simulated crash after drop marker');
          }
          if (command instanceof commands.DeleteObjectCommand) {
            const key = (command as { input: { Key: string } }).input.Key;
            if (crashPoint === 'after-some-log-deletes' && key.includes('.log/') && ++logDeletes === 2) {
              throw new Error('simulated crash mid log deletion');
            }
            if (crashPoint === 'before-manifest-delete' && key.includes('.drop.')) {
              throw new Error('simulated crash before manifest deletion');
            }
          }
          const res = await base.send(command);
          if (
            crashPoint === 'after-marker' &&
            command instanceof commands.PutObjectCommand &&
            (command as { input: { Key: string } }).input.Key === 'room.snap'
          ) {
            markerWritten = true;
          }
          return res;
        },
      };

      const dropper = new S3Persistence({ client: crashingClient, commands, bucket: 'b' });
      await expect(dropper.drop('room')).rejects.toThrow('simulated crash');

      const loader = new S3Persistence({ client: base, commands, bucket: 'b' });
      expect(await loader.load('room')).toBeNull();
      const nonTombstone = Array.from(store.keys()).filter((k) => k.startsWith('room.') && k !== 'room.snap');
      expect(nonTombstone).toEqual([]);
      expect(store.get('room.snap')?.metadata['snap-dropped']).toBe('1');
    },
  );

  it('a second drop after a crash finishes cleaning up the leftover manifest and old log keys (#15282)', async () => {
    const { client: base, commands, store } = makeFakeS3();
    const setup = new S3Persistence({ client: base, commands, bucket: 'b' });
    const [s0, l1, l2] = makeFrames([1, 2, 3]);
    await setup.compact('room', s0);
    await setup.append('room', l1);
    await setup.append('room', l2);

    let markerWritten = false;
    const crashingClient: S3LikeClient = {
      async send(command) {
        if (markerWritten) throw new Error('crash right after marker');
        const res = await base.send(command);
        if (
          command instanceof commands.PutObjectCommand &&
          (command as { input: { Key: string } }).input.Key === 'room.snap'
        ) {
          markerWritten = true;
        }
        return res;
      },
    };
    await expect(new S3Persistence({ client: crashingClient, commands, bucket: 'b' }).drop('room')).rejects.toThrow(
      'crash right after marker',
    );
    // Retrying drop finishes cleaning up the old log keys and manifest.
    await new S3Persistence({ client: base, commands, bucket: 'b' }).drop('room');
    expect(Array.from(store.keys()).filter((k) => k.startsWith('room.') && k !== 'room.snap')).toEqual([]);
    expect(await new S3Persistence({ client: base, commands, bucket: 'b' }).load('room')).toBeNull();
  });

  it('handles two drops in a row and a drop of a room that never existed without writing a marker (#15282)', async () => {
    const { client, commands, store } = makeFakeS3();
    const p = new S3Persistence({ client, commands, bucket: 'b' });

    // Room that never existed: no marker written.
    await p.drop('never-existed');
    expect(Array.from(store.keys())).toEqual([]);
    expect(await p.load('never-existed')).toBeNull();

    // Two drops in a row on an existing room: idempotent, only empty tombstone stays.
    const [s0, l1] = makeFrames([1, 2]);
    await p.compact('room', s0);
    await p.append('room', l1);
    await p.drop('room');
    await p.drop('room');
    expect(Array.from(store.keys())).toEqual(['room.snap']);
    expect(store.get('room.snap')?.metadata['snap-dropped']).toBe('1');
    expect(await p.load('room')).toBeNull();
  });

  it('new room with the same name after a drop (append-only and compacted) survives restarts, reloads, and retried old-drop cleanup (#15282)', async () => {
    // Subcase A: append-only new room after drop.
    {
      const { client, commands } = makeFakeS3();
      const oldP = new S3Persistence({ client, commands, bucket: 'b' });
      const [oldSnap] = makeFrames([1]);
      await oldP.compact('room', oldSnap);
      await oldP.drop('room');

      const [f1, f2] = makeFrames([10, 20]);
      const newP = new S3Persistence({ client, commands, bucket: 'b' });
      expect(await newP.load('room')).toBeNull();
      await newP.append('room', f1);
      await newP.append('room', f2);

      // Fresh instance (restart) loads both frames cleanly, repeatedly.
      expect(replay(await new S3Persistence({ client, commands, bucket: 'b' }).load('room'))).toEqual([10, 20]);
      expect(replay(await new S3Persistence({ client, commands, bucket: 'b' }).load('room'))).toEqual([10, 20]);
    }

    // Subcase B: compacted new room after drop.
    {
      const { client, commands, store } = makeFakeS3();
      const oldP = new S3Persistence({ client, commands, bucket: 'b' });
      const [oldSnap] = makeFrames([1]);
      await oldP.compact('room', oldSnap);
      await oldP.drop('room');

      const [f1, f2] = makeFrames([30, 40]);
      const newP = new S3Persistence({ client, commands, bucket: 'b' });
      expect(await newP.load('room')).toBeNull();
      await newP.append('room', f1);
      await newP.compact('room', f1);
      await newP.append('room', f2);

      expect(store.get('room.snap')?.metadata['snap-dropped']).toBeUndefined();
      expect(store.get('room.snap')?.metadata['snap-life']).toBeTruthy();
      expect(replay(await new S3Persistence({ client, commands, bucket: 'b' }).load('room'))).toEqual([30, 40]);
    }
  });

  it('an append from a stale server arriving after drop is kept as a new log entry, while that stale server’s compact is refused (#15282)', async () => {
    const { client, commands } = makeFakeS3();
    const stale = new S3Persistence({ client, commands, bucket: 'b' });
    const [s0, lateEdit] = makeFrames([1, 2]);
    await stale.compact('room', s0);

    // Another server drops the room.
    await new S3Persistence({ client, commands, bucket: 'b' }).drop('room');

    // Stale server's late append lands after drop (indistinguishable from a new room's first append) and is kept.
    const [independentLate] = makeFrames([77]);
    await stale.append('room', independentLate);
    expect(replay(await new S3Persistence({ client, commands, bucket: 'b' }).load('room'))).toEqual([77]);

    // Stale server's compact still holds the pre-drop life and is refused with RoomReplacedError.
    await expect(stale.compact('room', mergeFrames([s0, lateEdit]))).rejects.toThrow(/deleted and recreated elsewhere/);
    // And the kept post-drop log entry was NOT deleted by the refused compact.
    expect(replay(await new S3Persistence({ client, commands, bucket: 'b' }).load('room'))).toEqual([77]);
  });

  it('does not delete a new room’s log entry or snapshot created while the old room is being dropped (#15282)', async () => {
    const { client: base, commands } = makeFakeS3();
    const setup = new S3Persistence({ client: base, commands, bucket: 'b' });
    const [oldSnap, oldLog1, oldLog2] = makeFrames([1, 2, 3]);
    await setup.compact('room', oldSnap);
    await setup.append('room', oldLog1);
    await setup.append('room', oldLog2);

    const [newSnap, newLog] = makeFrames([100, 101]);
    const newcomer = new S3Persistence({ client: base, commands, bucket: 'b' });
    let createdNewRoom = false;

    const client: S3LikeClient = {
      async send(command) {
        if (
          !createdNewRoom &&
          command instanceof commands.DeleteObjectCommand &&
          (command as { input: { Key: string } }).input.Key.includes('.log/')
        ) {
          createdNewRoom = true;
          await newcomer.compact('room', newSnap);
          await newcomer.append('room', newLog);
        }
        return base.send(command);
      },
    };

    const dropper = new S3Persistence({ client, commands, bucket: 'b' });
    await dropper.drop('room');
    expect(createdNewRoom).toBe(true);

    const loader = new S3Persistence({ client: base, commands, bucket: 'b' });
    expect(replay(await loader.load('room'))).toEqual([100, 101]);

    // Also verify a new room that only appends (without compacting) while drop runs keeps its entry.
    const { client: base2, commands: cmds2, store: store2 } = makeFakeS3();
    const setup2 = new S3Persistence({ client: base2, commands: cmds2, bucket: 'b' });
    await setup2.compact('room2', oldSnap);
    await setup2.append('room2', oldLog1);
    const oldLogKeys = Array.from(store2.keys()).filter((k) => k.startsWith('room2.log/'));
    expect(oldLogKeys).toHaveLength(1);
    const [independentNewLog] = makeFrames([101]);
    const newcomer2 = new S3Persistence({ client: base2, commands: cmds2, bucket: 'b' });
    let appendedNew = false;
    let newLogKey = '';
    const client2: S3LikeClient = {
      async send(command) {
        if (
          !appendedNew &&
          command instanceof cmds2.DeleteObjectCommand &&
          (command as { input: { Key: string } }).input.Key.includes('.log/')
        ) {
          appendedNew = true;
          await newcomer2.append('room2', independentNewLog);
          newLogKey =
            Array.from(store2.keys()).find((k) => k.startsWith('room2.log/') && !oldLogKeys.includes(k)) ?? '';
        }
        return base2.send(command);
      },
    };
    await new S3Persistence({ client: client2, commands: cmds2, bucket: 'b' }).drop('room2');
    expect(appendedNew).toBe(true);
    expect(newLogKey).not.toBe('');
    expect(store2.has(newLogKey)).toBe(true);
    expect(store2.has(oldLogKeys[0])).toBe(false);
    expect(replay(await new S3Persistence({ client: base2, commands: cmds2, bucket: 'b' }).load('room2'))).toEqual([101]);
  });

  it('detects a compaction from no-snap to snap between Get(.snap) and List (and without HeadObject) (#15282)', async () => {
    for (const includeHead of [true, false]) {
      const { client: base, commands } = makeFakeS3({ includeHead });
      const other = new S3Persistence({ client: base, commands, bucket: 'b' });
      const frames = makeFrames([1, 2, 3]);
      for (const f of frames) await other.append('room', f);
      const fullState = await other.load('room');
      expect(fullState).not.toBeNull();

      let requests = 0;
      let compacted = false;
      const client: S3LikeClient = {
        async send(command) {
          if (!compacted && ++requests === 2) {
            compacted = true;
            await other.compact('room', fullState!);
          }
          return base.send(command);
        },
      };
      const loader = new S3Persistence({ client, commands, bucket: 'b' });
      expect(replay(await loader.load('room'))).toEqual([1, 2, 3]);
    }
  });

  it('preserves a late local append arriving while compact is writing .snap (#15282)', async () => {
    const { client: base, commands } = makeFakeS3();
    const [first, second] = makeFrames([1, 2]);
    let lateAppended = false;
    let p!: S3Persistence;
    const client: S3LikeClient = {
      async send(command) {
        const res = await base.send(command);
        if (
          !lateAppended &&
          command instanceof commands.PutObjectCommand &&
          (command as { input: { Key: string } }).input.Key === 'room.snap'
        ) {
          lateAppended = true;
          await p.append('room', second);
        }
        return res;
      },
    };
    p = new S3Persistence({ client, commands, bucket: 'b' });
    await p.append('room', first);
    await p.compact('room', first);
    expect(lateAppended).toBe(true);
    expect(replay(await p.load('room'))).toEqual([1, 2]);
  });

  it('merges and retries >1 MB rooms when a snapshot appears on a new room or lacks snap-life (#15282)', async () => {
    const bigPayload = 'x'.repeat(1_100_000);

    // Case A: two servers on a brand-new room (expected === null), state > 1 MB.
    {
      const { client, commands } = makeFakeS3();
      const mgrA = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1000 });
      const mgrB = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1000 });
      const roomA = await mgrA.getOrCreate('big-new');
      const roomB = await mgrB.getOrCreate('big-new');
      // Add payload in chunks below frameMaxBytes so total state exceeds 1 MB.
      for (let i = 0; i < 4; i++) {
        roomA.doc.getMap<string>('m').set(`a${i}`, bigPayload.slice(0, 300_000));
        roomB.doc.getMap<string>('m').set(`b${i}`, bigPayload.slice(0, 300_000));
      }
      expect(Y.encodeStateAsUpdate(roomA.doc).byteLength).toBeGreaterThan(1024 * 1024);
      await mgrB.unloadAll();
      await mgrA.unloadAll();

      const verify = new Y.Doc();
      const loaded = await new S3Persistence({ client, commands, bucket: 'b' }).load('big-new');
      expect(loaded).not.toBeNull();
      Y.applyUpdate(verify, loaded!);
      const json = verify.getMap<string>('m').toJSON();
      expect(Object.keys(json).sort()).toEqual(['a0', 'a1', 'a2', 'a3', 'b0', 'b1', 'b2', 'b3']);
    }

    // Case B: existing snapshot written by an older server (no snap-life metadata), state > 1 MB.
    {
      const { client, commands, store } = makeFakeS3();
      const legacyDoc = new Y.Doc();
      for (let i = 0; i < 4; i++) legacyDoc.getMap<string>('m').set(`old${i}`, bigPayload.slice(0, 300_000));
      const legacyBuf = Buffer.from(Y.encodeStateAsUpdate(legacyDoc));
      expect(legacyBuf.byteLength).toBeGreaterThan(1024 * 1024);
      store.set('big-legacy.snap', { body: legacyBuf, metadata: {}, etag: makeEtag(legacyBuf) });

      const mgrA = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1000 });
      const roomA = await mgrA.getOrCreate('big-legacy');
      // Another old server overwrites .snap without snap-life before roomA closes.
      const legacyDoc2 = new Y.Doc();
      Y.applyUpdate(legacyDoc2, legacyBuf);
      legacyDoc2.getMap<string>('m').set('otherOld', 'from-older-server');
      const legacyBuf2 = Buffer.from(Y.encodeStateAsUpdate(legacyDoc2));
      store.set('big-legacy.snap', { body: legacyBuf2, metadata: {}, etag: makeEtag(legacyBuf2) });

      roomA.doc.getMap<string>('m').set('fromNew', 'from-new-server');
      await mgrA.unloadAll();

      const snapEntry = store.get('big-legacy.snap');
      expect(snapEntry?.metadata['snap-life']).toBeTruthy();
      expect(Array.from(store.keys()).filter((k) => k.startsWith('big-legacy.log/'))).toEqual([]);
      const verify = new Y.Doc();
      Y.applyUpdate(verify, snapEntry!.body);
      expect(verify.getMap<string>('m').get('otherOld')).toBe('from-older-server');
      expect(verify.getMap<string>('m').get('fromNew')).toBe('from-new-server');
    }
  });

  it('closeAndCompact skips fallback append when room was dropped and recreated with a different snap-life, but appends when .snap vanished (#15282)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // Subcase 1: dropped and recreated (different known snap-life) -> must NOT mix old edits into new room.
      {
        const { client, commands } = makeFakeS3();
        const seed = new S3Persistence({ client, commands, bucket: 'b' });
        const s0 = new Y.Doc();
        s0.getMap<string>('m').set('old', 'v0');
        await seed.compact('room', Y.encodeStateAsUpdate(s0));

        const mgrOld = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1000 });
        await mgrOld.getOrCreate('room');

        // Room is dropped and recreated elsewhere with a new snap-life.
        await seed.drop('room');
        const newDoc = new Y.Doc();
        newDoc.getMap<string>('m').set('fresh', 'new-room');
        await new S3Persistence({ client, commands, bucket: 'b' }).compact('room', Y.encodeStateAsUpdate(newDoc));

        // Unloading the stale room attempts compact(s0) -> RoomReplacedError -> must skip fallback append.
        await mgrOld.unloadAll();

        const verify = new Y.Doc();
        const loaded = await new S3Persistence({ client, commands, bucket: 'b' }).load('room');
        expect(loaded).not.toBeNull();
        Y.applyUpdate(verify, loaded!);
        expect(verify.getMap<string>('m').toJSON()).toEqual({ fresh: 'new-room' });
      }

      // Subcase 2: snapshot simply vanished (no new snap-life) -> keeps fallback append so edits survive.
      {
        const { client, commands, store } = makeFakeS3();
        const seed = new S3Persistence({ client, commands, bucket: 'b' });
        const s0 = new Y.Doc();
        s0.getMap<string>('m').set('s0', 'keep');
        await seed.compact('vanished', Y.encodeStateAsUpdate(s0));

        const mgr = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1000 });
        await mgr.getOrCreate('vanished');

        // Snapshot disappears without a replacement life.
        store.delete('vanished.snap');
        await mgr.unloadAll();

        const verify = new Y.Doc();
        const loaded = await new S3Persistence({ client, commands, bucket: 'b' }).load('vanished');
        expect(loaded).not.toBeNull();
        Y.applyUpdate(verify, loaded!);
        expect(verify.getMap<string>('m').toJSON()).toEqual({ s0: 'keep' });
      }
    } finally {
      errSpy.mockRestore();
    }
  });

  it('mixed versions A/O/B: does not drop edits when an older server strips metadata and another new server adopts a new snap-life (#15282)', async () => {
    const { client, commands, store } = makeFakeS3();
    const seed = new S3Persistence({ client, commands, bucket: 'b' });
    const s0 = new Y.Doc();
    s0.getMap<string>('m').set('s0', 'init');
    await seed.compact('room', Y.encodeStateAsUpdate(s0));

    // New server A loads room (gets snap-life L) and makes local edit f1.
    const mgrA = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1000 });
    const roomA = await mgrA.getOrCreate('room');
    roomA.doc.getMap<string>('m').set('f1', 'from-A');
    await new Promise((r) => setTimeout(r, 20));

    // Old server O compacts: overwrites .snap WITHOUT metadata and deletes every log key (f1 included).
    const oldSnapBuf = Buffer.from(Y.encodeStateAsUpdate(s0));
    store.set('room.snap', { body: oldSnapBuf, metadata: {}, etag: makeEtag(oldSnapBuf) });
    for (const k of Array.from(store.keys())) {
      if (k.startsWith('room.log/')) store.delete(k);
    }

    // New server B loads the unlabelled snapshot and compacts it under a newly adopted life M.
    const mgrB = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1000 });
    const roomB = await mgrB.getOrCreate('room');
    roomB.doc.getMap<string>('m').set('b1', 'from-B');
    await mgrB.unloadAll();
    expect(store.get('room.snap')?.metadata['snap-adopted']).toBe('1');

    // New server A closes: sees life L vs adopted life M -> merges instead of throwing RoomReplacedError.
    await mgrA.unloadAll();

    const verify = new Y.Doc();
    const loaded = await new S3Persistence({ client, commands, bucket: 'b' }).load('room');
    expect(loaded).not.toBeNull();
    Y.applyUpdate(verify, loaded!);
    expect(verify.getMap<string>('m').toJSON()).toEqual({ s0: 'init', f1: 'from-A', b1: 'from-B' });
  });

  it('mixed versions A/O(empty)/C: unlabelled empty [0,0] from an older server still marks adopted life so server C keeps its edits (#15282)', async () => {
    const { client, commands, store } = makeFakeS3();

    // New server A creates room and compacts under life L.
    const mgrA = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1 });
    const roomA = await mgrA.getOrCreate('empty-o');
    roomA.doc.getMap<string>('m').set('a1', 'from-A');
    await new Promise((r) => setTimeout(r, 20));
    expect(store.get('empty-o.snap')?.metadata['snap-life']).toBeTruthy();

    // New server C loads life L and appends edit f.
    const mgrC = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1000 });
    const roomC = await mgrC.getOrCreate('empty-o');
    roomC.doc.getMap<string>('m').set('f', 'from-C');
    await new Promise((r) => setTimeout(r, 20));

    // Old server O (which had opened the room while empty) closes: writes unlabelled [0, 0] and deletes every log key.
    const emptyBuf = Buffer.from(Y.encodeStateAsUpdate(new Y.Doc()));
    expect(emptyBuf.byteLength).toBe(2);
    store.set('empty-o.snap', { body: emptyBuf, metadata: {}, etag: makeEtag(emptyBuf) });
    for (const k of Array.from(store.keys())) {
      if (k.startsWith('empty-o.log/')) store.delete(k);
    }

    // New server A closes: sees unlabelled [0, 0], writes a new life M marked adopted.
    await mgrA.unloadAll();
    expect(store.get('empty-o.snap')?.metadata['snap-adopted']).toBe('1');

    // New server C closes: sees L vs adopted M -> merges instead of RoomReplacedError, keeping edit f.
    await mgrC.unloadAll();

    const verify = new Y.Doc();
    const loaded = await new S3Persistence({ client, commands, bucket: 'b' }).load('empty-o');
    expect(loaded).not.toBeNull();
    Y.applyUpdate(verify, loaded!);
    expect(verify.getMap<string>('m').toJSON()).toEqual({ a1: 'from-A', f: 'from-C' });
  });

  it('drop works cleanly when store rejects or ignores IfMatch on DeleteObject (#15282)', async () => {
    for (const mode of ['reject-delete-ifmatch', 'ignore-delete-ifmatch'] as const) {
      const { client: base, commands } = makeFakeS3();
      const client: S3LikeClient = {
        async send(command) {
          if (command instanceof commands.DeleteObjectCommand) {
            const input = (command as { input: { Key: string; IfMatch?: string } }).input;
            if (mode === 'reject-delete-ifmatch' && input.IfMatch !== undefined) {
              throw { name: 'NotImplemented', $metadata: { httpStatusCode: 501 } };
            }
            if (mode === 'ignore-delete-ifmatch') {
              return base.send(new commands.DeleteObjectCommand({ Bucket: 'b', Key: input.Key }));
            }
          }
          return base.send(command);
        },
      };
      const p = new S3Persistence({ client, commands, bucket: 'b' });
      const [s0, log1] = makeFrames([1, 2]);
      await p.compact('room', s0);
      await p.append('room', log1);

      const newcomer = new S3Persistence({ client, commands, bucket: 'b' });
      const [freshSnap] = makeFrames([99]);
      let created = false;
      const racingClient: S3LikeClient = {
        async send(command) {
          if (
            !created &&
            command instanceof commands.DeleteObjectCommand &&
            (command as { input: { Key: string } }).input.Key.includes('.log/')
          ) {
            created = true;
            await newcomer.compact('room', freshSnap);
          }
          return client.send(command);
        },
      };
      await new S3Persistence({ client: racingClient, commands, bucket: 'b' }).drop('room');
      expect(created).toBe(true);
      expect(replay(await p.load('room'))).toEqual([99]);

      // Plain drop without concurrent recreate also succeeds and loads as null.
      await p.drop('room');
      expect(await p.load('room')).toBeNull();
    }
  });

  it('handles lost-reply SDK retry (412) on drop marker PUT without deleting its own manifest (#15282)', async () => {
    const { client: base, commands, store } = makeFakeS3();
    const setup = new S3Persistence({ client: base, commands, bucket: 'b' });
    const [s0, l1, l2] = makeFrames([1, 2, 3]);
    await setup.compact('room', s0);
    await setup.append('room', l1);
    await setup.append('room', l2);

    let simulatedLostReply = false;
    const client: S3LikeClient = {
      async send(command) {
        const res = await base.send(command);
        if (
          !simulatedLostReply &&
          command instanceof commands.PutObjectCommand &&
          (command as { input: { Key: string } }).input.Key === 'room.snap'
        ) {
          simulatedLostReply = true;
          // Marker PUT already succeeded in S3; simulate SDK retry hitting 412.
          throw { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } };
        }
        return res;
      },
    };
    await new S3Persistence({ client, commands, bucket: 'b' }).drop('room');
    expect(simulatedLostReply).toBe(true);
    expect(Array.from(store.keys()).filter((k) => k.startsWith('room.log/') || k.startsWith('room.drop.'))).toEqual([]);
    expect(await new S3Persistence({ client: base, commands, bucket: 'b' }).load('room')).toBeNull();
  });

  it('refuses compact (RoomReplacedError) when expected is null and local keys overlap an active drop manifest (#15282)', async () => {
    const { client: base, commands } = makeFakeS3();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const pOld = new S3Persistence({ client: base, commands, bucket: 'b' });
      const mgrOld = new RoomManager({ persistence: pOld, compactEvery: 1000 });
      const room = await mgrOld.getOrCreate('uncompacted');
      room.doc.getMap<string>('m').set('old', 'do-not-resurrect');
      await new Promise((r) => setTimeout(r, 20));

      // Simulate a drop that wrote the manifest + marker and crashed before deleting logs.
      let markerWritten = false;
      const crashClient: S3LikeClient = {
        async send(command) {
          if (markerWritten) throw new Error('crash after marker');
          const res = await base.send(command);
          if (
            command instanceof commands.PutObjectCommand &&
            (command as { input: { Key: string } }).input.Key === 'uncompacted.snap'
          ) {
            markerWritten = true;
          }
          return res;
        },
      };
      await expect(new S3Persistence({ client: crashClient, commands, bucket: 'b' }).drop('uncompacted')).rejects.toThrow(
        'crash after marker',
      );

      // Closing the stale uncompacted room must throw RoomReplacedError and skip fallback append.
      await mgrOld.unloadAll();
      expect(await new S3Persistence({ client: base, commands, bucket: 'b' }).load('uncompacted')).toBeNull();

      // Same when the drop has already finished (manifest deleted, only tombstone remains).
      const pOld2 = new S3Persistence({ client: base, commands, bucket: 'b' });
      const mgrOld2 = new RoomManager({ persistence: pOld2, compactEvery: 1000 });
      const room2 = await mgrOld2.getOrCreate('uncompacted-finished');
      room2.doc.getMap<string>('m').set('old', 'do-not-resurrect-after-finish');
      await new Promise((r) => setTimeout(r, 20));
      await new S3Persistence({ client: base, commands, bucket: 'b' }).drop('uncompacted-finished');
      await mgrOld2.unloadAll();
      expect(await new S3Persistence({ client: base, commands, bucket: 'b' }).load('uncompacted-finished')).toBeNull();
    } finally {
      errSpy.mockRestore();
    }
  });

  it('works cleanly with a store that strips object Metadata (stripMetadata: true) (#15282)', async () => {
    const { client, commands } = makeFakeS3({ stripMetadata: true });
    const p = new S3Persistence({ client, commands, bucket: 'b' });
    const [f1, f2] = makeFrames([1, 2]);
    await p.append('room', f1);
    await p.compact('room', f1);
    await p.append('room', f2);
    await p.compact('room', mergeFrames([f1, f2]));
    expect(replay(await p.load('room'))).toEqual([1, 2]);
    await p.drop('room');
    expect(await p.load('room')).toBeNull();
  });

  it('later compactions on a server that merged remote edits do not erase those merged edits (#15282)', async () => {
    const { client, commands } = makeFakeS3();
    const seed = new S3Persistence({ client, commands, bucket: 'b' });
    const s0 = new Y.Doc();
    s0.getMap<string>('m').set('s0', 'init');
    await seed.compact('room', Y.encodeStateAsUpdate(s0));

    // Servers A and B both load S0.
    const mgrA = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1 });
    const mgrB = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1 });
    const roomA = await mgrA.getOrCreate('room');
    const roomB = await mgrB.getOrCreate('room');

    // B edits b1 and compacts (deleting b1's log key).
    roomB.doc.getMap<string>('m').set('b1', 'from-B');
    await mgrB.unloadAll();

    // A edits a1 -> periodic compaction #1 merges B's snapshot (roomA.doc still lacks b1).
    roomA.doc.getMap<string>('m').set('a1', 'from-A1');
    await new Promise((r) => setTimeout(r, 30));

    // A edits a2 -> periodic compaction #2 and final close must STILL keep b1.
    roomA.doc.getMap<string>('m').set('a2', 'from-A2');
    await new Promise((r) => setTimeout(r, 30));
    await mgrA.unloadAll();

    const verify = new Y.Doc();
    const loaded = await new S3Persistence({ client, commands, bucket: 'b' }).load('room');
    expect(loaded).not.toBeNull();
    Y.applyUpdate(verify, loaded!);
    expect(verify.getMap<string>('m').toJSON()).toEqual({
      s0: 'init',
      b1: 'from-B',
      a1: 'from-A1',
      a2: 'from-A2',
    });
  });

  it('stale server on an append-only room does not resurrect deleted content after drop and recreate (#15282)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { client, commands } = makeFakeS3();
      const seed = new S3Persistence({ client, commands, bucket: 'b' });
      const oldDoc = new Y.Doc();
      oldDoc.getMap<string>('m').set('old', 'deleted-append-only');
      await seed.append('room', Y.encodeStateAsUpdate(oldDoc));

      // Server A loads the append-only room (expected === null, hadLoadedSnap === true).
      const mgrA = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1000 });
      await mgrA.getOrCreate('room');

      // Another server drops the room, then a new room opens and compacts (replacing the tombstone).
      await seed.drop('room');
      const mgrNew1 = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1000 });
      const mgrNew2 = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1000 });
      const newRoom1 = await mgrNew1.getOrCreate('room');
      const newRoom2 = await mgrNew2.getOrCreate('room');
      newRoom1.doc.getMap<string>('m').set('fresh1', 'new-1');
      newRoom2.doc.getMap<string>('m').set('fresh2', 'new-2');
      await mgrNew1.unloadAll();
      // A second server that ALSO opened after the same drop still merges cleanly with newRoom1.
      await mgrNew2.unloadAll();

      // Stale server A closes: sees snap-after-drop -> RoomReplacedError -> skips fallback append.
      await mgrA.unloadAll();

      const verify = new Y.Doc();
      const loaded = await new S3Persistence({ client, commands, bucket: 'b' }).load('room');
      expect(loaded).not.toBeNull();
      Y.applyUpdate(verify, loaded!);
      expect(verify.getMap<string>('m').toJSON()).toEqual({ fresh1: 'new-1', fresh2: 'new-2' });
    } finally {
      errSpy.mockRestore();
    }
  });

  it('keeps drop manifests on non-conflict tombstone errors (swept on later drop) and sweeps orphaned manifests (#15282)', async () => {
    const { client: base, commands, store } = makeFakeS3();
    const setup = new S3Persistence({ client: base, commands, bucket: 'b' });
    const [s0, l1] = makeFrames([1, 2]);
    await setup.compact('room', s0);
    await setup.append('room', l1);

    // Case 1: SlowDown (503) on tombstone PUT keeps the manifest (an earlier retried
    // attempt may still commit late); a subsequent drop sweeps it cleanly.
    const throttleSnapClient: S3LikeClient = {
      async send(command) {
        if (
          command instanceof commands.PutObjectCommand &&
          (command as { input: { Key: string } }).input.Key === 'room.snap'
        ) {
          throw { name: 'SlowDown', $metadata: { httpStatusCode: 503 } };
        }
        return base.send(command);
      },
    };
    await expect(new S3Persistence({ client: throttleSnapClient, commands, bucket: 'b' }).drop('room')).rejects.toMatchObject({
      name: 'SlowDown',
    });
    expect(Array.from(store.keys()).filter((k) => k.startsWith('room.drop.'))).toHaveLength(1);

    // Case 2: hard crash right after manifest PUT leaves an orphan manifest; a subsequent drop sweeps both.
    const orphanKey = 'room.drop.0123456789abcdef0123456789abcdef';
    const orphanBody = Buffer.from(JSON.stringify({ keys: [] }), 'utf8');
    store.set(orphanKey, { body: orphanBody, metadata: {}, etag: makeEtag(orphanBody) });
    await new S3Persistence({ client: base, commands, bucket: 'b' }).drop('room');
    expect(Array.from(store.keys()).filter((k) => k.startsWith('room.drop.'))).toEqual([]);
    expect(await new S3Persistence({ client: base, commands, bucket: 'b' }).load('room')).toBeNull();
  });

  it('dropping room "site" does not sweep snapshots or logs of room "site.drop.zone2" (#15282)', async () => {
    const { client, commands, store } = makeFakeS3();
    const p = new S3Persistence({ client, commands, bucket: 'b' });
    const [siteSnap, siteLog] = makeFrames([1, 2]);
    const [zoneSnap, zoneLog] = makeFrames([10, 20]);

    await p.compact('site', siteSnap);
    await p.append('site', siteLog);
    await p.compact('site.drop.zone2', zoneSnap);
    await p.append('site.drop.zone2', zoneLog);

    await p.drop('site');
    // Second drop on already-empty "site" exercises the early-return orphan sweep path too.
    await p.drop('site');

    expect(await p.load('site')).toBeNull();
    expect(store.has('site.drop.zone2.snap')).toBe(true);
    expect(Array.from(store.keys()).some((k) => k.startsWith('site.drop.zone2.log/'))).toBe(true);
    expect(replay(await p.load('site.drop.zone2'))).toEqual([10, 20]);
  });

  it.each([
    ['timeout', new Error('ETIMEDOUT: socket timed out')],
    ['bare 503', { name: 'ServiceUnavailable', $metadata: { httpStatusCode: 503 } }],
  ] as const)(
    '%s on drop tombstone PUT keeps the manifest so a late-committing tombstone still deletes old logs (#15282)',
    async (_label, putErr) => {
      const { client: base, commands, store } = makeFakeS3();
      const setup = new S3Persistence({ client: base, commands, bucket: 'b' });
      const [s0, l1, l2] = makeFrames([1, 2, 3]);
      await setup.compact('room', s0);
      await setup.append('room', l1);
      await setup.append('room', l2);

      let delayedTombstoneCommand: unknown = null;
      const flakyClient: S3LikeClient = {
        async send(command) {
          if (
            command instanceof commands.PutObjectCommand &&
            (command as { input: { Key: string } }).input.Key === 'room.snap'
          ) {
            delayedTombstoneCommand = command;
            throw putErr;
          }
          return base.send(command);
        },
      };

      // Drop throws while checkSnap still sees the old snapshot; manifest must stay.
      await expect(new S3Persistence({ client: flakyClient, commands, bucket: 'b' }).drop('room')).rejects.toBe(putErr);
      expect(delayedTombstoneCommand).not.toBeNull();
      expect(Array.from(store.keys()).filter((k) => k.startsWith('room.drop.'))).toHaveLength(1);

      // Late-committing tombstone now lands in S3 after the client saw the error.
      await base.send(delayedTombstoneCommand);

      // Next load sees the tombstone, reads the still-present manifest, deletes old logs, and returns null.
      const loader = new S3Persistence({ client: base, commands, bucket: 'b' });
      expect(await loader.load('room')).toBeNull();
      expect(Array.from(store.keys()).filter((k) => k.startsWith('room.log/') || k.startsWith('room.drop.'))).toEqual([]);
    },
  );

  it('concurrent drops: holding drop A’s manifest LIST until drop B writes K’s manifest and stops after its tombstone still removes K (#15282)', async () => {
    const { client: base, commands, store } = makeFakeS3();
    const setup = new S3Persistence({ client: base, commands, bucket: 'b' });
    const [s0] = makeFrames([1]);
    await setup.compact('room', s0);
    await setup.drop('room');

    // Drop A starts while the room sits at a finished tombstone with 0 log keys.
    // Hold Drop A right before its manifest LIST while K is appended and Drop B
    // writes K's manifest + tombstone and then crashes right after its tombstone.
    let dropAReachedManifestList = false;
    const clientA: S3LikeClient = {
      async send(command) {
        if (
          !dropAReachedManifestList &&
          command instanceof commands.ListObjectsV2Command &&
          (command as { input: { Prefix?: string } }).input.Prefix === 'room.drop.'
        ) {
          dropAReachedManifestList = true;
          const [frameK] = makeFrames([42]);
          await new S3Persistence({ client: base, commands, bucket: 'b' }).append('room', frameK);

          let bTombstoneCommitted = false;
          const clientB: S3LikeClient = {
            async send(cmdB) {
              if (bTombstoneCommitted) throw new Error('drop B stopped right after tombstone');
              const res = await base.send(cmdB);
              if (
                cmdB instanceof commands.PutObjectCommand &&
                (cmdB as { input: { Key: string } }).input.Key === 'room.snap'
              ) {
                bTombstoneCommitted = true;
              }
              return res;
            },
          };
          await expect(new S3Persistence({ client: clientB, commands, bucket: 'b' }).drop('room')).rejects.toThrow(
            'drop B stopped right after tombstone',
          );
        }
        return base.send(command);
      },
    };

    await new S3Persistence({ client: clientA, commands, bucket: 'b' }).drop('room');
    expect(dropAReachedManifestList).toBe(true);
    expect(Array.from(store.keys()).filter((k) => k.startsWith('room.log/') || k.startsWith('room.drop.'))).toEqual([]);
    expect(await new S3Persistence({ client: base, commands, bucket: 'b' }).load('room')).toBeNull();
  });

  it('delayed stale drop after lists cannot clobber a newer drop’s tombstone/manifest via identical ETag (#15282)', async () => {
    const { client: base, commands, store } = makeFakeS3();
    const setup = new S3Persistence({ client: base, commands, bucket: 'b' });
    const [s0] = makeFrames([1]);
    await setup.compact('room', s0);
    await setup.drop('room');

    // Append L after the completed tombstone.
    const [frameL] = makeFrames([10]);
    await new S3Persistence({ client: base, commands, bucket: 'b' }).append('room', frameL);

    // Start Drop A: delay its tombstone PUT right after its lists + manifest PUT.
    let delayedOnce = false;
    const clientA: S3LikeClient = {
      async send(command) {
        if (
          !delayedOnce &&
          command instanceof commands.PutObjectCommand &&
          (command as { input: { Key: string } }).input.Key === 'room.snap'
        ) {
          delayedOnce = true;
          // While Drop A is delayed before its tombstone PUT, append K, then Drop B
          // commits a tombstone covering L+K and crashes before deleting L or K.
          const [frameK] = makeFrames([20]);
          await new S3Persistence({ client: base, commands, bucket: 'b' }).append('room', frameK);

          let bCommitted = false;
          const clientB: S3LikeClient = {
            async send(cmdB) {
              if (bCommitted) throw new Error('drop B crashed right after tombstone');
              const res = await base.send(cmdB);
              if (
                cmdB instanceof commands.PutObjectCommand &&
                (cmdB as { input: { Key: string } }).input.Key === 'room.snap'
              ) {
                bCommitted = true;
              }
              return res;
            },
          };
          await expect(new S3Persistence({ client: clientB, commands, bucket: 'b' }).drop('room')).rejects.toThrow(
            'drop B crashed right after tombstone',
          );
        }
        return base.send(command);
      },
    };

    // Drop A's stale PUT must hit 412 (distinct tombstone ETag), finish Drop B's
    // manifest (removing both L and K), and leave an empty room.
    await new S3Persistence({ client: clientA, commands, bucket: 'b' }).drop('room');
    expect(delayedOnce).toBe(true);
    expect(Array.from(store.keys()).filter((k) => k.startsWith('room.log/') || k.startsWith('room.drop.'))).toEqual([]);
    expect(await new S3Persistence({ client: base, commands, bucket: 'b' }).load('room')).toBeNull();
  });

  it.each(['completed', 'crashed', 'recreated-compacted'] as const)(
    'delayed stale drop hitting 412 after Drop B (%s) does not re-list or delete post-drop edit N (#15282)',
    async (mode) => {
      const { client: base, commands, store } = makeFakeS3();
      const setup = new S3Persistence({ client: base, commands, bucket: 'b' });
      const [s0] = makeFrames([1]);
      await setup.compact('room', s0);
      await setup.drop('room');

      // Append L before Drop A starts.
      const [frameL] = makeFrames([10]);
      await new S3Persistence({ client: base, commands, bucket: 'b' }).append('room', frameL);

      // Hold Drop A right before its tombstone PUT (after listing L + writing manifest_A).
      let delayedOnce = false;
      const clientA: S3LikeClient = {
        async send(command) {
          if (
            !delayedOnce &&
            command instanceof commands.PutObjectCommand &&
            (command as { input: { Key: string } }).input.Key === 'room.snap'
          ) {
            delayedOnce = true;
            const [frameK] = makeFrames([20]);
            await new S3Persistence({ client: base, commands, bucket: 'b' }).append('room', frameK);

            if (mode === 'crashed') {
              let bCommitted = false;
              const clientB: S3LikeClient = {
                async send(cmdB) {
                  if (bCommitted) throw new Error('drop B crashed after tombstone');
                  const res = await base.send(cmdB);
                  if (
                    cmdB instanceof commands.PutObjectCommand &&
                    (cmdB as { input: { Key: string } }).input.Key === 'room.snap'
                  ) {
                    bCommitted = true;
                  }
                  return res;
                },
              };
              await expect(new S3Persistence({ client: clientB, commands, bucket: 'b' }).drop('room')).rejects.toThrow(
                'drop B crashed after tombstone',
              );
            } else {
              await new S3Persistence({ client: base, commands, bucket: 'b' }).drop('room');
            }

            // Append independent post-drop edit N (or compact N into a recreated room) after Drop B's tombstone.
            const [frameN] = makeFrames([99]);
            const postDrop = new S3Persistence({ client: base, commands, bucket: 'b' });
            if (mode === 'recreated-compacted') {
              await postDrop.load('room');
              await postDrop.compact('room', frameN);
            } else {
              await postDrop.append('room', frameN);
            }
          }
          return base.send(command);
        },
      };

      await new S3Persistence({ client: clientA, commands, bucket: 'b' }).drop('room');
      expect(delayedOnce).toBe(true);
      expect(Array.from(store.keys()).filter((k) => k.startsWith('room.drop.'))).toEqual([]);
      expect(replay(await new S3Persistence({ client: base, commands, bucket: 'b' }).load('room'))).toEqual([99]);
    },
  );

  it.each(['crashed', 'completed'] as const)(
    'drop A delayed BEFORE its log LIST while drop B (%s) drops K and N is appended after B’s marker preserves ONLY N and sweeps prior orphans (#15282)',
    async (mode) => {
      const { client: base, commands, store } = makeFakeS3();
      const setup = new S3Persistence({ client: base, commands, bucket: 'b' });
      const [s0] = makeFrames([1]);
      await setup.compact('room', s0);
      await setup.drop('room');

      // Seed a pre-existing orphan manifest from an earlier failed drop.
      const priorOrphan = 'room.drop.abcdef0123456789abcdef0123456789';
      const orphanBody = Buffer.from(JSON.stringify({ keys: [] }), 'utf8');
      store.set(priorOrphan, { body: orphanBody, metadata: {}, etag: makeEtag(orphanBody) });

      // Delay Drop A right BEFORE its log LIST (after it already read pre-snap manifests + beforeSnap).
      let delayedBeforeLogList = false;
      const clientA: S3LikeClient = {
        async send(command) {
          if (
            !delayedBeforeLogList &&
            command instanceof commands.ListObjectsV2Command &&
            (command as { input: { Prefix?: string } }).input.Prefix === 'room.log/'
          ) {
            delayedBeforeLogList = true;
            const [frameK] = makeFrames([20]);
            await new S3Persistence({ client: base, commands, bucket: 'b' }).append('room', frameK);

            if (mode === 'crashed') {
              let bCommitted = false;
              const clientB: S3LikeClient = {
                async send(cmdB) {
                  if (bCommitted) throw new Error('drop B crashed right after marker');
                  const res = await base.send(cmdB);
                  if (
                    cmdB instanceof commands.PutObjectCommand &&
                    (cmdB as { input: { Key: string } }).input.Key === 'room.snap'
                  ) {
                    bCommitted = true;
                  }
                  return res;
                },
              };
              await expect(new S3Persistence({ client: clientB, commands, bucket: 'b' }).drop('room')).rejects.toThrow(
                'drop B crashed right after marker',
              );
            } else {
              await new S3Persistence({ client: base, commands, bucket: 'b' }).drop('room');
            }

            // Append independent post-drop edit N AFTER Drop B's marker, BEFORE releasing Drop A's log LIST.
            const [frameN] = makeFrames([99]);
            await new S3Persistence({ client: base, commands, bucket: 'b' }).append('room', frameN);
          }
          return base.send(command);
        },
      };

      await new S3Persistence({ client: clientA, commands, bucket: 'b' }).drop('room');
      expect(delayedBeforeLogList).toBe(true);
      expect(store.has(priorOrphan)).toBe(false);
      expect(Array.from(store.keys()).filter((k) => k.startsWith('room.drop.'))).toEqual([]);
      expect(replay(await new S3Persistence({ client: base, commands, bucket: 'b' }).load('room'))).toEqual([99]);
    },
  );

  it('stale server on a legacy unlabelled snapshot does not resurrect deleted content after drop and recreate (#15282)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { client, commands, store } = makeFakeS3();
      const legacyDoc = new Y.Doc();
      legacyDoc.getMap<string>('m').set('legacyOld', 'must-not-resurrect');
      const legacyBuf = Buffer.from(Y.encodeStateAsUpdate(legacyDoc));
      store.set('room.snap', { body: legacyBuf, metadata: {}, etag: makeEtag(legacyBuf) });

      // Server A loads the unlabelled legacy snapshot (expected !== null, life === undefined, !dropped).
      const mgrA = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1000 });
      await mgrA.getOrCreate('room');

      // Another server drops the room, then a fresh room opens and compacts (unadopted snap-after-drop).
      await new S3Persistence({ client, commands, bucket: 'b' }).drop('room');
      const mgrNew = new RoomManager({ persistence: new S3Persistence({ client, commands, bucket: 'b' }), compactEvery: 1000 });
      const newRoom = await mgrNew.getOrCreate('room');
      newRoom.doc.getMap<string>('m').set('fresh', 'recreated-room');
      await mgrNew.unloadAll();
      expect(store.get('room.snap')?.metadata['snap-after-drop']).toBeTruthy();
      expect(store.get('room.snap')?.metadata['snap-adopted']).toBeUndefined();

      // Stale server A closes: must throw RoomReplacedError and skip fallback append.
      await mgrA.unloadAll();

      const verify = new Y.Doc();
      const loaded = await new S3Persistence({ client, commands, bucket: 'b' }).load('room');
      expect(loaded).not.toBeNull();
      Y.applyUpdate(verify, loaded!);
      expect(verify.getMap<string>('m').toJSON()).toEqual({ fresh: 'recreated-room' });
    } finally {
      errSpy.mockRestore();
    }
  });

  it.each(['crashed', 'completed'] as const)(
    'concurrent drops: holding drop A’s manifest LIST while drop B (%s) drops K and N is appended after B’s marker removes K and preserves ONLY N (#15282)',
    async (mode) => {
      const { client: base, commands, store } = makeFakeS3();
      const setup = new S3Persistence({ client: base, commands, bucket: 'b' });
      const [s0] = makeFrames([1]);
      await setup.compact('room', s0);
      await setup.drop('room');

      let dropAReachedManifestList = false;
      const clientA: S3LikeClient = {
        async send(command) {
          if (
            !dropAReachedManifestList &&
            command instanceof commands.ListObjectsV2Command &&
            (command as { input: { Prefix?: string } }).input.Prefix === 'room.drop.'
          ) {
            dropAReachedManifestList = true;
            const [frameK] = makeFrames([42]);
            await new S3Persistence({ client: base, commands, bucket: 'b' }).append('room', frameK);

            if (mode === 'crashed') {
              let bTombstoneCommitted = false;
              const clientB: S3LikeClient = {
                async send(cmdB) {
                  if (bTombstoneCommitted) throw new Error('drop B stopped right after tombstone');
                  const res = await base.send(cmdB);
                  if (
                    cmdB instanceof commands.PutObjectCommand &&
                    (cmdB as { input: { Key: string } }).input.Key === 'room.snap'
                  ) {
                    bTombstoneCommitted = true;
                  }
                  return res;
                },
              };
              await expect(new S3Persistence({ client: clientB, commands, bucket: 'b' }).drop('room')).rejects.toThrow(
                'drop B stopped right after tombstone',
              );
            } else {
              await new S3Persistence({ client: base, commands, bucket: 'b' }).drop('room');
            }

            // Append independent post-drop edit N AFTER Drop B's tombstone, BEFORE releasing Drop A's manifest LIST.
            const [frameN] = makeFrames([99]);
            await new S3Persistence({ client: base, commands, bucket: 'b' }).append('room', frameN);
          }
          return base.send(command);
        },
      };

      await new S3Persistence({ client: clientA, commands, bucket: 'b' }).drop('room');
      expect(dropAReachedManifestList).toBe(true);
      expect(Array.from(store.keys()).filter((k) => k.startsWith('room.drop.'))).toEqual([]);
      expect(replay(await new S3Persistence({ client: base, commands, bucket: 'b' }).load('room'))).toEqual([99]);
    },
  );

  it.each(['labelled', 'legacy-unlabelled'] as const)(
    'delayed drop A on an identical live empty [0, 0] snapshot (%s) across drop + recreate + compact([0, 0]) + append(N) hits 412 and preserves recreated room (#15282)',
    async (seedMode) => {
      const { client: base, commands, store } = makeFakeS3();
      const emptyUpdate = Y.encodeStateAsUpdate(new Y.Doc());
      if (seedMode === 'labelled') {
        await new S3Persistence({ client: base, commands, bucket: 'b' }).compact('room', emptyUpdate);
      } else {
        const legacyBuf = Buffer.from(emptyUpdate);
        store.set('room.snap', { body: legacyBuf, metadata: {}, etag: makeEtag(legacyBuf) });
      }
      const initialEtag = store.get('room.snap')?.etag;

      // Delay Drop A right before its log LIST (after it already bound initialSnap + beforeSnap).
      let delayedBeforeLogList = false;
      let recreatedSnapLife: string | undefined;
      let recreatedEtag: string | undefined;
      const clientA: S3LikeClient = {
        async send(command) {
          if (
            !delayedBeforeLogList &&
            command instanceof commands.ListObjectsV2Command &&
            (command as { input: { Prefix?: string } }).input.Prefix === 'room.log/'
          ) {
            delayedBeforeLogList = true;
            await new S3Persistence({ client: base, commands, bucket: 'b' }).drop('room');

            // Recreate room and compact an identical empty [0, 0] Yjs update, then append N.
            const recreated = new S3Persistence({ client: base, commands, bucket: 'b' });
            expect(await recreated.load('room')).toBeNull();
            await recreated.compact('room', emptyUpdate);
            const recreatedSnap = store.get('room.snap');
            recreatedSnapLife = recreatedSnap?.metadata['snap-life'];
            recreatedEtag = recreatedSnap?.etag;
            // Old servers pass raw wrapped `.snap` bytes straight to Yjs; verify Yjs accepts the trailer.
            const legacyReaderDoc = new Y.Doc();
            Y.applyUpdate(legacyReaderDoc, recreatedSnap!.body);
            expect(Y.encodeStateAsUpdate(legacyReaderDoc)).toEqual(emptyUpdate);

            const [frameN] = makeFrames([99]);
            await recreated.append('room', frameN);
          }
          return base.send(command);
        },
      };

      await new S3Persistence({ client: clientA, commands, bucket: 'b' }).drop('room');
      expect(delayedBeforeLogList).toBe(true);
      expect(replay(await new S3Persistence({ client: base, commands, bucket: 'b' }).load('room'))).toEqual([99]);
      expect(recreatedEtag).not.toBe(initialEtag);
      expect(store.get('room.snap')?.metadata['snap-life']).toBe(recreatedSnapLife);
      expect(store.get('room.snap')?.etag).toBe(recreatedEtag);
      expect(Array.from(store.keys()).filter((k) => k.startsWith('room.drop.'))).toEqual([]);
    },
  );

  it.each(['labelled', 'legacy-unlabelled'] as const)(
    'stale compact on an identical live empty [0, 0] snapshot (%s) across drop + recreate + compact([0, 0]) + append(N) hits 412 and throws RoomReplacedError (#15282)',
    async (seedMode) => {
      const { client: base, commands, store } = makeFakeS3();
      const emptyUpdate = Y.encodeStateAsUpdate(new Y.Doc());
      if (seedMode === 'labelled') {
        await new S3Persistence({ client: base, commands, bucket: 'b' }).compact('room', emptyUpdate);
      } else {
        const legacyBuf = Buffer.from(emptyUpdate);
        store.set('room.snap', { body: legacyBuf, metadata: {}, etag: makeEtag(legacyBuf) });
      }

      // Server A loads the initial live empty snapshot, then pauses right before its `.snap` PUT.
      let delayedBeforePut = false;
      let recreatedEtag: string | undefined;
      const clientA: S3LikeClient = {
        async send(command) {
          if (
            !delayedBeforePut &&
            command instanceof commands.PutObjectCommand &&
            (command as { input: { Key: string } }).input.Key === 'room.snap'
          ) {
            delayedBeforePut = true;
            await new S3Persistence({ client: base, commands, bucket: 'b' }).drop('room');

            const recreated = new S3Persistence({ client: base, commands, bucket: 'b' });
            expect(await recreated.load('room')).toBeNull();
            await recreated.compact('room', emptyUpdate);
            recreatedEtag = store.get('room.snap')?.etag;
            const [frameN] = makeFrames([99]);
            await recreated.append('room', frameN);
          }
          return base.send(command);
        },
      };

      const serverA = new S3Persistence({ client: clientA, commands, bucket: 'b' });
      await serverA.load('room');
      const [staleEdit] = makeFrames([77]);
      await expect(serverA.compact('room', staleEdit)).rejects.toThrow(/deleted and recreated/i);
      expect(delayedBeforePut).toBe(true);
      expect(store.get('room.snap')?.etag).toBe(recreatedEtag);
      expect(replay(await new S3Persistence({ client: base, commands, bucket: 'b' }).load('room'))).toEqual([99]);
    },
  );

  it('does not strip 32 bytes from an unwrapped legacy snapshot (>32 B) ending in the 16-byte footer when metadata is absent or snap-gen mismatches (#15282)', async () => {
    const { client, commands, store } = makeFakeS3();
    const doc = new Y.Doc();
    doc.getMap<string>('m').set('wall', 'nonempty-payload-longer-than-thirty-two-bytes');
    doc.getArray<number>('a').push([1, 2, 3, 4, 5]);
    const rawUpdate = Y.encodeStateAsUpdate(doc);
    expect(rawUpdate.byteLength).toBeGreaterThan(32);

    const footer16 = Uint8Array.from([
      0, 0x69, 0x66, 0x63, 0x2d, 0x6c, 0x69, 0x74, 0x65, 0x2d, 0x67, 0x65, 0x6e, 0x3a, 0x76, 0x31,
    ]);
    const legacyWithFooter = Buffer.concat([Buffer.from(rawUpdate), Buffer.from(footer16)]);

    // 1. Absent metadata (legacy unwrapped file whose last 16 bytes match the footer).
    store.set('absent-meta.snap', { body: legacyWithFooter, metadata: {}, etag: makeEtag(legacyWithFooter) });
    const loadedAbsent = await new S3Persistence({ client, commands, bucket: 'b' }).load('absent-meta');
    expect(loadedAbsent).not.toBeNull();
    expect(loadedAbsent!.byteLength).toBe(legacyWithFooter.byteLength);
    const verifyAbsent = new Y.Doc();
    Y.applyUpdate(verifyAbsent, loadedAbsent!);
    expect(verifyAbsent.getMap<string>('m').toJSON()).toEqual({
      wall: 'nonempty-payload-longer-than-thirty-two-bytes',
    });
    expect(verifyAbsent.getArray<number>('a').toArray()).toEqual([1, 2, 3, 4, 5]);

    // 2. Mismatched snap-gen metadata: must preserve bytes untouched rather than slicing.
    store.set('mismatch-gen.snap', {
      body: legacyWithFooter,
      metadata: { 'snap-gen': 'ffffffffffffffffffffffffffffffff' },
      etag: makeEtag(legacyWithFooter),
    });
    const loadedMismatch = await new S3Persistence({ client, commands, bucket: 'b' }).load('mismatch-gen');
    expect(loadedMismatch).not.toBeNull();
    expect(loadedMismatch!.byteLength).toBe(legacyWithFooter.byteLength);
    const verifyMismatch = new Y.Doc();
    Y.applyUpdate(verifyMismatch, loadedMismatch!);
    expect(verifyMismatch.getMap<string>('m').toJSON()).toEqual({
      wall: 'nonempty-payload-longer-than-thirty-two-bytes',
    });
    expect(verifyMismatch.getArray<number>('a').toArray()).toEqual([1, 2, 3, 4, 5]);
  });

  it('preserves wrapped live snapshot bytes under stripMetadata: true and supports mid-footer truncation and old-server rollback compaction (#15282)', async () => {
    // 1. stripMetadata: true with a nonempty >32B edit: load + merge + re-compact stay intact.
    const { client: strippedClient, commands: strippedCmds, store: strippedStore } = makeFakeS3({ stripMetadata: true });
    const pStripped = new S3Persistence({ client: strippedClient, commands: strippedCmds, bucket: 'b' });
    const doc1 = new Y.Doc();
    doc1.getMap<string>('m').set('title', 'nonempty-stripped-metadata-room-state');
    const state1 = Y.encodeStateAsUpdate(doc1);
    expect(state1.byteLength).toBeGreaterThan(32);
    await pStripped.compact('room', state1);

    const loaded1 = await new S3Persistence({ client: strippedClient, commands: strippedCmds, bucket: 'b' }).load('room');
    expect(loaded1).not.toBeNull();
    expect(loaded1!.byteLength).toBe(state1.byteLength + 32);
    const verify1 = new Y.Doc();
    Y.applyUpdate(verify1, loaded1!);
    expect(verify1.getMap<string>('m').toJSON()).toEqual({ title: 'nonempty-stripped-metadata-room-state' });

    // Append another edit, load, and re-compact on stripMetadata: true.
    const doc2 = new Y.Doc();
    Y.applyUpdate(doc2, loaded1!);
    const delta = await new Promise<Uint8Array>((resolve) => {
      doc2.once('update', (u: Uint8Array) => resolve(u));
      doc2.getMap<string>('m').set('second', 'preserved');
    });
    await pStripped.append('room', delta);
    const loaded2 = await new S3Persistence({ client: strippedClient, commands: strippedCmds, bucket: 'b' }).load('room');
    expect(loaded2).not.toBeNull();
    const verify2 = new Y.Doc();
    Y.applyUpdate(verify2, loaded2!);
    expect(verify2.getMap<string>('m').toJSON()).toEqual({
      title: 'nonempty-stripped-metadata-room-state',
      second: 'preserved',
    });

    // 2. Snapshot cut off inside the 32B trailer still decodes the exact full room;
    //    snapshot cut off inside the Yjs payload throws on decode.
    const fullWrapped = strippedStore.get('room.snap')!.body;
    for (const cut of [1, 16, 31]) {
      const trunc = Buffer.from(fullWrapped.subarray(0, fullWrapped.byteLength - cut));
      strippedStore.set('trunc-trailer.snap', { body: trunc, metadata: {}, etag: makeEtag(trunc) });
      const loadedTrunc = await new S3Persistence({ client: strippedClient, commands: strippedCmds, bucket: 'b' }).load(
        'trunc-trailer',
      );
      const v = new Y.Doc();
      Y.applyUpdate(v, loadedTrunc!);
      expect(v.getMap<string>('m').toJSON()).toEqual({ title: 'nonempty-stripped-metadata-room-state' });
    }
    const truncPayload = Buffer.from(state1.subarray(0, state1.byteLength - 5));
    strippedStore.set('trunc-payload.snap', { body: truncPayload, metadata: {}, etag: makeEtag(truncPayload) });
    const loadedBad = await new S3Persistence({ client: strippedClient, commands: strippedCmds, bucket: 'b' }).load(
      'trunc-payload',
    );
    expect(() => Y.applyUpdate(new Y.Doc(), loadedBad!)).toThrow();

    // 3. Old server reads wrapped snapshot, adds an edit, compacts raw Yjs bytes without footer/metadata,
    //    and a new server reads it with all edits preserved.
    const oldDoc = new Y.Doc();
    Y.applyUpdate(oldDoc, fullWrapped);
    oldDoc.getMap<string>('m').set('fromOldServer', 'ok');
    const oldCompacted = Buffer.from(Y.encodeStateAsUpdate(oldDoc));
    const { client, commands, store } = makeFakeS3();
    store.set('rollback.snap', { body: oldCompacted, metadata: {}, etag: makeEtag(oldCompacted) });
    const reloaded = await new S3Persistence({ client, commands, bucket: 'b' }).load('rollback');
    const verifyRollback = new Y.Doc();
    Y.applyUpdate(verifyRollback, reloaded!);
    expect(verifyRollback.getMap<string>('m').toJSON()).toEqual({
      title: 'nonempty-stripped-metadata-room-state',
      fromOldServer: 'ok',
    });
  });
});

function mergeFrames(frames: Uint8Array[]): Uint8Array {
  return Y.mergeUpdates(frames);
}
