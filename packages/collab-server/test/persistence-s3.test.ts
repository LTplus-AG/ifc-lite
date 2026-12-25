/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  S3Persistence,
  type S3Commands,
  type S3LikeClient,
} from '../src/persistence-s3.js';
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

/**
 * Tiny in-memory shim that satisfies the S3LikeClient + S3Commands
 * contract. The real AWS SDK fits the same shape; this test shows
 * exactly which surface the persistence layer touches.
 */
function makeFakeS3() {
  const store = new Map<string, Buffer>();

  class PutObjectCommand {
    constructor(public input: { Bucket: string; Key: string; Body: Buffer | Uint8Array }) {}
  }
  class GetObjectCommand {
    constructor(public input: { Bucket: string; Key: string }) {}
  }
  class DeleteObjectCommand {
    constructor(public input: { Bucket: string; Key: string }) {}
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
        const { Key, Body } = command.input;
        store.set(Key, Body instanceof Buffer ? Body : Buffer.from(Body));
        return {};
      }
      if (command instanceof GetObjectCommand) {
        const buf = store.get(command.input.Key);
        if (!buf) throw { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } };
        return {
          Body: { transformToByteArray: async () => new Uint8Array(buf) },
        };
      }
      if (command instanceof DeleteObjectCommand) {
        store.delete(command.input.Key);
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

  it('drop removes everything for the room', async () => {
    const { client, commands, store } = makeFakeS3();
    const p = new S3Persistence({ client, commands, bucket: 'b', prefix: 'col/' });
    await p.append('room', new Uint8Array([1]));
    await p.compact('room', new Uint8Array([1, 1]));
    await p.append('room', new Uint8Array([2]));
    await p.drop('room');
    const remaining = Array.from(store.keys()).filter((k) => k.includes('room'));
    expect(remaining).toEqual([]);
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

  it('load skips log objects removed concurrently (NoSuchKey) while keeping remaining frames', async () => {
    const { client: baseClient, commands, store } = makeFakeS3();
    const p = new S3Persistence({ client: baseClient, commands, bucket: 'b' });
    // Use an independent Y.Doc (client) per frame so later frames do not depend
    // on frame 2's clock and we can verify frames after the 404 actually survive.
    for (let i = 0; i < 5; i++) {
      const d = new Y.Doc();
      d.getMap<number>('m').set(`k${i}`, i);
      await p.append('room', Y.encodeStateAsUpdate(d));
      d.destroy();
    }

    const logKeys = Array.from(store.keys()).filter((k) => k.startsWith('room.log/')).sort();
    const vanishedKey = logKeys[2];
    const client: S3LikeClient = {
      async send(command) {
        if (
          command instanceof commands.GetObjectCommand &&
          (command as { input: { Key: string } }).input.Key === vanishedKey
        ) {
          throw { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } };
        }
        return baseClient.send(command);
      },
    };
    const p2 = new S3Persistence({ client, commands, bucket: 'b' });
    // Frame 2 (k2) disappeared during load; frames before AND after it still load.
    const doc = new Y.Doc();
    const loaded = await p2.load('room');
    expect(loaded).not.toBeNull();
    Y.applyUpdate(doc, loaded!);
    expect(doc.getMap<number>('m').toJSON()).toEqual({ k0: 0, k1: 1, k3: 3, k4: 4 });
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

  // With 5 frames in pages of 3: the snapshot, two list pages, then the frames.
  // Before request 2 it can still lose updates, because the snapshot is already read.
  it.each([1, 3, 4, 6, 8])('loses nothing when another server compacts the room just before request %i of a load', async (nth) => {
    const { client: base, commands, store } = makeFakeS3();
    const other = new S3Persistence({ client: base, commands, bucket: 'b' });
    const frames = makeFrames([1, 2, 3, 4, 5, 6]);
    await other.compact('room', frames[0]);
    for (const frame of frames.slice(1)) await other.append('room', frame);
    let requests = 0;
    const client: S3LikeClient = {
      async send(command) {
        if (++requests === nth) await other.compact('room', Y.mergeUpdates(frames));
        return base.send(command);
      },
    };
    const loaded = await new S3Persistence({ client, commands, bucket: 'b' }).load('room');
    expect([...store.keys()]).toEqual(['room.snap']);
    expect(replay(loaded)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('keeps what only the first snapshot holds when another server compacts without having seen it', async () => {
    const { client: base, commands } = makeFakeS3();
    const other = new S3Persistence({ client: base, commands, bucket: 'b' });
    const [only] = makeFrames([1]);
    const [logged, later] = makeFrames([2, 3]);
    await other.compact('room', only);
    await other.append('room', logged);
    let requests = 0;
    const client: S3LikeClient = {
      async send(command) {
        // Request 3 asks for the logged update, after the snapshot and the list.
        if (++requests === 3) await other.compact('room', Y.mergeUpdates([logged, later]));
        return base.send(command);
      },
    };
    const loaded = await new S3Persistence({ client, commands, bucket: 'b' }).load('room');
    expect(replay(loaded).sort()).toEqual([1, 2, 3]);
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
    let lists = 0;
    const client: S3LikeClient = {
      async send(command) {
        if (command instanceof commands.ListObjectsV2Command && ++lists === 1) {
          // A retry of this list would find the new update and delete it.
          await writer.append('room', second);
          throw { name: 'SlowDown', $metadata: { httpStatusCode: 503 } };
        }
        return base.send(command);
      },
    };
    const p = new S3Persistence({ client, commands, bucket: 'b' });
    await expect(p.compact('room', first)).rejects.toMatchObject({ name: 'SlowDown' });
    expect(replay(await p.load('room'))).toEqual([1, 2]);
    lists = 0;
    await expect(p.load('room')).rejects.toMatchObject({ name: 'SlowDown' });
  });
});
