/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { collectPhotorealScene, collectPhotorealSceneAsync } from './photoreal-scene';

/** A strip of `quads` quads along X, `height` tall: same counts for any height. */
function wall(expressId: number, height: number, x = 0, quads = 20): MeshData {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let q = 0; q <= quads; q++) positions.push(x + q, 0, 0, x + q, height, 0);
  for (let q = 0; q < quads; q++) { const b = q * 2; indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
  return {
    expressId, ifcType: 'IfcWall', positions: new Float32Array(positions),
    normals: new Float32Array(positions.length), indices: new Uint32Array(indices), color: [0.5, 0.5, 0.5, 1],
  } as MeshData;
}
const source = (pieces: MeshData[]) => ({ iterateMeshData: () => pieces });
const sig = (pieces: MeshData[], hiddenIds = new Set<number>()) => collectPhotorealScene(source(pieces), { hiddenIds, isolatedIds: null }).signature;

describe('Render scene signature (#12386)', () => {
  it('matches for the same visible scene, so a no-op geometry event skips the rebuild', () => {
    assert.equal(sig([wall(1, 3), wall(2, 3, 30)]), sig([wall(1, 3), wall(2, 3, 30)]));
  });

  it('differs when a piece is hidden, added or moved', () => {
    const base = sig([wall(1, 3), wall(2, 3, 30)]);
    assert.notEqual(sig([wall(1, 3), wall(2, 3, 30)], new Set([2])), base);
    assert.notEqual(sig([wall(1, 3), wall(2, 3, 30), wall(3, 3, 60)]), base);
    assert.notEqual(sig([wall(1, 3), wall(2, 3, 31)]), base);
  });

  it('differs for a re-tessellated piece with the same counts and the same first vertex', () => {
    assert.notEqual(sig([wall(1, 3.5)]), sig([wall(1, 3)]));
  });

  it('observes isolated position, normal and index edits at the same counts', () => {
    const base = sig([wall(1, 3)]);
    for (const buffer of ['positions', 'normals', 'indices'] as const) {
      const changed = wall(1, 3);
      changed[buffer][9] += 1;
      assert.notEqual(sig([changed]), base, buffer);
    }
  });

  it('sees an in-place edit of the same piece across walks (#12593)', () => {
    const piece = wall(1, 3);
    const before = sig([piece]);
    piece.positions[4] += 1;
    assert.notEqual(sig([piece]), before, 'cached word views alias the edited buffer');
    const grey = wall(2, 3);
    const red: MeshData = { ...wall(3, 3, 30), color: [0.9, 0.1, 0.1, 1] };
    assert.equal(collectPhotorealScene(source([grey, red])).groups.length, 2);
    grey.color[0] = 0.9; grey.color[1] = 0.1; grey.color[2] = 0.1;
    assert.equal(collectPhotorealScene(source([grey, red])).groups.length, 1, 'the material key follows an in-place colour edit');
  });

  it('differs when only the material changes', () => {
    const rough = wall(1, 3);
    rough.material = { metallic: 0, roughness: 0.9 } as MeshData['material'];
    assert.notEqual(sig([rough]), sig([wall(1, 3)]));
  });

  it('detects a material change across the glazing threshold and submillimetre origins', () => {
    const glass: MeshData = { ...wall(1, 3), color: [0.5, 0.5, 0.5, 0.9499] };
    const opaque: MeshData = { ...glass, color: [0.5, 0.5, 0.5, 0.9501] };
    assert.notEqual(sig([glass]), sig([opaque]));
    assert.notEqual(sig([glass]), sig([{ ...glass, origin: [0.0001, 0, 0] }]));
  });

  it('lets cancellation interrupt an unchanged-scene scan before it returns', async (t) => {
    const pieces = [wall(1, 3, 0, 30_000)];
    const unchangedFrom = sig(pieces);
    const abort = new AbortController();
    let now = 0;
    t.mock.method(performance, 'now', () => {
      const time = now;
      now += 6;
      return time;
    });

    const scan = collectPhotorealSceneAsync(source(pieces), {}, { signal: abort.signal, unchangedFrom });
    queueMicrotask(() => abort.abort());
    await assert.rejects(scan, { name: 'AbortError' });
  });

  it('restarts a paused walk when the renderer replaces its geometry', async (t) => {
    const before = [wall(1, 3, 0, 30_000)];
    const after = [wall(2, 5)];
    const expected = sig(after);
    let pieces = before;
    let revision = 0;
    let now = 0;
    t.mock.method(performance, 'now', () => {
      const time = now;
      now += 6;
      return time;
    });

    const scan = collectPhotorealSceneAsync({ iterateMeshData: () => pieces }, {}, {
      readGeometryRevision: () => revision,
    });
    queueMicrotask(() => { pieces = after; revision++; });
    assert.equal((await scan)?.signature, expected);
  });

  it('can cancel during the copy of one large mesh, leaving later chunks uncopied (#12609)', async (t) => {
    const abort = new AbortController();
    const piece = wall(1, 3, 0, 30_000);
    const chunks = Math.ceil(piece.normals.length / 65_535);
    assert.ok(chunks >= 3, `the mesh spans ${chunks} copy chunks`);
    let copiedChunks = 0;
    const subarray = piece.normals.subarray.bind(piece.normals);
    t.mock.method(piece.normals, 'subarray', (begin?: number, end?: number) => {
      // Abort after the first chunk is copied, before the collector yields.
      if (++copiedChunks === 1) queueMicrotask(() => abort.abort());
      return subarray(begin, end);
    });
    // The clock runs only once copying starts, so the first chunk ends a slice.
    let now = 0;
    t.mock.method(performance, 'now', () => {
      if (copiedChunks > 0) now += 6;
      return now;
    });

    await assert.rejects(collectPhotorealSceneAsync(source([piece]), {}, { signal: abort.signal }), { name: 'AbortError' });
    assert.equal(copiedChunks, 1, `copied ${copiedChunks} of ${chunks} chunks after the abort`);
  });

  it('stops after the walk when unchanged, and says so before copying when not', async () => {
    const pieces = [wall(1, 3), wall(2, 3, 30)];
    const first = await collectPhotorealSceneAsync(source(pieces), {});
    assert.ok(first);
    let changed = 0;
    const same = await collectPhotorealSceneAsync(source(pieces), {}, { unchangedFrom: first.signature, onChanged: () => { changed++; } });
    assert.equal(same, null);
    assert.equal(changed, 0);
    const moved = await collectPhotorealSceneAsync(source([wall(1, 3), wall(2, 3, 40)]), {}, { unchangedFrom: first.signature, onChanged: () => { changed++; } });
    assert.equal(moved?.pieces, 2);
    assert.equal(changed, 1);
  });
});
