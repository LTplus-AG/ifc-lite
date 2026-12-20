/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it } from 'vitest';
import { TilesetCameraSession, type CameraSessionFeature } from './camera-session.js';
import { buildB3dm, mapFetch, quadGlb, regionRad } from '../test/support.js';

const url = 'https://tiles.example/tileset.json';
const region = { west: 7, south: 46, east: 8, north: 47 };
function source() {
  const root = { asset: { version: '1.0', tilesetVersion: 'fixed-test-release' }, geometricError: 100,
    root: { boundingVolume: { region: regionRad(region.west, region.south, region.east, region.north) }, geometricError: 100, refine: 'REPLACE',
      content: { uri: 'coarse.b3dm' }, children: [{ boundingVolume: { region: regionRad(region.west, region.south, region.east, region.north) }, geometricError: 0, content: { uri: 'fine.b3dm' } }] } };
  const tile = (names: string[]) => buildB3dm({ featureTable: { BATCH_LENGTH: 2 }, batchTable: { name: names }, glb: quadGlb() });
  return mapFetch({ [url]: new TextEncoder().encode(JSON.stringify(root)),
    'https://tiles.example/coarse.b3dm': tile(['a', 'b']), 'https://tiles.example/fine.b3dm': tile(['a', 'c']) });
}

describe('bounded camera sessions', () => {
  it('replays twenty replacements with stable IDs, bounded residency/cache and disposal', async () => {
    let resident: readonly CameraSessionFeature[] = [];
    const session = new TilesetCameraSession({ url, identityProperty: 'name', fetch: source(), featureFilter: 'tiles',
      maxRequests: 3, maxResidentBytes: 4096, maxCacheBytes: 8192 }, { replace: next => { resident = next; } });
    for (let i = 0; i < 20; i++) {
      expect((await session.update(region, i % 2 ? 0 : 101)).state).toBe('adopted');
      expect(session.localId('a')).toBe(1);
      expect(resident.length).toBe(2);
      expect(session.stats.residentBytes).toBeLessThanOrEqual(4096);
      expect(session.stats.cacheBytes).toBeLessThanOrEqual(8192);
    }
    expect(session.stats.requests).toBe(3);
    expect(session.stats.allocatedIds).toBe(3);
    const first = session.localId('b');
    await session.update(region, 101);
    expect(session.localId('b')).toBe(first);
    session.dispose();
    expect(resident).toEqual([]);
    expect(session.stats.residentBytes + session.stats.cacheBytes + session.stats.allocatedIds).toBe(0);
    await expect(session.update(region)).rejects.toThrow('disposed');
  });

  it('retains the coarse parent on cumulative network or identity exhaustion', async () => {
    // Each canonical key '["name","a"]' has length 12 -> 12*2 + 64 = 88 bytes; 2 keys = 176 bytes.
    for (const cap of [{ maxRequests: 2 }, { maxEntityIds: 2 }, { maxIdentityBytes: 176 }]) {
      let keys: string[] = [];
      const session = new TilesetCameraSession({ url, identityProperty: 'name', fetch: source(), featureFilter: 'tiles', ...cap },
        { replace: next => { keys = next.map(item => item.key); } });
      expect((await session.update(region, 101)).state).toBe('adopted');
      expect((await session.update(region, 0)).state).toBe('retained');
      expect(keys).toEqual(['["name","a"]', '["name","b"]']);
      expect(session.localId('c')).toBeUndefined();
      session.dispose();
    }
  });

  it('distinguishes typed numeric and string identities across eviction and rejects mismatched identity config', async () => {
    expect(() => new TilesetCameraSession(
      { url, identityProperty: 'name', metadataIdentityProperty: 'other', fetch: source() },
      { replace: () => {} },
    )).toThrow(/metadataIdentityProperty/);

    const root = {
      asset: { version: '1.0' }, geometricError: 100,
      root: {
        boundingVolume: { region: regionRad(region.west, region.south, region.east, region.north) },
        geometricError: 100, refine: 'REPLACE', content: { uri: 'coarse.b3dm' },
        children: [{
          boundingVolume: { region: regionRad(region.west, region.south, region.east, region.north) },
          geometricError: 0, content: { uri: 'fine.b3dm' },
        }],
      },
    };
    const tile = (ids: Array<string | number>) => buildB3dm({ featureTable: { BATCH_LENGTH: 2 }, batchTable: { gid: ids }, glb: quadGlb() });
    const typedFetch = mapFetch({
      [url]: new TextEncoder().encode(JSON.stringify(root)),
      'https://tiles.example/coarse.b3dm': tile([1, '2']),
      'https://tiles.example/fine.b3dm': tile(['1', 2]),
    });

    let displayed: readonly CameraSessionFeature[] = [];
    const session = new TilesetCameraSession(
      { url, identityProperty: 'gid', fetch: typedFetch, featureFilter: 'tiles' },
      { replace: next => { displayed = next; } },
    );
    expect((await session.update(region, 101)).state).toBe('adopted');
    const num1 = session.localId(1);
    const str2 = session.localId('2');
    expect(num1).toBe(1);
    expect(str2).toBe(2);
    expect(session.localId('1')).toBeUndefined();

    // Replacing view with string '1' and numeric 2 allocates distinct local IDs rather than recycling.
    expect((await session.update(region, 0)).state).toBe('adopted');
    const str1 = session.localId('1');
    const num2 = session.localId(2);
    expect(str1).toBe(3);
    expect(num2).toBe(4);
    expect(displayed.map(f => f.key)).toEqual(['["gid","1"]', '["gid",2]']);

    // Returning to coarse view restores the original typed local IDs stably.
    expect((await session.update(region, 101)).state).toBe('adopted');
    expect(session.localId(1)).toBe(num1);
    expect(session.localId('2')).toBe(str2);
    expect(session.stats.allocatedIds).toBe(4);
    session.dispose();

    // Metadata grouping preserves typed, class- and property-qualified identity records.
    const { groupMetadataFeatures } = await import('./content/metadata-groups.js');
    const mkSurface = (cls: string, val: string | number) => ({
      featureId: 0,
      positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      groups: [{ start: 0, count: 3, node: 0, mesh: 0, primitive: 0 }],
      surfaces: [{ propertyTable: 0, featureId: 0, class: cls, attributes: { gid: val }, groups: [{ start: 0, count: 3, node: 0, mesh: 0, primitive: 0 }] }],
      attributes: { gid: val },
      tile: { url: 'https://tiles.example/t.glb', tilesetUrl: url, tilesetChain: [url], assetVersion: '1.1' },
    });
    const grouped = groupMetadataFeatures([mkSurface('Building', 1), mkSurface('Building', '1'), mkSurface('Bridge', '1')], 'gid');
    expect(grouped).toHaveLength(3);
    expect(grouped.map(f => f.sourceObjectIdentity)).toEqual([
      { property: 'gid', class: 'Building', value: 1 },
      { property: 'gid', class: 'Building', value: '1' },
      { property: 'gid', class: 'Bridge', value: '1' },
    ]);
  });

  it('retains the displayed view when root refetch exhausts the session budget after cache eviction', async () => {
    const rootJson = new TextEncoder().encode(JSON.stringify({
      asset: { version: '1.0' }, geometricError: 100,
      root: {
        boundingVolume: { region: regionRad(region.west, region.south, region.east, region.north) },
        geometricError: 100, refine: 'REPLACE', content: { uri: 'coarse.b3dm' },
        children: [{
          boundingVolume: { region: regionRad(region.west, region.south, region.east, region.north) },
          geometricError: 0, content: { uri: 'fine.b3dm' },
        }],
      },
    }));
    const coarseTile = buildB3dm({ featureTable: { BATCH_LENGTH: 2 }, batchTable: { name: ['a', 'b'] }, glb: quadGlb() });
    const fineTile = buildB3dm({ featureTable: { BATCH_LENGTH: 2 }, batchTable: { name: ['a', 'c'] }, glb: quadGlb() });
    // Cache fits the coarse tile alone but not both root + coarse tile, so root gets evicted on update 1.
    const tightCacheBytes = coarseTile.byteLength + 16;
    expect(rootJson.byteLength + coarseTile.byteLength).toBeGreaterThan(tightCacheBytes);

    let keys: string[] = [];
    const session = new TilesetCameraSession(
      {
        url,
        identityProperty: 'name',
        fetch: mapFetch({
          [url]: rootJson,
          'https://tiles.example/coarse.b3dm': coarseTile,
          'https://tiles.example/fine.b3dm': fineTile,
        }),
        featureFilter: 'tiles',
        maxRequests: 2,
        maxCacheBytes: tightCacheBytes,
      },
      { replace: next => { keys = next.map(item => item.key); } },
    );
    expect((await session.update(region, 101)).state).toBe('adopted');
    expect(keys).toEqual(['["name","a"]', '["name","b"]']);
    const second = await session.update(region, 0);
    expect(second).toEqual({ state: 'retained', reason: 'requests' });
    expect(keys).toEqual(['["name","a"]', '["name","b"]']);
    session.dispose();
  });

  it('does not burn IDs on host admission failure and supersedes queued views', async () => {
    let refuse = true;
    const session = new TilesetCameraSession({ url, identityProperty: 'name', fetch: source(), featureFilter: 'tiles' },
      { replace: () => { if (refuse) throw new Error('host-budget'); } });
    await expect(session.update(region, 101)).rejects.toThrow('host-budget');
    expect(session.stats.allocatedIds).toBe(0);
    refuse = false;
    const old = session.update(region, 101);
    const latest = session.update(region, 0);
    expect((await old).state).toBe('superseded');
    expect((await latest).state).toBe('adopted');
    expect(session.localId('b')).toBeUndefined();
    session.dispose();
  });
});
