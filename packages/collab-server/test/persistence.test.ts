/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as Y from 'yjs';
import {
  FilePersistence,
  MemoryPersistence,
  mergeUpdateFrames,
} from '../src/persistence.js';

vi.mock('yjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('yjs')>();
  return {
    ...actual,
    mergeUpdates: vi.fn(actual.mergeUpdates),
  };
});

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

const tmpDirs: string[] = [];
function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-persist-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('MemoryPersistence', () => {
  it('load reconstructs the full state from all appended frames', async () => {
    const p = new MemoryPersistence();
    expect(await p.load('room')).toBeNull();
    for (const f of makeFrames([1, 2, 3])) await p.append('room', f);
    // Regression: a byte-concatenation applied via Y.applyUpdate decodes only
    // the first frame, dropping every later edit (up to `compactEvery`).
    expect(replay(await p.load('room'))).toEqual([1, 2, 3]);
  });
});

describe('FilePersistence', () => {
  it('load reconstructs the full state across many un-compacted frames', async () => {
    const p = new FilePersistence({ dataDir: tmpDir() });
    const values = Array.from({ length: 20 }, (_, i) => i);
    for (const f of makeFrames(values)) await p.append('room', f);
    expect(replay(await p.load('room'))).toEqual(values);
  });

  it('a compacted snapshot then further appends still load in full', async () => {
    const dir = tmpDir();
    const seed = new Y.Doc();
    const seedArr = seed.getArray<number>('log');
    seed.transact(() => seedArr.push([1, 2]));
    const p = new FilePersistence({ dataDir: dir });
    await p.compact('room', Y.encodeStateAsUpdate(seed));
    // Post-compaction incremental edits continue on the same doc.
    const frames: Uint8Array[] = [];
    seed.on('update', (u: Uint8Array) => frames.push(u));
    seed.transact(() => seedArr.push([3]));
    seed.transact(() => seedArr.push([4]));
    for (const f of frames) await p.append('room', f);
    expect(replay(await p.load('room'))).toEqual([1, 2, 3, 4]);
  });

  it('copies a large offset view synchronously on ordinary append and compaction (#13918)', async () => {
    // Legacy migration can await a rename before copying. This room starts with no legacy log.
    const dir = tmpDir();
    const p = new FilePersistence({ dataDir: dir });
    const doc = new Y.Doc();
    doc.getMap('model').set('data', 'x'.repeat(256 * 1024));
    const update = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    const view = new Uint8Array(update.length + 16).subarray(8, 8 + update.length);
    for (const op of ['append', 'compact'] as const) {
      view.set(update);
      const copies = vi.spyOn(Buffer, 'from');
      let copyCount: number;
      try {
        const write = p[op]('room', view);
        view.fill(0);
        await write;
        copyCount = copies.mock.calls.filter(args => Object.is(args[0], view)).length;
      } finally {
        copies.mockRestore();
      }
      const file = fs.readFileSync(path.join(dir, 'room.log'));
      expect(file.readUInt32LE(0)).toBe(update.length);
      expect(file.subarray(4).equals(update)).toBe(true);
      expect(copyCount).toBe(0);
    }
  });

  it('does not collide distinct room ids that a lossy sanitizer would merge', async () => {
    const dir = tmpDir();
    const p = new FilePersistence({ dataDir: dir });
    // `a/b` and `a:b` both map to `a_b` under a `[^a-zA-Z0-9._-] -> _` replace.
    for (const f of makeFrames([10, 11])) await p.append('a/b', f);
    for (const f of makeFrames([20, 21])) await p.append('a:b', f);
    expect(replay(await p.load('a/b'))).toEqual([10, 11]);
    expect(replay(await p.load('a:b'))).toEqual([20, 21]);
  });

  it('reads and migrates a pre-encoding (legacy sanitized) room log', async () => {
    const dir = tmpDir();
    // A room id with a `/` written under the OLD sanitizer: `project/model`
    // was stored as `project_model.log`.
    const framed = (frames: Uint8Array[]): Buffer =>
      Buffer.concat(
        frames.flatMap((f) => {
          const hdr = Buffer.alloc(4);
          hdr.writeUInt32LE(f.byteLength, 0);
          return [hdr, Buffer.from(f)];
        }),
      );
    fs.writeFileSync(path.join(dir, 'project_model.log'), framed(makeFrames([7, 8])));

    const p = new FilePersistence({ dataDir: dir });
    // Read-fallback: history survives the upgrade even before any new write.
    expect(replay(await p.load('project/model'))).toEqual([7, 8]);

    // A new append migrates the legacy file to the encoded name and extends it.
    for (const f of makeFrames([9])) await p.append('project/model', f);
    expect(fs.existsSync(path.join(dir, 'project_model.log'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'project%2Fmodel.log'))).toBe(true);
    // The `9` frame is a fresh Y doc's update, so it only asserts the migrated
    // file is still readable and non-empty (independent docs don't merge into
    // one array); the key guarantees are the fallback read + the rename above.
    expect(await p.load('project/model')).not.toBeNull();
  });
});

function docStateSnapshot(update: Uint8Array): {
  bytes: Uint8Array;
  map: Record<string, unknown>;
  array: unknown[];
  text: string;
} {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, update);
  const res = {
    bytes: Y.encodeStateAsUpdate(doc),
    map: doc.getMap('entities').toJSON(),
    array: doc.getArray('order').toArray(),
    text: doc.getText('notes').toString(),
  };
  doc.destroy();
  return res;
}

describe('mergeUpdateFrames', () => {
  it('merges large frame lists in bounded chunks rather than one flat Y.mergeUpdates call', () => {
    const frames = makeFrames(Array.from({ length: 300 }, (_, i) => i));
    const spy = vi.mocked(Y.mergeUpdates);
    spy.mockClear();

    const merged = mergeUpdateFrames(frames);

    expect(replay(merged)).toEqual(Array.from({ length: 300 }, (_, i) => i));
    // Regression: on main, mergeUpdateFrames passed all 300 frames in a single
    // quadratic Y.mergeUpdates call. Chunking bounds each call to <= 64 frames.
    const maxBatch = Math.max(...spy.mock.calls.map((c) => c[0].length));
    expect(spy.mock.calls.length).toBeGreaterThan(1);
    expect(maxBatch).toBeLessThanOrEqual(64);
  });

  it('produces identical document state and bytes across multi-client edits, deletes, duplicates, and out-of-order frames', () => {
    const docs = [new Y.Doc(), new Y.Doc(), new Y.Doc()];
    const frames: Uint8Array[] = [];
    for (const d of docs) {
      d.on('update', (u: Uint8Array, origin: unknown) => {
        if (origin === 'local') frames.push(u);
      });
    }
    for (let i = 0; i < 200; i++) {
      const d = docs[i % 3];
      d.transact(() => {
        const m = d.getMap<string>('entities');
        m.set(`e-${i % 40}`, `c${i % 3}-v${i}`);
        if (i % 7 === 0 && i > 7) m.delete(`e-${(i - 7) % 40}`);
        const a = d.getArray<string>('order');
        a.push([`item-${i}`]);
        if (i % 11 === 0 && a.length > 2) a.delete(0, 1);
        const t = d.getText('notes');
        t.insert(0, `${i % 10}`);
        if (i % 13 === 0 && t.length > 3) t.delete(1, 1);
      }, 'local');
    }
    for (const d of docs) d.destroy();

    // Add duplicates and shuffle into deterministic out-of-order sequence.
    const mixed = [...frames, frames[0], frames[50], frames[199]];
    for (let i = mixed.length - 1; i > 0; i--) {
      const j = (i * 37 + 13) % (i + 1);
      [mixed[i], mixed[j]] = [mixed[j], mixed[i]];
    }

    const flat = Y.mergeUpdates(mixed);
    const chunked = mergeUpdateFrames(mixed);

    const expected = docStateSnapshot(flat);
    const actual = docStateSnapshot(chunked);
    expect(actual.map).toEqual(expected.map);
    expect(actual.array).toEqual(expected.array);
    expect(actual.text).toEqual(expected.text);
    expect(Buffer.compare(Buffer.from(actual.bytes), Buffer.from(expected.bytes))).toBe(0);
  });

  it('preserves pending structs when a dependency update is missing or arrives later', () => {
    const d1 = new Y.Doc();
    const d2 = new Y.Doc();
    const updates: Uint8Array[] = [];
    d1.on('update', (u: Uint8Array) => updates.push(u));
    const arr1 = d1.getArray<number>('log');
    for (let i = 0; i < 150; i++) d1.transact(() => arr1.push([i]));
    // d2 applies the first 10 updates, then produces dependent edits on top of them.
    for (let i = 0; i < 10; i++) Y.applyUpdate(d2, updates[i]);
    const depUpdates: Uint8Array[] = [];
    d2.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === 'd2') depUpdates.push(u);
    });
    const arr2 = d2.getArray<number>('log');
    for (let i = 0; i < 20; i++) d2.transact(() => arr2.push([1000 + i]), 'd2');

    // Omit update[0] (the root dependency) from the merged frames so later structs
    // from d1 and d2 remain pending across chunk boundaries.
    const missing = updates[0];
    const withoutRoot = [...updates.slice(1), ...depUpdates];

    const flat = Y.mergeUpdates(withoutRoot);
    const chunked = mergeUpdateFrames(withoutRoot);

    // Apply without root first (pending structs stay queued inside each Y.Doc),
    // then deliver the missing root dependency and verify identical final state.
    const docFlat = new Y.Doc();
    const docChunked = new Y.Doc();
    Y.applyUpdate(docFlat, flat);
    Y.applyUpdate(docChunked, chunked);
    expect(docChunked.getArray<number>('log').toArray()).toEqual(
      docFlat.getArray<number>('log').toArray(),
    );

    Y.applyUpdate(docFlat, missing);
    Y.applyUpdate(docChunked, missing);
    expect(docChunked.getArray<number>('log').toArray()).toEqual(
      docFlat.getArray<number>('log').toArray(),
    );
    expect(docChunked.getArray<number>('log').length).toBe(170);
    expect(
      Buffer.compare(
        Buffer.from(Y.encodeStateAsUpdate(docChunked)),
        Buffer.from(Y.encodeStateAsUpdate(docFlat)),
      ),
    ).toBe(0);

    d1.destroy();
    d2.destroy();
    docFlat.destroy();
    docChunked.destroy();
  });

  it('handles edge counts: empty, single, and chunk boundary sizes (64, 65)', () => {
    expect(mergeUpdateFrames([]).byteLength).toBe(Y.mergeUpdates([]).byteLength);
    const single = makeFrames([42])[0];
    expect(mergeUpdateFrames([single])).toBe(single);
    for (const n of [64, 65]) {
      const vals = Array.from({ length: n }, (_, i) => i);
      const frames = makeFrames(vals);
      expect(replay(mergeUpdateFrames(frames))).toEqual(vals);
    }
  });
});
