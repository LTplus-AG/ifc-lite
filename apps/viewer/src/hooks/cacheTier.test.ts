/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';

import {
  classifyCacheTier,
  planCacheWrite,
  decideMeshOnlyCacheHit,
  decideSourceTierCacheHit,
  decideCacheLoadOutcome,
  checkCacheSource,
  type CacheTierOptions,
} from './cacheTier.js';
import { PLACEMENT_IDENTITY_PREFIX } from '../lib/model-placement/source-identity.js';

// Mirror the production constants (ifcConfig.ts). Not imported: ifcConfig reads
// import.meta.env at module load and can't be evaluated under `node:test`.
const MB = 1024 * 1024;
const MIN = 10 * MB; // CACHE_SIZE_THRESHOLD
const MAX_SOURCE = 150 * MB; // CACHE_MAX_SOURCE_SIZE
const MAX_MESH_ONLY = 400 * MB; // CACHE_MESH_ONLY_MAX_SIZE

const base: Omit<CacheTierOptions, 'meshOnlyEnabled'> = {
  minSize: MIN,
  maxSourceSize: MAX_SOURCE,
  maxMeshOnlySize: MAX_MESH_ONLY,
};
const on: CacheTierOptions = { ...base, meshOnlyEnabled: true };
const off: CacheTierOptions = { ...base, meshOnlyEnabled: false };

describe('classifyCacheTier', () => {
  it('does not cache files below the min threshold', () => {
    assert.equal(classifyCacheTier(MIN - 1, on), 'none');
    assert.equal(classifyCacheTier(0, on), 'none');
  });

  it('uses the source tier from the min threshold up to and including 150MB', () => {
    assert.equal(classifyCacheTier(MIN, on), 'source');
    assert.equal(classifyCacheTier(MAX_SOURCE, on), 'source');
    // The source tier never depends on the mesh-only flag.
    assert.equal(classifyCacheTier(MAX_SOURCE, off), 'source');
  });

  it('uses the mesh-only tier in (150MB, 400MB] when the flag is on', () => {
    assert.equal(classifyCacheTier(MAX_SOURCE + 1, on), 'mesh-only');
    assert.equal(classifyCacheTier(MAX_MESH_ONLY, on), 'mesh-only');
  });

  it('never uses the mesh-only tier when the flag is off (no <=150MB regression)', () => {
    assert.equal(classifyCacheTier(MAX_SOURCE + 1, off), 'none');
    assert.equal(classifyCacheTier(MAX_MESH_ONLY, off), 'none');
  });

  it('does not cache files above the mesh-only ceiling even with the flag on', () => {
    assert.equal(classifyCacheTier(MAX_MESH_ONLY + 1, on), 'none');
  });
});

describe('planCacheWrite', () => {
  it('caches the <=150MB tier whether or not the mesh-only tier is enabled', () => {
    for (const opts of [on, off]) {
      assert.deepEqual(planCacheWrite(MAX_SOURCE, opts), { tier: 'source', shouldCache: true });
    }
    assert.deepEqual(planCacheWrite(MIN, on), { tier: 'source', shouldCache: true });
  });

  it('caches the mesh-only tier (150-400MB) while it is enabled', () => {
    assert.deepEqual(planCacheWrite(MAX_SOURCE + 1, on), { tier: 'mesh-only', shouldCache: true });
    assert.deepEqual(planCacheWrite(MAX_MESH_ONLY, on), { tier: 'mesh-only', shouldCache: true });
  });

  it('does not cache (shouldCache=false) when too small, too big, or mesh-only disabled', () => {
    assert.equal(planCacheWrite(MIN - 1, on).shouldCache, false);
    assert.equal(planCacheWrite(MAX_MESH_ONLY + 1, on).shouldCache, false);
    // Kill switch: a 150-400MB file is not cached when the tier is disabled.
    const disabled = planCacheWrite(MAX_SOURCE + 1, off);
    assert.deepEqual(disabled, { tier: 'none', shouldCache: false });
  });
});

describe('decideMeshOnlyCacheHit', () => {
  it('MISSES when the fresh mtime differs from the stored one (a real on-disk edit)', () => {
    assert.equal(
      decideMeshOnlyCacheHit({ storedMtime: 1000, freshMtime: 2000, hasFullHash: true }),
      'miss',
    );
    // Even without a full hash to fall back on, a changed mtime is a miss.
    assert.equal(
      decideMeshOnlyCacheHit({ storedMtime: 1000, freshMtime: 2000, hasFullHash: false }),
      'miss',
    );
  });

  it('SERVES when the mtimes match (then the caller background-revalidates)', () => {
    assert.equal(
      decideMeshOnlyCacheHit({ storedMtime: 1000, freshMtime: 1000, hasFullHash: true }),
      'serve',
    );
    assert.equal(
      decideMeshOnlyCacheHit({ storedMtime: 1000, freshMtime: 1000, hasFullHash: false }),
      'serve',
    );
  });

  it('when mtime is UNAVAILABLE, serves only if a full hash can revalidate (never serve unvalidated)', () => {
    // 0 / undefined mtime = unknown. With a full hash → serve (background check
    // will validate); without one → miss (don't serve unvalidated).
    assert.equal(decideMeshOnlyCacheHit({ storedMtime: 0, freshMtime: 1000, hasFullHash: true }), 'serve');
    assert.equal(decideMeshOnlyCacheHit({ storedMtime: 0, freshMtime: 1000, hasFullHash: false }), 'miss');
    assert.equal(decideMeshOnlyCacheHit({ freshMtime: 1000, hasFullHash: true }), 'serve');
    assert.equal(decideMeshOnlyCacheHit({ hasFullHash: false }), 'miss');
  });
});

describe('decideSourceTierCacheHit', () => {
  it('MISSES when the fresh mtime differs from the stored one (silent-stale reopen closed, #4269)', () => {
    // The defect this gate closes: a byte-length-preserving in-place edit is
    // invisible to the spread-sampled key, so before this gate the source tier
    // served the OLD model unconditionally. Any ordinary edit bumps mtime.
    assert.equal(
      decideSourceTierCacheHit({ storedMtime: 1000, freshMtime: 2000 }),
      'miss',
    );
  });

  it('SERVES when the mtimes match (then the caller background-revalidates the full hash)', () => {
    assert.equal(
      decideSourceTierCacheHit({ storedMtime: 1000, freshMtime: 1000 }),
      'serve',
    );
  });

  it('SERVES on an unknown mtime — softer than the mesh-only rule, by design', () => {
    // This tier serves cached geometry + cached source TOGETHER, so the worst
    // case is stale-but-consistent (the pre-gate behavior for every hit), not
    // the mesh-only tier's chimera — and a `miss` on unknown would
    // mass-invalidate every legacy entry written before the mtime field.
    // `0` counts as unknown, matching decideMeshOnlyCacheHit.
    assert.equal(decideSourceTierCacheHit({ storedMtime: 0, freshMtime: 1000 }), 'serve');
    assert.equal(decideSourceTierCacheHit({ storedMtime: 1000, freshMtime: 0 }), 'serve');
    assert.equal(decideSourceTierCacheHit({ freshMtime: 1000 }), 'serve');
    assert.equal(decideSourceTierCacheHit({}), 'serve');
  });
});

describe('decideCacheLoadOutcome', () => {
  it('SERVES a successful hit that still owns the active model slot', () => {
    assert.equal(
      decideCacheLoadOutcome({ loadSucceeded: true, isStale: false }),
      'serve',
    );
  });

  it('#10888 r4655016554 a load the cache reports superseded (model removed mid-adoption) is STALE, never a miss that reparses', () => {
    assert.equal(decideCacheLoadOutcome({ loadSucceeded: false, isStale: false, superseded: true }), 'stale');
  });

  it('reports MISS (fall through to server/WASM) for an ordinary failed hit', () => {
    // The bounding control for the whole fix: a real cache miss must keep
    // falling through to a fresh parse. An over-eager early return here would
    // silently disable caching's fallback and leave the model unloaded.
    assert.equal(
      decideCacheLoadOutcome({ loadSucceeded: false, isStale: false }),
      'miss',
    );
  });

  it('reports STALE — distinct from a miss — when the load was superseded', () => {
    // `loadFromCache` returns the same `success: false` for a superseded load
    // as for a miss. Collapsing the two sends the superseded load into a full
    // server/WASM reparse of the OLD file while the newer load owns the slot,
    // so the two MUST NOT map to the same outcome.
    assert.equal(
      decideCacheLoadOutcome({ loadSucceeded: false, isStale: true }),
      'stale',
    );
    assert.notEqual(
      decideCacheLoadOutcome({ loadSucceeded: false, isStale: true }),
      decideCacheLoadOutcome({ loadSucceeded: false, isStale: false }),
    );
  });

  it('STALE dominates success: a superseded load never finalizes either', () => {
    // A hit can succeed and *then* be superseded while it resolves. Finalizing
    // it would write the old file's store into the new model's slot.
    assert.equal(
      decideCacheLoadOutcome({ loadSucceeded: true, isStale: true }),
      'stale',
    );
  });
});

describe('#15259 checkCacheSource', () => {
  const A = `${PLACEMENT_IDENTITY_PREFIX}a`, B = `${PLACEMENT_IDENTITY_PREFIX}b`;
  for (const sourceDecoupled of [true, false]) {
    for (const [storedMtime, freshMtime] of [[1234, undefined], [undefined, 1234], [undefined, undefined], [1234, 0], [0, 1234], [NaN, 1234]]) {
      it(`compares the whole file first when a date is unknown (${storedMtime} / ${freshMtime}, decoupled ${sourceDecoupled})`, async () => {
        const opts = { sourceDecoupled, storedMtime, freshMtime, fullSourceHash: A };
        assert.deepEqual(await checkCacheSource(opts, async () => B), { serve: false });
        assert.deepEqual(await checkCacheSource(opts, async () => A), { serve: true, confirmedHash: A });
        // #14860: only a dated file may still show an undated entry that holds its own source.
        const unconfirmed = !sourceDecoupled && storedMtime === undefined && freshMtime === 1234;
        assert.equal((await checkCacheSource({ ...opts, fullSourceHash: undefined }, async () => A)).serve, unconfirmed);
      });
    }
  }

  it('leaves two known equal dates to the background check', async () => {
    const identity = async () => assert.fail('no hash before display');
    assert.deepEqual(await checkCacheSource({ sourceDecoupled: true, storedMtime: 1, freshMtime: 1, fullSourceHash: A }, identity),
      { serve: true, revalidateAgainst: A });
  });
});
