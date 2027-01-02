/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import 'fake-indexeddb/auto';
import { describe, it } from 'node:test';
import assert from 'node:assert';

import { computeSourceFingerprint } from '@ifc-lite/cache';
import { getCached, setCached } from '../services/ifc-cache.js';
import { buildGeometryCacheKey, buildOpfsOptionsKey } from './geometryCacheKey.js';

/**
 * Reference implementation of the OLD, weak fingerprint the current
 * `computeSourceFingerprint` (`@ifc-lite/cache`, moved from this hook in
 * #5138 PR 7b review) replaced: FNV-1a over the first 4KB + last 4KB, 32
 * bits, ignoring the entire interior of the file. Kept here ONLY to prove
 * the strengthened fingerprint changes the resulting cache key where the
 * old one would not have. The fingerprint math itself is covered in
 * `@ifc-lite/cache`'s `source-fingerprint.test.ts`; this integration test
 * is scoped to the viewer's own concern: that a distinguishing fingerprint
 * actually produces a distinguishing `buildGeometryCacheKey`.
 */
function oldWeakFingerprint(buffer: ArrayBuffer): string {
  const CHUNK_SIZE = 4096;
  const view = new Uint8Array(buffer);
  const len = view.length;
  let hash = 2166136261;
  const firstEnd = Math.min(CHUNK_SIZE, len);
  for (let i = 0; i < firstEnd; i++) {
    hash ^= view[i];
    hash = Math.imul(hash, 16777619);
  }
  if (len > CHUNK_SIZE) {
    const lastStart = Math.max(CHUNK_SIZE, len - CHUNK_SIZE);
    for (let i = lastStart; i < len; i++) {
      hash ^= view[i];
      hash = Math.imul(hash, 16777619);
    }
  }
  return (hash >>> 0).toString(16);
}

function fill(len: number, seed: number): ArrayBuffer {
  const buf = new ArrayBuffer(len);
  const view = new Uint8Array(buf);
  let x = seed >>> 0;
  for (let i = 0; i < len; i++) {
    x ^= x << 13; x >>>= 0;
    x ^= x >> 17;
    x ^= x << 5; x >>>= 0;
    view[i] = x & 0xff;
  }
  return buf;
}

describe('buildGeometryCacheKey', () => {
  it('misses caches from before source Description was populated (#14993)', () => {
    assert.notStrictEqual(buildGeometryCacheKey(2048, 'abc', false), buildGeometryCacheKey(2048, 'abc', false, 30));
    const key = buildOpfsOptionsKey({ mergeLayers: false, skipSmallCuts: false, tessellationTier: undefined, compact: false });
    assert.match(key, /\|f31\|/);
  });

  it('folds size, fingerprint and format version into the key', () => {
    const key = buildGeometryCacheKey(1024, 'abc123', false, 7);
    assert.strictEqual(key, 'ifc-1024-abc123-v7-g19');
  });

  it('omits the merge-layers discriminator when merging is off', () => {
    const key = buildGeometryCacheKey(2048, 'deadbeef', false, 5);
    assert.ok(!key.includes('-ml'), `expected no merge suffix, got ${key}`);
  });

  it('appends a merge-layers discriminator when merging is on', () => {
    const key = buildGeometryCacheKey(2048, 'deadbeef', true, 5);
    assert.strictEqual(key, 'ifc-2048-deadbeef-v5-g19-ml');
  });

  it('produces distinct keys for the two merge-layers states (issue #1107: toggle+reload must miss)', () => {
    const off = buildGeometryCacheKey(4096, 'feed', false, 5);
    const on = buildGeometryCacheKey(4096, 'feed', true, 5);
    assert.notStrictEqual(off, on);
  });

  it('keeps the key filename-safe for the desktop Tauri cache backend ([A-Za-z0-9_-])', () => {
    const key = buildGeometryCacheKey(99, 'a1b2c3', true, 5);
    assert.match(key, /^[A-Za-z0-9_-]+$/);
  });

  it('omits the skip-small-cuts discriminator by default', () => {
    const unset = buildGeometryCacheKey(2048, 'deadbeef', false, 5);
    const off = buildGeometryCacheKey(2048, 'deadbeef', false, 5, false);
    assert.strictEqual(unset, 'ifc-2048-deadbeef-v5-g19');
    assert.strictEqual(off, 'ifc-2048-deadbeef-v5-g19');
  });

  it('appends a skip-small-cuts discriminator when on (#1286: skipped display cache must not collide with full-cut)', () => {
    const skip = buildGeometryCacheKey(2048, 'deadbeef', false, 5, true);
    const full = buildGeometryCacheKey(2048, 'deadbeef', false, 5, false);
    assert.strictEqual(skip, 'ifc-2048-deadbeef-v5-g19-sc');
    assert.notStrictEqual(skip, full);
  });

  it('composes the merge-layers and skip-small-cuts discriminators and stays filename-safe', () => {
    const key = buildGeometryCacheKey(4096, 'feed', true, 5, true);
    assert.strictEqual(key, 'ifc-4096-feed-v5-g19-ml-sc');
    assert.match(key, /^[A-Za-z0-9_-]+$/);
  });

  it('omits the tessellation-tier discriminator at the medium default', () => {
    const unset = buildGeometryCacheKey(2048, 'deadbeef', false, 5, false);
    const medium = buildGeometryCacheKey(2048, 'deadbeef', false, 5, false, 'medium');
    assert.strictEqual(unset, 'ifc-2048-deadbeef-v5-g19');
    assert.strictEqual(medium, 'ifc-2048-deadbeef-v5-g19');
  });

  it('appends a tessellation-tier discriminator for a non-default tier (auto-low must not collide with medium)', () => {
    const low = buildGeometryCacheKey(2048, 'deadbeef', false, 5, false, 'low');
    const medium = buildGeometryCacheKey(2048, 'deadbeef', false, 5, false, 'medium');
    assert.strictEqual(low, 'ifc-2048-deadbeef-v5-g19-tlow');
    assert.notStrictEqual(low, medium);
  });

  it('#4056 invalidates pre-correction geometry for every persisted option combination', () => {
    for (const mergeLayers of [false, true]) {
      for (const skipSmallCuts of [false, true]) {
        for (const tier of ['medium', 'low', 'lowest']) {
          // The old persisted namespace is a compatibility witness, not a
          // second implementation of the new revision-bearing key.
          const legacy = `ifc-4096-feed-v18${mergeLayers ? '-ml' : ''}${skipSmallCuts ? '-sc' : ''}${tier === 'medium' ? '' : `-t${tier}`}`;
          const current = buildGeometryCacheKey(4096, 'feed', mergeLayers, 18, skipSmallCuts, tier);
          assert.notStrictEqual(current, legacy);
          assert.match(current, /^[A-Za-z0-9_-]+$/);
        }
      }
    }
  });

  it('does not find an entry written under output revisions 6 through 11 (#14048)', async () => {
    // The keys older viewers wrote, spelled out: they must not follow the constant.
    for (const old of [
      'ifc-4096-feed-v18-g6', 'ifc-4096-feed-v18-g7', 'ifc-4096-feed-v18-g8',
      'ifc-4096-feed-v18-g9', 'ifc-4096-feed-v18-g10', 'ifc-4096-feed-v18-g11',
    ]) {
      await setCached(old, new ArrayBuffer(8), 'model.ifc', 4096);
      assert.ok(await getCached(old), 'premise: the old entry is stored');
    }
    assert.strictEqual(await getCached(buildGeometryCacheKey(4096, 'feed', false, 18)), null);

    const opfs = buildOpfsOptionsKey({ mergeLayers: false, skipSmallCuts: false, tessellationTier: undefined, compact: false });
    assert.deepStrictEqual(opfs.split('|').filter((part) => /^g\d+$/.test(part)), ['g19'], opfs);
  });

  it('misses revision 12 through 18 entries after the later fixes (#15828, #15961, #16026, #14048, #14634, #16102)', async () => {
    for (const [compact, stored] of [
      [false, 'ifc-4096-feed-v31-g12'],
      [true, 'ifc-4096-feed-v31-g12-cg2'],
      [false, 'ifc-4096-feed-v31-g13'],
      [true, 'ifc-4096-feed-v31-g13-cg2'],
      [false, 'ifc-4096-feed-v31-g14'],
      [true, 'ifc-4096-feed-v31-g14-cg2'],
      [false, 'ifc-4096-feed-v31-g15'],
      [true, 'ifc-4096-feed-v31-g15-cg2'],
      [false, 'ifc-4096-feed-v31-g16'],
      [true, 'ifc-4096-feed-v31-g16-cg2'],
      [false, 'ifc-4096-feed-v31-g17'],
      [true, 'ifc-4096-feed-v31-g17-cg2'],
      [false, 'ifc-4096-feed-v31-g18'],
      [true, 'ifc-4096-feed-v31-g18-cg2'],
    ] as const) {
      await setCached(stored, new ArrayBuffer(8), 'wall.ifc', 4096);
      assert.ok(await getCached(stored));
      const current = buildGeometryCacheKey(4096, 'feed', false, 31, false, 'medium', compact);
      assert.strictEqual(await getCached(current), null);
    }
  });

  it('produces distinct keys per tier so different densities cache separately', () => {
    const low = buildGeometryCacheKey(4096, 'feed', false, 5, false, 'low');
    const lowest = buildGeometryCacheKey(4096, 'feed', false, 5, false, 'lowest');
    assert.notStrictEqual(low, lowest);
  });

  it('composes all discriminators and stays filename-safe', () => {
    const key = buildGeometryCacheKey(4096, 'feed', true, 5, true, 'lowest');
    assert.strictEqual(key, 'ifc-4096-feed-v5-g19-ml-sc-tlowest');
    assert.match(key, /^[A-Za-z0-9_-]+$/);
  });

  it('keys a compact-records load apart (cache v29 compact rows), and leaves every other key as it was', () => {
    assert.strictEqual(buildGeometryCacheKey(4096, 'feed', false, 29, false, undefined, true), 'ifc-4096-feed-v29-g19-cg2');
    assert.strictEqual(buildGeometryCacheKey(4096, 'feed', false, 29, false, undefined, false), buildGeometryCacheKey(4096, 'feed', false, 29));
    assert.strictEqual(buildGeometryCacheKey(4096, 'feed', true, 29, true, 'lowest', true), 'ifc-4096-feed-v29-g19-ml-sc-tlowest-cg2');
  });
});

describe('buildOpfsOptionsKey', () => {
  it('misses a snapshot written with the 2D symbols of an older viewer (#14048)', () => {
    // Options keys as older viewers stored them. Frozen: do not update them.
    for (const [compact, stored] of [
      [false, 'v3|f30|g7|m0|s0|tmedium|c0'], [true, 'v3|f30|g7|m0|s0|tmedium|c2'],
      [false, 'v3|f30|g8|m0|s0|tmedium|c0|y1'], [true, 'v3|f30|g8|m0|s0|tmedium|c2|y1'],
      [false, 'v3|f30|g9|m0|s0|tmedium|c0|y2'], [true, 'v3|f30|g9|m0|s0|tmedium|c2|y2'],
      [false, 'v5|f30|g10|m0|s0|tmedium|c0|y3'], [true, 'v5|f30|g10|m0|s0|tmedium|c2|y3'],
      [false, 'v5|f30|g11|m0|s0|tmedium|c0|y4'], [true, 'v5|f30|g11|m0|s0|tmedium|c2|y4'],
      [false, 'v6|f30|g11|m0|s0|tmedium|c0|y4'], [true, 'v6|f30|g11|m0|s0|tmedium|c2|y4'],
      [false, 'v7|f31|g12|m0|s0|tmedium|c0|y5'], [true, 'v7|f31|g12|m0|s0|tmedium|c2|y5'],
      [false, 'v7|f31|g13|m0|s0|tmedium|c0|y6'], [true, 'v7|f31|g13|m0|s0|tmedium|c2|y6'],
      [false, 'v7|f31|g14|m0|s0|tmedium|c0|y7'], [true, 'v7|f31|g14|m0|s0|tmedium|c2|y7'],
      [false, 'v7|f31|g15|m0|s0|tmedium|c0|y8'], [true, 'v7|f31|g15|m0|s0|tmedium|c2|y8'],
      [false, 'v7|f31|g16|m0|s0|tmedium|c0|y9'], [true, 'v7|f31|g16|m0|s0|tmedium|c2|y9'],
      [false, 'v7|f31|g17|m0|s0|tmedium|c0|y10'], [true, 'v7|f31|g17|m0|s0|tmedium|c2|y10'],
      [false, 'v7|f31|g18|m0|s0|tmedium|c0|y11'], [true, 'v7|f31|g18|m0|s0|tmedium|c2|y11'],
    ] as const) {
      const current = buildOpfsOptionsKey({ mergeLayers: false, skipSmallCuts: false, tessellationTier: undefined, compact });
      // The symbols alone make the difference, whatever the geometry revision is.
      const withoutRevision = (key: string) => key.replace(/\|g\d+\|/, '|');
      assert.notStrictEqual(withoutRevision(current), withoutRevision(stored));
      assert.ok(current.endsWith('|y12'), current);
    }
  });
});

describe('buildGeometryCacheKey + computeSourceFingerprint (integration)', () => {
  it('a HEAD change the old weak key missed produces a distinct geometry cache key under the strengthened fingerprint', () => {
    // A 1MB file; flip one byte at 32KB — outside the old first/last-4KB
    // windows (so the old key collides) but inside the new 64KB head window.
    const a = fill(1_048_576, 42);
    const b = a.slice(0);
    new Uint8Array(b)[32 * 1024] ^= 0xff;

    // Sanity: the two files DO collide on the old weak key.
    assert.strictEqual(oldWeakFingerprint(a), oldWeakFingerprint(b));
    assert.strictEqual(
      buildGeometryCacheKey(a.byteLength, oldWeakFingerprint(a), false),
      buildGeometryCacheKey(b.byteLength, oldWeakFingerprint(b), false),
    );

    // The strengthened fingerprint distinguishes them -> different cache key
    // -> the second file is NOT served the first file's cached geometry.
    const fpA = computeSourceFingerprint(a);
    const fpB = computeSourceFingerprint(b);
    assert.notStrictEqual(fpA.hex, fpB.hex);
    assert.notStrictEqual(
      buildGeometryCacheKey(a.byteLength, fpA.hex, false),
      buildGeometryCacheKey(b.byteLength, fpB.hex, false),
    );
  });
});
