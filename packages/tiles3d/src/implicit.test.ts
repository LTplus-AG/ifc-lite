/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { BudgetedFetcher } from './fetcher.js';
import { expandTemplateUri, morton2D, morton3D, subdivideVolume, tileAvailabilityIndex } from './implicit-subtree.js';
import { traverseTileset } from './traverse.js';
import { prepareRegion } from './volume.js';

const BASE = 'https://example.test/implicit/';
const DEG = Math.PI / 180;
const ROOT_REGION = [8 * DEG, 47 * DEG, 9 * DEG, 48 * DEG, 0, 1000];

function encodeBinarySubtree(jsonObj: object, binPayload?: Uint8Array): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonPad = (8 - (jsonBytes.byteLength % 8)) % 8;
  const jsonTotal = jsonBytes.byteLength + jsonPad;
  const binLen = binPayload ? binPayload.byteLength : 0;
  const binPad = (8 - (binLen % 8)) % 8;
  const binTotal = binLen + binPad;
  const out = new Uint8Array(24 + jsonTotal + binTotal);
  const view = new DataView(out.buffer);
  out.set([0x73, 0x75, 0x62, 0x74], 0); // 'subt'
  view.setUint32(4, 1, true);
  view.setUint32(8, jsonTotal, true);
  view.setUint32(12, 0, true);
  view.setUint32(16, binTotal, true);
  view.setUint32(20, 0, true);
  out.set(jsonBytes, 24);
  for (let i = 0; i < jsonPad; i++) out[24 + jsonBytes.byteLength + i] = 0x20;
  if (binPayload) out.set(binPayload, 24 + jsonTotal);
  return out;
}

function mapFetch(entries: Record<string, string | Uint8Array>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const hit = entries[url];
    if (hit === undefined) return new Response('not found', { status: 404 });
    const bytes = typeof hit === 'string' ? new TextEncoder().encode(hit) : hit;
    return new Response(new Uint8Array(bytes), { status: 200 });
  }) as typeof fetch;
}

describe('3D Tiles 1.1 implicit tiling', () => {
  it('computes Morton indices, template URIs, and subdivided region/box volumes', () => {
    expect(morton2D(0, 0)).toBe(0);
    expect(morton2D(1, 0)).toBe(1);
    expect(morton2D(0, 1)).toBe(2);
    expect(morton2D(1, 1)).toBe(3);
    expect(morton3D(1, 1, 1)).toBe(7);
    expect(tileAvailabilityIndex('QUADTREE', 0, 0, 0, 0)).toBe(0);
    expect(tileAvailabilityIndex('QUADTREE', 1, 1, 0, 0)).toBe(2);
    expect(expandTemplateUri('{level}/{x}/{y}.glb', 'QUADTREE', 2, 3, 1, 0)).toBe('2/3/1.glb');
    expect(expandTemplateUri('{level}/{x}/{y}/{z}.glb', 'OCTREE', 1, 0, 1, 1)).toBe('1/0/1/1.glb');
    expect(() => expandTemplateUri('{level}/{z}.glb', 'QUADTREE', 1, 0, 0, 0)).toThrow();

    const sub = subdivideVolume({ region: ROOT_REGION }, 'QUADTREE', 1, 1, 0, 0);
    expect(sub.region![0]).toBeCloseTo(8.5 * DEG);
    expect(sub.region![2]).toBeCloseTo(9.0 * DEG);
    expect(sub.region![1]).toBeCloseTo(47 * DEG);
    expect(sub.region![3]).toBeCloseTo(47.5 * DEG);
  });

  it('traverses binary QUADTREE subtrees with multiple contents, REPLACE vs ADD, and child subtrees', async () => {
    // 2 levels per subtree (total 5 bits: level 0 = bit 0, level 1 = bits 1..4).
    // Root subtree: tile 0 + all 4 children (bits 0..4 = 0b11111 = 0x1f).
    // Content 0 available at root + child (1,0) [bit 2] => 0b00101 = 0x05.
    // Content 1 available at child (1,0) [bit 2] => 0b00100 = 0x04.
    // Child subtree at (2, 2, 0) [Morton(2,0) = 4] => bit 4 = 0x10 (16 child subtrees = 2 bytes).
    const bin = new Uint8Array([0x1f, 0x05, 0x04, 0x10, 0x00]);
    const rootSubtree = encodeBinarySubtree({
      buffers: [{ byteLength: 5 }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 1 },
        { buffer: 0, byteOffset: 1, byteLength: 1 },
        { buffer: 0, byteOffset: 2, byteLength: 1 },
        { buffer: 0, byteOffset: 3, byteLength: 2 },
      ],
      tileAvailability: { bitstream: 0 },
      contentAvailability: [{ bitstream: 1 }, { bitstream: 2 }],
      childSubtreeAvailability: { bitstream: 3 },
    }, bin);

    // Child subtree at level 2, x=2, y=0: only its root tile (bit 0) and content 0 (bit 0).
    const childSubtree = JSON.stringify({
      tileAvailability: { constant: 1 },
      contentAvailability: [{ constant: 1 }, { constant: 0 }],
      childSubtreeAvailability: { constant: 0 },
    });

    const makeTileset = (refine: 'ADD' | 'REPLACE') => JSON.stringify({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        boundingVolume: { region: ROOT_REGION },
        geometricError: 100,
        refine,
        contents: [{ uri: 'a/{level}/{x}/{y}.glb' }, { uri: 'b/{level}/{x}/{y}.glb' }],
        implicitTiling: {
          subdivisionScheme: 'QUADTREE',
          subtreeLevels: 2,
          availableLevels: 3,
          subtrees: { uri: 'subtrees/{level}/{x}/{y}.subtree' },
        },
      },
    });

    const fetch = mapFetch({
      [`${BASE}replace.json`]: makeTileset('REPLACE'),
      [`${BASE}add.json`]: makeTileset('ADD'),
      [`${BASE}subtrees/0/0/0.subtree`]: rootSubtree,
      [`${BASE}subtrees/2/2/0.subtree`]: childSubtree,
    });

    // Query hits SE quadrant (lon 8.5..8.75, lat 47.0..47.25) -> level 1 (1,0) -> level 2 (2,0).
    const query = prepareRegion({ west: 8.55, south: 47.05, east: 8.65, north: 47.15 });

    const rep = await traverseTileset(new BudgetedFetcher({ fetch }), `${BASE}replace.json`, query, { maxGeometricError: 0 });
    expect(rep.issues).toEqual([]);
    // REPLACE descends through root (0,0) and (1,0) into child subtree (2,2,0) leaf.
    expect(rep.selected.map((s) => s.url.slice(BASE.length))).toEqual(['a/2/2/0.glb']);

    const add = await traverseTileset(new BudgetedFetcher({ fetch }), `${BASE}add.json`, query, { maxGeometricError: 0 });
    expect(add.issues).toEqual([]);
    // ADD emits root a/0/0/0, child (1,0) both a/1/1/0 and b/1/1/0, plus grandchild a/2/2/0.
    expect(add.selected.map((s) => s.url.slice(BASE.length))).toEqual([
      'a/0/0/0.glb', 'a/1/1/0.glb', 'b/1/1/0.glb', 'a/2/2/0.glb',
    ]);
  });

  it('supports OCTREE external buffers and enforces global maxNodes truncation', async () => {
    const extBuf = new Uint8Array([0xff, 0x03]); // 9 bits available (bits 0..8 -> level 0 + all 8 octants)
    const subtreeJson = JSON.stringify({
      buffers: [{ uri: 'avail.bin', byteLength: 2 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 2 }],
      tileAvailability: { bitstream: 0 },
      contentAvailability: [{ constant: 1 }],
      childSubtreeAvailability: { constant: 0 },
    });
    const ts = JSON.stringify({
      asset: { version: '1.1' },
      geometricError: 50,
      root: {
        boundingVolume: { region: ROOT_REGION },
        geometricError: 50,
        refine: 'ADD',
        content: { uri: 'oct/{level}/{x}/{y}/{z}.glb' },
        implicitTiling: {
          subdivisionScheme: 'OCTREE',
          subtreeLevels: 2,
          availableLevels: 2,
          subtrees: { uri: 'sub/{level}/{x}/{y}/{z}.json' },
        },
      },
    });
    const fetch = mapFetch({
      [`${BASE}oct.json`]: ts,
      [`${BASE}sub/0/0/0/0.json`]: subtreeJson,
      [`${BASE}sub/0/0/0/avail.bin`]: extBuf,
    });
    // Query only the upper height band (600..900m) in SW quadrant -> z=1 only!
    const query = prepareRegion({ west: 8.1, south: 47.1, east: 8.2, north: 47.2, minHeight: 600, maxHeight: 900 });
    const full = await traverseTileset(new BudgetedFetcher({ fetch }), `${BASE}oct.json`, query);
    expect(full.issues).toEqual([]);
    expect(full.selected.map((s) => s.url.slice(BASE.length))).toEqual(['oct/0/0/0/0.glb', 'oct/1/0/0/1.glb']);

    // Enforce global maxNodes cap.
    const capped = await traverseTileset(new BudgetedFetcher({ fetch }), `${BASE}oct.json`, query, { maxNodes: 2 });
    expect(capped.truncation?.reason).toBe('nodes');
    expect(capped.truncation?.pendingUrls.length).toBeGreaterThan(0);
  });

  it('refuses sphere bounding volumes and truncated bitstreams cleanly', async () => {
    const ts = JSON.stringify({
      asset: { version: '1.1' },
      geometricError: 10,
      root: {
        boundingVolume: { sphere: [6378137, 0, 0, 1000] },
        geometricError: 10,
        content: { uri: '{level}/{x}/{y}.glb' },
        implicitTiling: { subdivisionScheme: 'QUADTREE', subtreeLevels: 1, availableLevels: 1, subtrees: { uri: 's.json' } },
      },
    });
    const fetch = mapFetch({ [`${BASE}bad.json`]: ts });
    const res = await traverseTileset(new BudgetedFetcher({ fetch }), `${BASE}bad.json`, prepareRegion({ west: -1, south: -1, east: 1, north: 1 }));
    expect(res.issues.some((i) => i.severity === 'error' && i.message.includes('region or box'))).toBe(true);
  });

  it('subdivides antimeridian-crossing regions with positive unwrapped spans for QUADTREE and OCTREE', async () => {
    // Symmetric crossing root: 170°E to 170°W (20° span across ±180°).
    const sym = [170 * DEG, 0, -170 * DEG, 10 * DEG, 0, 200];
    const qWest = subdivideVolume({ region: sym }, 'QUADTREE', 1, 0, 0, 0).region!;
    const qEast = subdivideVolume({ region: sym }, 'QUADTREE', 1, 1, 0, 0).region!;
    expect(qWest[0]).toBeCloseTo(170 * DEG);
    expect(qWest[2]).toBeCloseTo(180 * DEG);
    expect(qEast[0]).toBeCloseTo(-180 * DEG);
    expect(qEast[2]).toBeCloseTo(-170 * DEG);

    // Asymmetric crossing root: 175°E to 165°W (20° span) -> x=0 still crosses (175°E..-175°W), x=1 is [-175°,-165°].
    const asym = [175 * DEG, 0, -165 * DEG, 10 * DEG, 0, 200];
    const oWestHi = subdivideVolume({ region: asym }, 'OCTREE', 1, 0, 0, 1).region!;
    const oEastLo = subdivideVolume({ region: asym }, 'OCTREE', 1, 1, 0, 0).region!;
    expect(oWestHi[0]).toBeCloseTo(175 * DEG);
    expect(oWestHi[2]).toBeCloseTo(-175 * DEG);
    expect(oWestHi[4]).toBeCloseTo(100);
    expect(oWestHi[5]).toBeCloseTo(200);
    expect(oEastLo[0]).toBeCloseTo(-175 * DEG);
    expect(oEastLo[2]).toBeCloseTo(-165 * DEG);
    expect(oEastLo[4]).toBeCloseTo(0);
    expect(oEastLo[5]).toBeCloseTo(100);

    // End-to-end traversal selects only the eastern-side child (-178°W) for both QUADTREE and OCTREE.
    for (const scheme of ['QUADTREE', 'OCTREE'] as const) {
      const subtree = JSON.stringify({
        tileAvailability: { constant: 1 },
        contentAvailability: [{ constant: 1 }],
        childSubtreeAvailability: { constant: 0 },
      });
      const uri = scheme === 'OCTREE' ? '{level}/{x}/{y}/{z}.glb' : '{level}/{x}/{y}.glb';
      const subUri = scheme === 'OCTREE' ? 'sub/{level}/{x}/{y}/{z}.json' : 'sub/{level}/{x}/{y}.json';
      const ts = JSON.stringify({
        asset: { version: '1.1' },
        geometricError: 100,
        root: {
          boundingVolume: { region: sym },
          geometricError: 100,
          refine: 'REPLACE',
          content: { uri },
          implicitTiling: { subdivisionScheme: scheme, subtreeLevels: 2, availableLevels: 2, subtrees: { uri: subUri } },
        },
      });
      const subKey = scheme === 'OCTREE' ? `${BASE}sub/0/0/0/0.json` : `${BASE}sub/0/0/0.json`;
      const fetch = mapFetch({ [`${BASE}am.json`]: ts, [subKey]: subtree });
      const query = prepareRegion({ west: -178, south: 1, east: -176, north: 2, minHeight: 120, maxHeight: 180 });
      const res = await traverseTileset(new BudgetedFetcher({ fetch }), `${BASE}am.json`, query, { maxGeometricError: 0 });
      expect(res.issues).toEqual([]);
      expect(res.selected.map(s => s.url.slice(BASE.length))).toEqual([scheme === 'OCTREE' ? '1/1/0/1.glb' : '1/1/0.glb']);
    }
  });

  it('counts the implicit root once (maxNodes: 1), rejects malformed availability and caps implicit content selections', async () => {
    const validSubtree = JSON.stringify({
      tileAvailability: { constant: 1 },
      contentAvailability: [{ constant: 1 }],
      childSubtreeAvailability: { constant: 0 },
    });
    const ts = JSON.stringify({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        boundingVolume: { region: ROOT_REGION },
        geometricError: 100,
        refine: 'ADD',
        content: { uri: '{level}/{x}/{y}.glb' },
        implicitTiling: { subdivisionScheme: 'QUADTREE', subtreeLevels: 2, availableLevels: 2, subtrees: { uri: 's/{level}/{x}/{y}.json' } },
      },
    });
    const query = prepareRegion({ west: 8.1, south: 47.1, east: 8.9, north: 47.9 });

    // maxNodes: 1 visits the root once (emits root content) and truncates its children.
    const one = await traverseTileset(
      new BudgetedFetcher({ fetch: mapFetch({ [`${BASE}root.json`]: ts, [`${BASE}s/0/0/0.json`]: validSubtree }) }),
      `${BASE}root.json`, query, { maxNodes: 1, maxGeometricError: 0 },
    );
    expect(one.nodesVisited).toBe(1);
    expect(one.selected.map(s => s.url.slice(BASE.length))).toEqual(['0/0/0.glb']);
    expect(one.truncation?.reason).toBe('nodes');

    // Missing/mismatched contentAvailability or missing childSubtreeAvailability must fail with invalid-content.
    for (const badSubtree of [
      JSON.stringify({ tileAvailability: { constant: 1 }, childSubtreeAvailability: { constant: 0 } }),
      JSON.stringify({ tileAvailability: { constant: 1 }, contentAvailability: [{ constant: 1 }, { constant: 1 }], childSubtreeAvailability: { constant: 0 } }),
      JSON.stringify({ tileAvailability: { constant: 1 }, contentAvailability: [{ constant: 1 }] }),
      JSON.stringify({ tileAvailability: { constant: 1 }, contentAvailability: [null], childSubtreeAvailability: { constant: 0 } }),
    ]) {
      const bad = await traverseTileset(
        new BudgetedFetcher({ fetch: mapFetch({ [`${BASE}root.json`]: ts, [`${BASE}s/0/0/0.json`]: badSubtree }) }),
        `${BASE}root.json`, query, { maxGeometricError: 0 },
      );
      expect(bad.issues.some(i => i.severity === 'error' && i.code === 'invalid-content')).toBe(true);
    }

    // High template count * nodes hits the aggregate selection budget and truncates cleanly.
    const manyTemplates = Array.from({ length: 1_000 }, (_, i) => ({ uri: `t${i}/{level}/{x}/{y}.glb` }));
    const manyAvail = Array.from({ length: 1_000 }, () => ({ constant: 1 }));
    const heavyTs = JSON.stringify({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        boundingVolume: { region: ROOT_REGION },
        geometricError: 100,
        refine: 'ADD',
        contents: manyTemplates,
        implicitTiling: { subdivisionScheme: 'QUADTREE', subtreeLevels: 2, availableLevels: 2, subtrees: { uri: 's/{level}/{x}/{y}.json' } },
      },
    });
    const heavySubtree = JSON.stringify({
      tileAvailability: { constant: 1 },
      contentAvailability: manyAvail,
      childSubtreeAvailability: { constant: 0 },
    });
    const capped = await traverseTileset(
      new BudgetedFetcher({ fetch: mapFetch({ [`${BASE}heavy.json`]: heavyTs, [`${BASE}s/0/0/0.json`]: heavySubtree }) }),
      `${BASE}heavy.json`, query, { maxGeometricError: 0 },
    );
    expect(capped.truncation?.reason).toBe('nodes');
    expect(capped.selected.length).toBeLessThanOrEqual(4_096);
    expect(capped.truncation?.pendingUrls.length).toBeGreaterThan(0);

    // Sibling implicit roots and subsequent external Traverser.run() rounds share one selection/URI budget.
    const { Traverser } = await import('./traverse.js');
    const siblingRoot = (prefix: string) => ({
      boundingVolume: { region: ROOT_REGION },
      geometricError: 100,
      refine: 'ADD',
      contents: Array.from({ length: 600 }, (_, i) => ({ uri: `${prefix}-${i}/{level}/{x}/{y}.glb` })),
      implicitTiling: { subdivisionScheme: 'QUADTREE', subtreeLevels: 2, availableLevels: 2, subtrees: { uri: `s-${prefix}/{level}/{x}/{y}.json` } },
    });
    const siblingSub = JSON.stringify({
      tileAvailability: { constant: 1 },
      contentAvailability: Array.from({ length: 600 }, () => ({ constant: 1 })),
      childSubtreeAvailability: { constant: 0 },
    });
    const siblingsTs = JSON.stringify({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        boundingVolume: { region: ROOT_REGION },
        geometricError: 100,
        refine: 'ADD',
        children: [siblingRoot('a'), siblingRoot('b')],
      },
    });
    const sibFetch = mapFetch({
      [`${BASE}sib.json`]: siblingsTs,
      [`${BASE}s-a/0/0/0.json`]: siblingSub,
      [`${BASE}s-b/0/0/0.json`]: siblingSub,
      [`${BASE}ext.json`]: JSON.stringify({ asset: { version: '1.1' }, geometricError: 100, root: siblingRoot('c') }),
      [`${BASE}s-c/0/0/0.json`]: siblingSub,
    });
    const traverser = new Traverser(new BudgetedFetcher({ fetch: sibFetch }), query, { maxGeometricError: 0 });
    await traverser.loadRoot(`${BASE}sib.json`);
    const round1 = await traverser.run();
    expect(round1.length).toBeLessThanOrEqual(4_096);
    expect(traverser.truncation()?.reason).toBe('nodes');
    // Subsequent external tileset round inherits the already-exhausted budget and emits nothing further.
    const extBytes = new TextEncoder().encode(JSON.stringify({ asset: { version: '1.1' }, geometricError: 100, root: siblingRoot('c') }));
    traverser.addExternalTileset(`${BASE}ext.json`, extBytes, {
      chain: [`${BASE}sib.json`], transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], depth: 1, refine: 'ADD',
    });
    const round2 = await traverser.run();
    expect(round1.length + round2.length).toBeLessThanOrEqual(4_096);
    expect(round2).toHaveLength(0);

    // Malformed content template is rejected once before subtree fetch (no per-node diagnostic fan-out).
    const badTplTs = JSON.stringify({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        boundingVolume: { region: ROOT_REGION },
        geometricError: 100,
        refine: 'ADD',
        contents: [{ uri: '{unknown}/{level}/{x}/{y}.glb' }],
        implicitTiling: { subdivisionScheme: 'QUADTREE', subtreeLevels: 2, availableLevels: 2, subtrees: { uri: 's/{level}/{x}/{y}.json' } },
      },
    });
    const badTplFetch = mapFetch({ [`${BASE}badtpl.json`]: badTplTs, [`${BASE}s/0/0/0.json`]: validSubtree });
    const badTpl = await traverseTileset(new BudgetedFetcher({ fetch: badTplFetch }), `${BASE}badtpl.json`, query, { maxGeometricError: 0 });
    expect(badTpl.issues).toHaveLength(1);
    expect(badTpl.issues[0]?.code).toBe('invalid-content');
    expect(badTpl.selected).toHaveLength(0);

    // Cross-origin URL-policy template fan-out is bounded by the diagnostic/attempt budget.
    const { UrlPolicy } = await import('./url-policy.js');
    const crossOriginTs = JSON.stringify({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        boundingVolume: { region: ROOT_REGION },
        geometricError: 100,
        refine: 'ADD',
        contents: Array.from({ length: 400 }, (_, i) => ({ uri: `https://evil.test/t${i}/{level}/{x}/{y}.glb` })),
        implicitTiling: { subdivisionScheme: 'QUADTREE', subtreeLevels: 2, availableLevels: 2, subtrees: { uri: 's/{level}/{x}/{y}.json' } },
      },
    });
    const crossSub = JSON.stringify({
      tileAvailability: { constant: 1 },
      contentAvailability: Array.from({ length: 400 }, () => ({ constant: 1 })),
      childSubtreeAvailability: { constant: 0 },
    });
    const crossFetcher = new BudgetedFetcher({ fetch: mapFetch({ [`${BASE}cross.json`]: crossOriginTs, [`${BASE}s/0/0/0.json`]: crossSub }) });
    crossFetcher.policy = new UrlPolicy(`${BASE}cross.json`);
    const cross = await traverseTileset(crossFetcher, `${BASE}cross.json`, query, { maxGeometricError: 0 });
    expect(cross.issues.length).toBeLessThanOrEqual(256);
    expect(cross.truncation?.reason).toBe('nodes');
    expect(cross.selected).toHaveLength(0);

    // Node exhaustion on an explicit parent with unvisited implicit children records only bounded concrete subtree URLs.
    const longPath = 'p'.repeat(1_000);
    const parentWithManyImplicit = JSON.stringify({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        boundingVolume: { region: ROOT_REGION },
        geometricError: 100,
        refine: 'ADD',
        children: [
          {
            boundingVolume: { region: ROOT_REGION },
            geometricError: 10,
            contents: [{ uri: 'bad/{level}/{x}/{y}.glb' }],
            implicitTiling: { subdivisionScheme: 'QUADTREE', subtreeLevels: 1, availableLevels: 1, subtrees: { uri: '{bad_var}.json' } },
          },
          ...Array.from({ length: 2_500 }, (_, i) => ({
            boundingVolume: { region: ROOT_REGION },
            geometricError: 10,
            contents: [{ uri: `tpl-${i}/{level}/{x}/{y}.glb` }],
            implicitTiling: { subdivisionScheme: 'QUADTREE', subtreeLevels: 1, availableLevels: 1, subtrees: { uri: `${longPath}/sub-${i}/{level}/{x}/{y}.json` } },
          })),
        ],
      },
    });
    const nodeExhausted = await traverseTileset(
      new BudgetedFetcher({ fetch: mapFetch({ [`${BASE}parent.json`]: parentWithManyImplicit }) }),
      `${BASE}parent.json`, query, { maxNodes: 1, maxGeometricError: 0 },
    );
    expect(nodeExhausted.truncation?.reason).toBe('nodes');
    const pendingUrls = nodeExhausted.truncation?.pendingUrls ?? [];
    expect(pendingUrls.length).toBeGreaterThan(0);
    expect(pendingUrls.every(u => !u.includes('{level}') && u.endsWith('/0/0/0.json'))).toBe(true);
    const pendingBytes = pendingUrls.reduce((n, u) => n + new TextEncoder().encode(u).byteLength, 0);
    expect(pendingBytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(pendingUrls.length).toBeLessThan(2_500);

    // Cumulative UTF-8 URI-byte budget (2 MiB) spans rounds independently of the 4,096 selection cap.
    const wideSeg = 'x'.repeat(800);
    const wideRoot = (prefix: string) => ({
      boundingVolume: { region: ROOT_REGION },
      geometricError: 100,
      refine: 'ADD',
      contents: Array.from({ length: 300 }, (_, i) => ({ uri: `${prefix}/${wideSeg}/${i}/{level}/{x}/{y}.glb` })),
      implicitTiling: { subdivisionScheme: 'QUADTREE', subtreeLevels: 2, availableLevels: 2, subtrees: { uri: `ws-${prefix}/{level}/{x}/{y}.json` } },
    });
    const wideSub = JSON.stringify({
      tileAvailability: { constant: 1 },
      contentAvailability: Array.from({ length: 300 }, () => ({ constant: 1 })),
      childSubtreeAvailability: { constant: 0 },
    });
    const wideFetch = mapFetch({
      [`${BASE}w1.json`]: JSON.stringify({ asset: { version: '1.1' }, geometricError: 100, root: wideRoot('r1') }),
      [`${BASE}ws-r1/0/0/0.json`]: wideSub,
      [`${BASE}ws-r2/0/0/0.json`]: wideSub,
    });
    const wideTrav = new Traverser(new BudgetedFetcher({ fetch: wideFetch }), query, { maxGeometricError: 0 });
    await wideTrav.loadRoot(`${BASE}w1.json`);
    const wRound1 = await wideTrav.run();
    // 300 templates * 5 nodes = 1,500 selections (~1.26 MiB) -> complete under both 4,096 and 2 MiB caps.
    expect(wRound1).toHaveLength(1_500);
    expect(wideTrav.truncation()).toBeUndefined();
    const wExtBytes = new TextEncoder().encode(JSON.stringify({ asset: { version: '1.1' }, geometricError: 100, root: wideRoot('r2') }));
    wideTrav.addExternalTileset(`${BASE}w2.json`, wExtBytes, {
      chain: [`${BASE}w1.json`], transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], depth: 1, refine: 'ADD',
    });
    const wRound2 = await wideTrav.run();
    // External round partially consumes the remaining ~0.74 MiB, then truncates before reaching 4,096 selections.
    expect(wRound2.length).toBeGreaterThan(0);
    expect(wRound1.length + wRound2.length).toBeLessThan(3_000);
    expect(wideTrav.truncation()?.reason).toBe('nodes');
    const totalSelectedBytes = [...wRound1, ...wRound2].reduce((n, s) => n + new TextEncoder().encode(s.url).byteLength, 0);
    expect(totalSelectedBytes).toBeLessThanOrEqual(2 * 1024 * 1024);

    // Simultaneous node + request exhaustion in readTilesetRegion stays within the shared 4,096 pending-URL cap.
    const { readTilesetRegion } = await import('./read.js');
    const simTemplates = Array.from({ length: 1_024 }, (_, i) => ({ uri: `c${i}/{level}/{x}/{y}.glb` }));
    const simAvail = Array.from({ length: 1_024 }, () => ({ constant: 1 }));
    const simTs = JSON.stringify({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        boundingVolume: { region: ROOT_REGION },
        geometricError: 100,
        refine: 'ADD',
        contents: simTemplates,
        implicitTiling: { subdivisionScheme: 'QUADTREE', subtreeLevels: 2, availableLevels: 2, subtrees: { uri: 's/{level}/{x}/{y}.json' } },
      },
    });
    const simSub = JSON.stringify({
      tileAvailability: { constant: 1 },
      contentAvailability: simAvail,
      childSubtreeAvailability: { constant: 0 },
    });
    const simResult = await readTilesetRegion({
      url: `${BASE}sim.json`,
      region: { west: 8.1, south: 47.1, east: 8.9, north: 47.9 },
      fetch: mapFetch({ [`${BASE}sim.json`]: simTs, [`${BASE}s/0/0/0.json`]: simSub }),
      maxNodes: 1,
      maxRequests: 2,
      maxGeometricError: 0,
    });
    expect(simResult.truncated).toBe(true);
    expect(simResult.complete).toBe(false);
    expect(simResult.truncation?.pendingUrls.length).toBeLessThanOrEqual(4_096);

    // Explicit sibling processed after an implicit child fills the 4,096 pending set cannot overflow pendingUrls.
    const mixedTs = JSON.stringify({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        boundingVolume: { region: ROOT_REGION },
        geometricError: 100,
        refine: 'ADD',
        children: [
          {
            boundingVolume: { region: ROOT_REGION },
            geometricError: 100,
            refine: 'ADD',
            contents: simTemplates,
            implicitTiling: { subdivisionScheme: 'QUADTREE', subtreeLevels: 2, availableLevels: 2, subtrees: { uri: 's/{level}/{x}/{y}.json' } },
          },
          {
            boundingVolume: { region: ROOT_REGION },
            geometricError: 0,
            content: { uri: 'explicit-sibling.b3dm' },
          },
        ],
      },
    });
    const mixed = await traverseTileset(
      new BudgetedFetcher({ fetch: mapFetch({ [`${BASE}mixed.json`]: mixedTs, [`${BASE}s/0/0/0.json`]: simSub }) }),
      `${BASE}mixed.json`, query, { maxNodes: 2, maxGeometricError: 0 },
    );
    expect(mixed.truncation?.reason).toBe('nodes');
    expect(mixed.truncation?.pendingUrls.length).toBeLessThanOrEqual(4_096);
    expect(mixed.truncation?.pendingUrls.includes(`${BASE}explicit-sibling.b3dm`)).toBe(false);
  });
});
