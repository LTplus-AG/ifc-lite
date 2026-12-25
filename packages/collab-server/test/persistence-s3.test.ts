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

  it('load fetches log frames with at most 16 requests at once, keeps order, and reads snap before list', async () => {
    const { client: baseClient, commands } = makeFakeS3();
    const order: string[] = [];
    let getInFlight = 0;
    let peakGetInFlight = 0;
    let totalGets = 0;
    let delayMs = 0;

    const client: S3LikeClient = {
      async send(command) {
        if (command instanceof commands.GetObjectCommand) {
          const key = (command as { input: { Key: string } }).input.Key;
          if (delayMs > 0) {
            order.push(key.endsWith('.snap') ? 'get:snap' : 'get:log');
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
          order.push('list');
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
    // Safety order: snapshot GET must finish before listing log keys.
    expect(order[0]).toBe('get:snap');
    expect(order[1]).toBe('list');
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

  /** A store with one snapshot-less room per count, and a client that holds every log GET until `open()`. */
  async function heldRooms(counts: number[]) {
    const { client: base, commands } = makeFakeS3();
    const writer = new S3Persistence({ client: base, commands, bucket: 'b' });
    for (const [room, count] of counts.entries()) {
      for (const f of makeFrames(Array.from({ length: count }, (_, i) => i))) await writer.append(`r${room}`, f);
    }
    let openNow = 0;
    let peak = 0;
    const started = new Map<string, number>();
    let hold: Promise<void> | null = null;
    let open = () => {};
    const client: S3LikeClient = {
      async send(command, options) {
        const key = command instanceof commands.GetObjectCommand
          ? (command as { input: { Key: string } }).input.Key : '';
        if (!key.endsWith('.bin')) return base.send(command);
        const room = key.split('.log/')[0];
        started.set(room, (started.get(room) ?? 0) + 1);
        peak = Math.max(peak, ++openNow);
        try {
          if (failFirst && started.get(room) === 1) throw new Error('ECONNRESET');
          await new Promise<void>((resolve, reject) => {
            void hold!.then(resolve);
            if (!ignoresAbort) options?.abortSignal?.addEventListener('abort', () => reject(new Error('AbortError')));
          });
          return await base.send(command);
        } finally {
          openNow--;
        }
      },
    };
    let failFirst = false;
    let ignoresAbort = false;
    hold = new Promise((resolve) => { open = resolve; });
    return {
      persistence: new S3Persistence({ client, commands, bucket: 'b' }),
      started,
      open: () => open(),
      openNow: () => openNow,
      peak: () => peak,
      fail: (options: { ignoresAbort: boolean }) => { failFirst = true; ignoresAbort = options.ignoresAbort; },
    };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('gives every opening room a request of its own, however busy a large room is', async () => {
    const s3 = await heldRooms([60, ...Array.from({ length: 20 }, () => 3)]);
    const large = s3.persistence.load('r0');
    await settle();
    expect(s3.openNow()).toBe(16);
    const small = Array.from({ length: 20 }, (_, i) => s3.persistence.load(`r${i + 1}`));
    await settle();
    expect([...s3.started.values()]).toEqual([16, ...Array.from({ length: 20 }, () => 1)]);
    s3.open();
    expect((await Promise.all(small)).map((state) => replay(state))).toEqual(small.map(() => [0, 1, 2]));
    expect(replay(await large)).toHaveLength(60);
  });

  it('never opens more than 40 requests for loads, so that saves find a connection', async () => {
    const s3 = await heldRooms([30, ...Array.from({ length: 59 }, () => 2)]);
    const loads = Array.from({ length: 60 }, (_, i) => s3.persistence.load(`r${i}`));
    await settle();
    s3.open();
    expect((await Promise.all(loads)).map((state) => replay(state).length)).toEqual([30, ...Array.from({ length: 59 }, () => 2)]);
    expect(s3.peak()).toBe(40);
  });

  it('ends the other requests of a failed load', async () => {
    const s3 = await heldRooms([30]);
    s3.fail({ ignoresAbort: false });
    await expect(s3.persistence.load('r0')).rejects.toThrow('ECONNRESET');
    await settle();
    expect(s3.openNow()).toBe(0);
  });

  it('does not pile up requests over retries when the client cannot end them', async () => {
    const s3 = await heldRooms([30]);
    s3.fail({ ignoresAbort: true });
    for (let attempt = 0; attempt < 60; attempt++) {
      s3.started.clear();
      await Promise.race([s3.persistence.load('r0').catch(() => {}), settle()]);
    }
    expect(s3.peak()).toBeLessThanOrEqual(40);
    s3.open();
  });

  it('keeps an update that is saved while a compaction clears the log, and rejects a throttled load', async () => {
    const { client: base, commands } = makeFakeS3();
    const writer = new S3Persistence({ client: base, commands, bucket: 'b' });
    const [first, second] = makeFrames([1, 2]);
    await writer.append('room', first);
    let lists = 0;
    const client: S3LikeClient = {
      async send(command) {
        if (command instanceof commands.ListObjectsV2Command && ++lists === 1) {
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
