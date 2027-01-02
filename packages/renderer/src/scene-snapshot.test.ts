/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { BATCH_CONSTANTS } from './constants.js';
import { LOD_MIN_TRIANGLES } from './lod-simplify.js';
import { decodeSceneSnapshot, encodeSceneSnapshot, encodeSceneSnapshotInSlices, SCENE_SNAPSHOT_HEADER_BYTES, SCENE_SNAPSHOT_MAGIC, SCENE_SNAPSHOT_REVISION, sceneSnapshotPolicy, snapshotCrc32, type SceneSnapshot } from './scene-snapshot.js';

function snapshot(): SceneSnapshot {
  return {
    policy: 'p', pieceCount: 2, paged: new Uint32Array([11, 8, 36, 12, 8, 36]), nextSplitId: 3,
    sharedFrameOrigins: [[0, [1, 2, 3]]],
    activeBuckets: [['base', 'base#2']],
    batches: [{
      key: 'base#2', color: [1, 0, 0, 1], finish: { metallic: 0.5 }, origin: [1, 2, 3],
      bounds: { min: [0, 0, 0], max: [1, 1, 1] }, quantized: { min: [0, 0, 0], step: 0.5 }, modelIndex: 0, vertexBytes: 84,
      expressIds: new Uint32Array([7, 8]), ordinals: new Uint32Array([1, 0]), pieceIndexCounts: new Uint32Array([3, 0]),
      vertexData: new Uint8Array([1, 2, 3, 4, 5]), indices: new Uint32Array([0, 1, 2]), lod1Indices: new Uint32Array([0, 1, 2]),
    }],
    hostData: { any: 'json' },
  };
}

const encoded = async (s = snapshot()) => encodeSceneSnapshot(s).arrayBuffer();

describe('scene snapshot format', () => {
  it('#15335 propagates allocation failures while decoding a valid snapshot table', async ({ mock }) => {
    const buffer = await encoded();
    const failure = mock.method(TextDecoder.prototype, 'decode', () => { throw new RangeError('Array buffer allocation failed'); });
    try {
      assert.throws(() => decodeSceneSnapshot(buffer), /Array buffer allocation failed/);
    } finally { failure.mock.restore(); }
    assert.equal(decodeSceneSnapshot(buffer)?.pieceCount, 2);
  });

  it('round-trips every field', async () => {
    assert.deepStrictEqual(decodeSceneSnapshot(await encoded()), snapshot());
  });

  it('returns payloads aligned for typed-array views after a table of any length', async () => {
    for (const pad of ['', 'x', 'xx', 'xxx', 'xxxxxxx']) {
      const bytes = await encoded({ ...snapshot(), policy: pad });
      const decoded = decodeSceneSnapshot(bytes);
      assert.strictEqual(decoded?.policy, pad);
      assert.deepStrictEqual([...decoded!.batches[0].indices], [0, 1, 2]);
    }
  });

  it('refuses another revision, a damaged table and truncated payloads', async () => {
    const revised = await encoded();
    new DataView(revised).setUint32(4, SCENE_SNAPSHOT_REVISION + 1, true);
    assert.strictEqual(decodeSceneSnapshot(revised), null);

    const damaged = await encoded();
    new Uint8Array(damaged)[20] ^= 0xff;
    assert.strictEqual(decodeSceneSnapshot(damaged), null);

    const whole = await encoded();
    assert.strictEqual(decodeSceneSnapshot(whole.slice(0, whole.byteLength - 16)), null);
    assert.strictEqual(decodeSceneSnapshot(new ArrayBuffer(4)), null);
  });

  it('#12979 treats a verified JSON null snapshot table as a cache miss', () => {
    const json = new TextEncoder().encode('null');
    const frame = new ArrayBuffer(SCENE_SNAPSHOT_HEADER_BYTES * 2);
    const header = new DataView(frame);
    header.setUint32(0, SCENE_SNAPSHOT_MAGIC, true);
    header.setUint32(4, SCENE_SNAPSHOT_REVISION, true);
    header.setUint32(8, json.length, true);
    header.setUint32(12, snapshotCrc32(json), true);
    new Uint8Array(frame).set(json, SCENE_SNAPSHOT_HEADER_BYTES);
    assert.equal(decodeSceneSnapshot(frame), null);
  });

  it('writes the same bytes a slice at a time, yielding between slices', async () => {
    const big = snapshot();
    big.batches = Array.from({ length: 5 }, (_, i) => ({ ...snapshot().batches[0], key: `b${i}`, vertexData: new Uint8Array(1000 + i).fill(i) }));
    let yields = 0;
    const sliced = await encodeSceneSnapshotInSlices(big, async () => { yields++; }, 1024);
    assert.deepStrictEqual(new Uint8Array(await sliced.arrayBuffer()), new Uint8Array(await encoded(big)));
    assert.ok(yields >= 4, `one yield per filled slice, got ${yields}`);
    assert.deepStrictEqual(decodeSceneSnapshot(await sliced.arrayBuffer())?.batches.map((b) => b.vertexData.byteLength), [1000, 1001, 1002, 1003, 1004]);
  });

  // If this fails you changed what a batch's bytes mean: bump
  // SCENE_SNAPSHOT_REVISION as well as these values, or stale snapshots draw garbage.
  it('pins the layout constants behind the revision', () => {
    assert.deepStrictEqual([SCENE_SNAPSHOT_REVISION, BATCH_CONSTANTS.BYTES_PER_VERTEX, LOD_MIN_TRIANGLES], [6, 28, 500]);
    assert.strictEqual(sceneSnapshotPolicy(true, false, null), '6|28|q|nolod|nochunk');
    assert.strictEqual(sceneSnapshotPolicy(false, true, { cellSize: 40 }), `6|28|f|lod${LOD_MIN_TRIANGLES}|40`);
  });

  it('round-trips optional compact GPU pages with LOD1 buffers and 16-byte aligned zero-copy views', async () => {
    const base = snapshot(), page = {
      key: 'compact~0,0,0~grey~L10', colorKey: 'compact~0,0,0~grey~L10#c0', color: [0.5, 0.5, 0.5, 1] as [number, number, number, number],
      origin: [0, 0, 0] as [number, number, number], bounds: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] },
      quantized: { min: [0, 0, 0] as [number, number, number], step: 2 ** -10 }, normalModes: true as const,
      expressIds: new Uint32Array([11, 12]), vertexData: new Uint8Array(36).fill(7), indices: new Uint16Array([0, 1, 2, 0]),
      lodParts: [{ bounds: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] }, lod0Start: 0, lod0Count: 3, lod1: true, lod1Start: 0, lod1Count: 3 }],
      lod1Indices: new Uint16Array([2, 1, 0, 0]), lod1VertexData: new Uint8Array(36).fill(3),
    };
    const raw = await encodeSceneSnapshot({ ...base, compactPages: [page] }).arrayBuffer();
    const decoded = decodeSceneSnapshot(raw);
    assert.ok(decoded?.compactPages?.length === 1);
    const p = decoded.compactPages[0];
    assert.deepStrictEqual([p.expressIds, p.vertexData, p.indices, p.lodParts, p.lod1Indices, p.lod1VertexData, p.normalModes],
      [page.expressIds, page.vertexData, page.indices, page.lodParts, page.lod1Indices, page.lod1VertexData, true]);

    const padded = new Uint8Array(raw.byteLength + 32); padded.set(new Uint8Array(raw), 16);
    const fromView = decodeSceneSnapshot(padded.subarray(16, 16 + raw.byteLength));
    assert.ok(fromView?.compactPages?.length === 1);
    assert.strictEqual(fromView.compactPages[0].vertexData.buffer, padded.buffer);
    assert.deepStrictEqual([fromView.compactPages[0].vertexData, fromView.compactPages[0].indices], [page.vertexData, page.indices]);
    const misaligned = new Uint8Array(raw.byteLength + 16); misaligned.set(new Uint8Array(raw), 4);
    assert.strictEqual(decodeSceneSnapshot(misaligned.subarray(4, 4 + raw.byteLength)), null);
    const tLen = new DataView(raw).getUint32(8, true), oldPStart = (16 + tLen + 15) & -16;
    for (const mutate of [
      (t: Record<string, unknown>) => { t.compactPages = [null]; },
      (t: Record<string, unknown>) => { (t.compactPages as Record<string, unknown>[])[0].lodParts = {}; },
      (t: Record<string, unknown>) => { (t.compactPages as Record<string, unknown>[])[0].quantized = { min: [0, 0, 0], step: 0 }; },
      (t: Record<string, unknown>) => { ((t.compactPages as Record<string, unknown>[])[0].lodParts as Record<string, unknown>[])[0].lod0Start = 100; },
      (t: Record<string, unknown>) => { const r = (t.compactPages as Record<string, unknown>[])[0]; delete r.lod1Indices; delete r.lod1VertexData; },
    ]) {
      const table = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 16, tLen))) as Record<string, unknown>; mutate(table);
      const tBytes = new TextEncoder().encode(JSON.stringify(table)), pStart = (16 + tBytes.byteLength + 15) & -16;
      const out = new Uint8Array(pStart + raw.byteLength - oldPStart); out.set(new Uint8Array(raw, 0, 16), 0);
      new DataView(out.buffer).setUint32(8, tBytes.byteLength, true); new DataView(out.buffer).setUint32(12, snapshotCrc32(tBytes), true);
      out.set(tBytes, 16); out.set(new Uint8Array(raw, oldPStart), pStart);
      assert.strictEqual(decodeSceneSnapshot(out.buffer), null);
    }
    assert.strictEqual(decodeSceneSnapshot(await encodeSceneSnapshot({ ...base, compactPages: [{ ...page, lod1VertexData: undefined }] }).arrayBuffer()), null);
  });
});
