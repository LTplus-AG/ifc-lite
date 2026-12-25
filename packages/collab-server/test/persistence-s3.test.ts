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
    expect(snap?.body.byteLength).toBe(2);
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
});

function mergeFrames(frames: Uint8Array[]): Uint8Array {
  return Y.mergeUpdates(frames);
}
