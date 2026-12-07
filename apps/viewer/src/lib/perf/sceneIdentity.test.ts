/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import type { SceneSnapshot } from '@ifc-lite/renderer';
import { decodeSceneSnapshot, encodeSceneSnapshot } from '@ifc-lite/renderer';
import { pieceSignature, scenePieceIdentity, snapshotSignature } from './sceneIdentity.js';
import { sceneIdentityEnabled, tapSceneSnapshot, tappedSceneSnapshots, resetSceneIdentityTap } from './sceneIdentityTap.js';

const mesh = (expressId: number, shift = 0): MeshData => ({
  expressId,
  positions: new Float32Array([0, 0, 0, 1 + shift, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
  color: [0.5, 0.5, 0.5, 1],
} as MeshData);

const batch = (key: string, byte: number) => ({
  key, color: [1, 1, 1, 1] as [number, number, number, number], vertexBytes: 16,
  expressIds: new Uint32Array([7]), ordinals: new Uint32Array([0]), pieceIndexCounts: new Uint32Array([3]),
  vertexData: new Uint8Array([byte, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]), indices: new Uint32Array([0, 1, 2]),
});
const snapshot = (batches: SceneSnapshot['batches']): SceneSnapshot => ({ policy: 'p', pieceCount: 1, paged: new Uint32Array(0), nextSplitId: 0, sharedFrameOrigins: [], activeBuckets: [], batches });
const sceneOf = (pieces: MeshData[]) => ({ forEachMeshData: (visit: (md: MeshData) => void) => pieces.forEach(visit) });

describe('scene identity (scoreboard identity pass)', () => {
  it('a piece signature covers its exact bytes', () => {
    assert.deepEqual(pieceSignature(mesh(1)), pieceSignature(mesh(1)), 'same bytes, same signature');
    assert.notDeepEqual(pieceSignature(mesh(1)), pieceSignature(mesh(1, 1e-6)), 'one moved vertex changes it');
    assert.notDeepEqual(pieceSignature(mesh(1)), pieceSignature(mesh(2)), 'the expressId is part of it');
  });

  it('placement, texture coordinates and shading are part of a piece (review #9863)', () => {
    const base = pieceSignature(mesh(1));
    assert.notDeepEqual(base, pieceSignature({ ...mesh(1), origin: [100, 0, 0] } as MeshData), 'a moved origin changes it');
    assert.notDeepEqual(base, pieceSignature({ ...mesh(1), localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1] } as MeshData), 'a transform changes it');
    assert.notDeepEqual(base, pieceSignature({ ...mesh(1), uvs: new Float32Array([0, 0, 1, 0, 0, 1]) } as MeshData), 'uvs change it');
    assert.notDeepEqual(base, pieceSignature({ ...mesh(1), shadingColor: [1, 0, 0, 1] } as MeshData), 'shading changes it');
  });

  it('a colour-merged piece counts for every contributing entity (review #9863)', () => {
    const merged = { ...mesh(10), entityIds: new Uint32Array([10, 11, 12]) } as MeshData;
    const id = scenePieceIdentity(sceneOf([merged]));
    assert.equal(id.elements, 3);
    assert.ok(id.perElement['11'] && id.perElement['12'], 'contributors are named');
  });

  it('the piece layer ignores piece order and sees any changed element', () => {
    const a = scenePieceIdentity(sceneOf([mesh(1), mesh(2), mesh(3)]));
    const b = scenePieceIdentity(sceneOf([mesh(3), mesh(1), mesh(2)]));
    assert.equal(a.sig, b.sig, 'order-independent');
    assert.equal(a.elements, 3);
    const c = scenePieceIdentity(sceneOf([mesh(3), mesh(1, 0.5), mesh(2)]));
    assert.notEqual(a.sig, c.sig, 'a changed element changes the layer');
    assert.notEqual(a.perElement['1'], c.perElement['1'], 'and its per-element entry');
    assert.equal(a.perElement['2'], c.perElement['2'], 'other elements keep theirs');
    assert.notEqual(a.sig, scenePieceIdentity(sceneOf([mesh(1), mesh(2)])).sig, 'a missing element changes the layer');
  });

  it('a snapshot signature ignores batch order and sees one flipped vertex byte (the altered-snapshot control)', () => {
    const s = snapshotSignature(snapshot([batch('a', 1), batch('b', 1)]));
    assert.equal(s, snapshotSignature(snapshot([batch('b', 1), batch('a', 1)])), 'batch order does not matter');
    assert.notEqual(s, snapshotSignature(snapshot([batch('a', 1), batch('b', 0x81)])), 'one flipped byte changes it');
    assert.ok(s.startsWith('batches=2 sig='), s);
    const withBounds = (min: number) => snapshot([{ ...batch('a', 1), bounds: { min: [min, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] } }]);
    assert.notEqual(snapshotSignature(withBounds(0)), snapshotSignature(withBounds(-5)), 'batch bounds are part of it (review #9863)');
    const shared = (o: number): SceneSnapshot => ({ ...snapshot([batch('a', 1)]), sharedFrameOrigins: [[0, [o, 0, 0]]] });
    assert.notEqual(snapshotSignature(shared(0)), snapshotSignature(shared(100)), 'shared frame origins are part of it');
    const fit = (x: number): SceneSnapshot => ({ ...snapshot([batch('a', 1)]), hostData: { fitBounds: { min: [x, 0, 0], max: [1, 1, 1] }, shards: null } });
    assert.notEqual(snapshotSignature(fit(0)), snapshotSignature(fit(-3)), 'the stored camera fit (hostData) is part of it (review #9863)');
  });

  it('#9990 hashes the same snapshot bytes equally at every alignment, including short tails', () => {
    for (let length = 0; length <= 17; length++) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 41 + 17) & 255);
      const at = (offset: number) => {
        const backing = new Uint8Array(length + 8).fill(0xee);
        backing.set(bytes, offset);
        return snapshot([{ ...batch('aligned', 1), vertexData: backing.subarray(offset, offset + length) }]);
      };
      const expected = snapshotSignature(at(0));
      for (const offset of [1, 2, 3, 4]) {
        const shifted = at(offset);
        assert.equal(snapshotSignature(shifted), expected, `length ${length}, offset ${offset}`);
        if (length > 0) {
          shifted.batches[0].vertexData[length - 1] ^= 1;
          assert.notEqual(snapshotSignature(shifted), expected, 'a changed tail byte still fails closed');
        }
      }
    }
  });

  it('a snapshot keeps its signature through the cache codec, the path an adopted snapshot takes (review #9863)', async () => {
    // Written side: the object that was encoded. Adopted side: what decodeSceneSnapshot returns from the stored bytes.
    const stored: SceneSnapshot = { ...snapshot([batch('a', 1), batch('b', 3)]), hostData: { fitBounds: { min: [-2, 0, 0], max: [1, 1, 1] }, shards: null } };
    const decoded = decodeSceneSnapshot(await encodeSceneSnapshot(stored).arrayBuffer());
    assert.ok(decoded, 'the codec decodes its own encoding');
    assert.equal(snapshotSignature(decoded), snapshotSignature(stored), 'encode + decode keeps the signature');
    const flipped = new Uint8Array(await encodeSceneSnapshot(stored).arrayBuffer());
    const reread = decodeSceneSnapshot(flipped.buffer);
    assert.ok(reread);
    reread.batches[0].vertexData[0] ^= 0x01;
    assert.notEqual(snapshotSignature(reread), snapshotSignature(stored), 'and a decoded snapshot with one changed byte does not match');
  });

  it('with the flag off a tap records nothing', () => {
    assert.equal(sceneIdentityEnabled(), false, 'off by default');
    tapSceneSnapshot('written', snapshot([batch('a', 1)]));
    assert.equal(tappedSceneSnapshots().snapshots.length, 0, 'nothing kept, nothing loaded');
  });

  describe('with ?perf.sceneIdentity=1', () => {
    const g = globalThis as Record<string, unknown>;
    const saved = g.location;
    afterEach(() => { g.location = saved; resetSceneIdentityTap(); });
    it('a tap hashes off the load path and reports when done', async () => {
      g.location = { search: '?perf.sceneIdentity=1', href: 'http://x/?perf.sceneIdentity=1' };
      assert.equal(sceneIdentityEnabled(), true);
      tapSceneSnapshot('adopted', snapshot([batch('a', 1)]));
      for (let i = 0; i < 50 && tappedSceneSnapshots().pending > 0; i++) await new Promise((r) => setTimeout(r, 10));
      const { snapshots, pending } = tappedSceneSnapshots();
      assert.equal(pending, 0);
      assert.equal(snapshots.length, 1);
      assert.equal(snapshots[0].kind, 'adopted');
      assert.equal(snapshots[0].sig, snapshotSignature(snapshot([batch('a', 1)])));
    });
  });
});
