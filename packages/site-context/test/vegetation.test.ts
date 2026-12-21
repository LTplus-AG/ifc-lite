/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The vegetation layer: VECTOR25 hedges draped as ribbons, and what it reports. */

import type { Feature } from '@ifc-lite/geodata-ch';
import { describe, expect, it } from 'vitest';
import { buildSiteContext } from '../src/build.js';
import { DENSIFY_STEP } from '../src/parcel-mesh.js';
import {
  buildSwissContextFromPlan,
  contextSnapshotFromSiteContext,
  decodeContextSnapshotGlb,
  decodeSiteContextGlb,
  encodeContextSnapshotGlb,
  encodeSiteContextGlb,
  planSwissContextAtSite,
} from '../src/index.js';
import { paraboloid, plane, stubGeodata, type StubOptions } from './stub-geodata.js';

const CENTRE = { x: 2_600_000, y: 1_200_000 };
const RADIUS = 30;
const LAYER = 'ch.swisstopo.vec25-heckenbaeume';

function hedge(id: number, coordinates: number[][], length = 40): Feature {
  return { id: String(id), layer: LAYER, geometry: { type: 'MultiLineString', coordinates: [coordinates] }, properties: { length, label: length } };
}

async function vegetation(opts: StubOptions = {}, layers: Array<'vegetation' | 'terrain'> = ['vegetation']) {
  const geodata = stubGeodata(opts);
  const doc = await buildSiteContext({ centre: CENTRE, radius: RADIUS, layers, resolution: 0.5, geodata });
  return { layer: doc.layers.find((l) => l.kind === 'vegetation')!, doc, geodata };
}

const worldOf = (f: { origin: number[]; mesh: { positions: Float32Array } | null }) => {
  const p = f.mesh!.positions;
  const out: number[][] = [];
  for (let i = 0; i < p.length; i += 3) out.push([f.origin[0] + p[i], f.origin[1] + p[i + 1], f.origin[2] + p[i + 2]]);
  return out;
};

/** The mesh's world triangles. */
const trianglesOf = (f: { origin: number[]; mesh: { positions: Float32Array; indices: Uint32Array } | null }) => {
  const w = worldOf(f);
  const ix = f.mesh!.indices;
  const out: number[][][] = [];
  for (let t = 0; t < ix.length; t += 3) out.push([w[ix[t]], w[ix[t + 1]], w[ix[t + 2]]]);
  return out;
};

/** The surface height at q of every triangle that covers q seen from above. */
const heightsAt = (f: Parameters<typeof trianglesOf>[0], q: number[]) =>
  trianglesOf(f).flatMap(([a, b, c]) => {
    const d = cross(a, b, c);
    if (d === 0) return [];
    const u = ((q[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (q[1] - a[1])) / d;
    const v = ((b[0] - a[0]) * (q[1] - a[1]) - (q[0] - a[0]) * (b[1] - a[1])) / d;
    return u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9 ? [a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2])] : [];
  });

/** Twice the signed area of (a, b, p) seen from above: positive when counter-clockwise. */
const cross = (a: number[], b: number[], p: number[]) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

describe('vegetation layer', () => {
  it('retains an existing VECTOR25 hedge through Swiss planning and worldwide snapshot replay (#13091)', async () => {
    const features = [hedge(7, [[CENTRE.x - 10, CENTRE.y], [CENTRE.x + 10, CENTRE.y]])];
    const layers = ['vegetation'] as const;
    const plan = await planSwissContextAtSite(CENTRE, RADIUS, [...layers]);
    const doc = await buildSwissContextFromPlan(plan, {
      centre: CENTRE, radius: RADIUS, layers: [...layers], resolution: 0.5,
      geodata: stubGeodata({ features }),
    });
    const bytes = await encodeContextSnapshotGlb(contextSnapshotFromSiteContext(doc));
    const replay = await decodeContextSnapshotGlb(bytes);
    const [layer] = replay.layers;
    expect(layer.kind).toBe('vegetation');
    expect(layer.features[0].id).toBe('vegetation:7');
    expect(layer.features[0].mesh?.indices.length).toBeGreaterThan(0);
  });

  it('drapes a hedge 0.1 m above the terrain as a 1 m ribbon, without inventing anything', async () => {
    const { layer, geodata } = await vegetation({ height: paraboloid, features: [hedge(7, [[CENTRE.x - 10, CENTRE.y], [CENTRE.x + 10, CENTRE.y]], 20)] });
    expect(geodata.calls.filter((c) => c.startsWith('features'))).toEqual([`features ${LAYER} ${CENTRE.x - RADIUS},${CENTRE.y - RADIUS},${CENTRE.x + RADIUS},${CENTRE.y + RADIUS}`]);
    expect(layer.features).toHaveLength(1);
    const f = layer.features[0];
    expect(f).toMatchObject({ id: 'vegetation:7', ifcType: 'IfcGeographicElement' });
    expect(f.attributes).toMatchObject({ length: 20, ribbonWidth: 1 });
    for (const k of ['species', 'height', 'treeType']) expect(f.attributes).not.toHaveProperty(k);
    const pts = worldOf(f);
    expect(pts.length).toBeGreaterThan(20);
    for (const [x, y, z] of pts) {
      // On an edge of the 1 m ribbon, or on its centre line.
      expect(Math.min(Math.abs(Math.abs(y - CENTRE.y) - 0.5), Math.abs(y - CENTRE.y))).toBeLessThan(1e-6);
      expect(Math.abs(z - (paraboloid(x, y) + 0.1))).toBeLessThan(1e-3);
    }
    expect(f.mesh!.indices.length % 3).toBe(0);
    expect(layer.complete).toBe(true);
    expect(layer.attribution.map((a) => a.datasetId)).toEqual(['vector25']);
    expect(layer.issues.map((i) => i.code)).toEqual(['vegetation-data-status']);
  });

  it('never folds or spikes and fills the outside of bends, at a corner, a hairpin, a zigzag or a repeated vertex', async () => {
    const x = CENTRE.x;
    const y = CENTRE.y;
    const shapes = [
      hedge(13, [[x - 10, y], [x, y], [x, y + 10]], 20),
      hedge(14, [[x - 10, y - 5], [x - 10, y - 5], [x + 10, y - 5]], 20),
      hedge(15, [[x - 10, y + 12], [x, y + 12], [x - 10, y + 13.5]], 20),
      hedge(16, Array.from({ length: 30 }, (_, i) => [x - 15 + 0.3 * i, y - 15 + (i % 2) * 0.3]), 9),
      hedge(21, [[x - 10, y + 20], [x, y + 20], [x - 10, y + 20]], 20),
    ];
    const { layer } = await vegetation({ features: shapes });
    expect(layer.features.map((f) => f.id)).toEqual(shapes.map((f) => `vegetation:${f.id}`));
    const segDist = (p: number[], a: number[], b: number[]) => {
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
    };
    layer.features.forEach((f, n) => {
      const line = (shapes[n].geometry as { coordinates: number[][][] }).coordinates[0];
      const pts = worldOf(f);
      const dists = (p: number[]) => line.slice(1).map((q, i) => segDist(p, line[i], q));
      for (const p of pts) {
        // Within half the width of the line (no spike), and either a join apex on the line or exactly
        // half the width from some segment, as quad corners and join tips are (the ribbon never narrows).
        expect(Math.min(...dists(p))).toBeLessThanOrEqual(0.5 + 1e-5);
        expect(Math.min(...dists(p)) < 1e-5 || dists(p).some((d) => Math.abs(d - 0.5) < 1e-5)).toBe(true);
      }
      // Every triangle is counter-clockwise from above with real area: no fold, no zero-width sliver.
      const ix = f.mesh!.indices;
      // Every shape draws something, so the winding check below cannot pass on an empty mesh.
      expect(ix.length).toBeGreaterThan(0);
      for (let i = 0; i < ix.length; i += 3) {
        const [a, b, c] = [pts[ix[i]], pts[ix[i + 1]], pts[ix[i + 2]]];
        expect(cross(a, b, c)).toBeGreaterThan(1e-6);
      }
    });
    const covered = (f: (typeof layer.features)[number], p: number[]) => {
      const pts = worldOf(f);
      const ix = f.mesh!.indices;
      for (let i = 0; i < ix.length; i += 3) {
        const [a, b, c] = [pts[ix[i]], pts[ix[i + 1]], pts[ix[i + 2]]];
        if (cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0) return true;
      }
      return false;
    };
    // The outer corner of the left turn east-then-north lies south-east of the bend point.
    expect(covered(layer.features[0], [x + 0.2, y - 0.2])).toBe(true);
    expect(covered(layer.features[0], [x + 0.4, y - 0.1])).toBe(true);
    // The line that doubles back gets a cap past its turning point.
    expect(covered(layer.features[4], [x + 0.3, y + 20])).toBe(true);
  });

  it('keeps and drops the same hedges with or without terrain to drape on', async () => {
    const features = [
      hedge(19, [[CENTRE.x + 40, CENTRE.y], [CENTRE.x + 60, CENTRE.y]]),
      // Passes just outside the north-east corner: its box overlaps the site, the line does not.
      hedge(22, [[CENTRE.x + 25.5, CENTRE.y + 35], [CENTRE.x + 35, CENTRE.y + 25.5]], 13),
      hedge(20, [[CENTRE.x - 5, CENTRE.y], [CENTRE.x + 5, CENTRE.y]], 10),
    ];
    expect((await vegetation({ features })).layer.features.map((f) => f.id)).toEqual(['vegetation:20']);
    const geodata = {
      ...stubGeodata({ features }),
      elevationGrid: async () => {
        throw new Error('down');
      },
    };
    const doc = await buildSiteContext({ centre: CENTRE, radius: RADIUS, layers: ['vegetation'], resolution: 0.5, geodata });
    const layer = doc.layers[0];
    expect(layer.features.map((f) => [f.id, f.mesh])).toEqual([['vegetation:20', null]]);
    expect(layer.issues.map((i) => i.code)).toContain('vegetation-not-draped');
    // Nothing on the site: nothing to warn about.
    const offSite = { ...stubGeodata({ features: features.slice(0, 2) }), elevationGrid: geodata.elevationGrid };
    const empty = await buildSiteContext({ centre: CENTRE, radius: RADIUS, layers: ['vegetation'], resolution: 0.5, geodata: offSite });
    expect(empty.layers[0].issues.map((i) => i.code)).not.toContain('vegetation-not-draped');
  });

  it('leaves out a bend join whose tip lies over missing terrain and says so, at an open bend or a closed ring\'s start (#13364)', async () => {
    const { x, y } = CENTRE;
    // Bends off the 0.5 m grid, so one missing node touches only the join tip's cell.
    const p = [x + 0.2, y + 0.2];
    const cases = [
      // Open, east then north: the tip is south-east of the bend; node (x + 1, y - 0.5).
      { line: [[x - 10, p[1]], p, [p[0], y + 10]], tip: [p[0] + 0.5 * Math.SQRT1_2, p[1] - 0.5 * Math.SQRT1_2], node: [x + 1, y - 0.5] },
      // Closed, starting at p, east first: the start corner's tip is south-west; node (x - 0.5, y - 0.5).
      { line: [p, [p[0] + 10, p[1]], [p[0] + 10, p[1] + 10], [p[0], p[1] + 10], p], tip: [p[0] - 0.5 * Math.SQRT1_2, p[1] - 0.5 * Math.SQRT1_2], node: [x - 0.5, y - 0.5] },
    ];
    for (const { line, tip, node } of cases) {
      const { layer } = await vegetation({ noData: (nx, ny) => Math.hypot(nx - node[0], ny - node[1]) < 0.1, features: [hedge(26, line, 20)] });
      expect(worldOf(layer.features[0]).some((q) => Math.hypot(q[0] - tip[0], q[1] - tip[1]) < 1e-3), `tip ${tip}`).toBe(false);
      // Only the join: no segment is lost with it.
      expect(layer.issues.find((i) => i.code === 'vegetation-undraped-joins')?.count).toBe(1);
      expect(layer.issues.map((i) => i.code)).not.toContain('vegetation-undraped-segments');
      expect(layer.complete).toBe(false);
    }
    // Over terrain each tip takes its own height on the slope, more than toBeCloseTo's 0.5 mm off the bend's (#13364).
    for (const { line, tip } of cases) {
      const { layer: draped } = await vegetation({ features: [hedge(26, line, 20)] });
      const drapedTip = worldOf(draped.features[0]).find((q) => Math.hypot(q[0] - tip[0], q[1] - tip[1]) < 1e-3);
      expect(Math.abs(plane(tip[0], tip[1]) - plane(p[0], p[1]))).toBeGreaterThan(0.002);
      expect(drapedTip?.[2], `tip ${tip}`).toBeCloseTo(plane(tip[0], tip[1]) + 0.1, 3);
    }
  });

  it('places centre-line vertices at most DENSIFY_STEP apart along a straight hedge', async () => {
    const { x, y } = CENTRE;
    const { layer } = await vegetation({ features: [hedge(27, [[x - 10, y], [x + 10, y]], 20)] });
    const xs = worldOf(layer.features[0]).filter((q) => Math.abs(q[1] - y) < 1e-6).map((q) => q[0]).sort((a, b) => a - b);
    expect([xs[0], xs[xs.length - 1]]).toEqual([x - 10, x + 10]);
    const gaps = xs.slice(1).map((v, i) => v - xs[i]);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(DENSIFY_STEP + 1e-6);
  });

  // Overflow and hang cases (#13364).
  it('clips a long segment to the site and leaves out features with absurd coordinates', async () => {
    const { x, y } = CENTRE;
    const { layer } = await vegetation({
      features: [
        hedge(24, [[x - 10, y], [x + 5e6, y]], 5e6),
        hedge(25, [[x - 10, y + 5], [x, y + 5], [x, Infinity]], 20),
        // Finite, but a difference of two such coordinates overflows to Infinity.
        hedge(27, [[-1.5e308, y - 5], [1.5e308, y - 5]], 0),
        // Just past the 1e7 m bound, on the negative side too.
        hedge(28, [[x - 10, y - 8], [1e7 + 1, y - 8]], 0),
        hedge(29, [[x - 10, y - 9], [-1e7 - 1, y - 9]], 0),
        // A malformed vertex.
        hedge(30, [[x - 10, y - 10], null as unknown as number[]], 0),
        // Just inside the bound: kept and clipped.
        hedge(31, [[x - 10, y - 12], [1e7, y - 12]], 0),
      ],
    });
    expect(layer.features.map((f) => f.id)).toEqual(['vegetation:24', 'vegetation:31']);
    const pts = worldOf(layer.features[0]);
    expect(pts.every((p) => p.every(Number.isFinite))).toBe(true);
    const xs = pts.map((p) => p[0]);
    expect(Math.max(...xs)).toBeLessThanOrEqual(x + RADIUS);
    expect(Math.min(...xs)).toBeLessThanOrEqual(x - 9.5);
    expect(layer.issues.find((i) => i.code === 'vegetation-unsupported-geometry')?.count).toBe(5);
  });

  it('counts a line of identical vertices as unusable instead of dropping it silently', async () => {
    const { layer } = await vegetation({ features: [hedge(17, [[CENTRE.x, CENTRE.y], [CENTRE.x, CENTRE.y]], 0)] });
    expect(layer.features).toEqual([]);
    expect(layer.issues.find((i) => i.code === 'vegetation-unsupported-geometry')?.count).toBe(1);
  });

  it('joins a closed hedge at its start corner too, whichever vertex it starts at and either way round (#13364)', async () => {
    const [x, y] = [CENTRE.x, CENTRE.y];
    const corners = [[x - 5, y - 5], [x + 5, y - 5], [x + 5, y + 5], [x - 5, y + 5]];
    // 20 cm outside a corner, on its diagonal: only a bend join covers it.
    const outside = ([cx, cy]: number[]) => [cx + 0.2 * Math.sign(cx - x), cy + 0.2 * Math.sign(cy - y)];
    for (const ring of [corners, [...corners].reverse()]) {
      for (let r = 0; r < 4; r++) {
        const open = [...ring.slice(r), ...ring.slice(0, r)];
        const { layer } = await vegetation({ features: [hedge(40 + r, [...open, open[0]])] });
        expect(layer.complete).toBe(true);
        for (const c of corners) expect(heightsAt(layer.features[0], outside(c)), `start ${open[0]}, corner ${c}`).not.toHaveLength(0);
        // The closing bend shares one centre vertex, as every other bend does.
        expect(worldOf(layer.features[0]).filter(([px, py]) => Math.hypot(px - open[0][0], py - open[0][1]) < 1e-6)).toHaveLength(1);
      }
    }
    // Clipped by the site: the start corner is inside, the far one is not, so the ring comes back in as a second run.
    const far = [[x + 20, y + 20], [x + 40, y + 20], [x + 40, y + 40], [x + 20, y + 40]];
    for (const ring of [far, [far[0], ...far.slice(1).reverse()]]) {
      const { layer } = await vegetation({ features: [hedge(50, [...ring, ring[0]])] });
      expect(heightsAt(layer.features[0], [x + 19.8, y + 19.8])).not.toHaveLength(0);
    }
  });

  it('keeps only the part of a crossing hedge inside the site, with no issue for the rest', async () => {
    const { layer } = await vegetation({ features: [hedge(8, [[CENTRE.x - 100, CENTRE.y + 5], [CENTRE.x + 100, CENTRE.y + 5]], 200)] });
    const xs = worldOf(layer.features[0]).map((p) => p[0]);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(CENTRE.x - RADIUS);
    expect(Math.min(...xs)).toBeLessThan(CENTRE.x - RADIUS + 1.5);
    expect(Math.max(...xs)).toBeLessThanOrEqual(CENTRE.x + RADIUS);
    expect(Math.max(...xs)).toBeGreaterThan(CENTRE.x + RADIUS - 1.5);
    expect(layer.complete).toBe(true);
  });

  it('breaks the ribbon over missing terrain and says so', async () => {
    const { layer } = await vegetation({
      noData: (x) => x > CENTRE.x,
      features: [hedge(10, [[CENTRE.x - 10, CENTRE.y], [CENTRE.x + 10, CENTRE.y]], 20)],
    });
    const issue = layer.issues.find((i) => i.code === 'vegetation-undraped-segments');
    expect(issue?.count).toBeGreaterThan(0);
    // A straight hedge has no bends, so no join is counted with the segments.
    expect(layer.issues.map((i) => i.code)).not.toContain('vegetation-undraped-joins');
    expect(layer.complete).toBe(false);
    for (const [x] of worldOf(layer.features[0])) expect(x).toBeLessThanOrEqual(CENTRE.x);
  });

  it('reports a truncated query, a failed one, and an unsupported geometry', async () => {
    const truncated = await vegetation({ featuresTruncated: true });
    expect(truncated.layer.issues.map((i) => i.code)).toContain('vegetation-truncated');
    expect(truncated.layer.complete).toBe(false);

    const failed = await vegetation({ featuresFail: true });
    expect(failed.layer.issues[0]).toMatchObject({ code: 'vegetation-fetch-failed', severity: 'error' });

    const point: Feature = { id: '11', layer: LAYER, geometry: { type: 'Point', coordinates: [CENTRE.x, CENTRE.y] }, properties: {} };
    const odd = await vegetation({ features: [point] });
    expect(odd.layer.issues.find((i) => i.code === 'vegetation-unsupported-geometry')?.count).toBe(1);
  });

  it('reports an issue instead of failing when the client has no features() lookup', async () => {
    const geodata = stubGeodata();
    const { features: _omit, ...withoutFeatures } = geodata;
    const doc = await buildSiteContext({ centre: CENTRE, radius: RADIUS, layers: ['vegetation'], resolution: 0.5, geodata: withoutFeatures });
    expect(doc.layers[0].issues[0]).toMatchObject({ code: 'vegetation-unavailable', severity: 'error' });
  });

  it('reads the terrain grid for vegetation alone and sets H0 from it', async () => {
    const { doc } = await vegetation({ height: paraboloid });
    expect(doc.originHeight?.terrainHeight).toBe(600);
  });

  // #13364.
  it('shares one centre vertex at a bend, so a slope across the turn leaves no vertical gap', async () => {
    const { x, y } = CENTRE;
    const { layer } = await vegetation({ height: (_x, wy) => 500 + 0.6 * Math.abs(wy - y), features: [hedge(32, [[x - 5, y], [x, y], [x, y + 5]], 10)] });
    // The bend point, and points on the edges the fan shares with the incoming and outgoing quads.
    for (const q of [[x, y], [x, y - 0.25], [x + 0.25, y]]) {
      const zs = heightsAt(layer.features[0], q);
      expect(zs.length).toBeGreaterThan(1);
      expect(Math.max(...zs) - Math.min(...zs)).toBeLessThan(1e-3);
    }
  });

  it('drops a bend triangle that has no area seen from above once its positions are float32', async () => {
    const { x, y } = CENTRE;
    const path = [[-4900, -4900], [4710.1, 4800], [4800.1, 4800], [4890.1, 4800.1]].map(([dx, dy]) => [x + dx, y + dy]);
    const doc = await buildSiteContext({ centre: CENTRE, radius: 5000, layers: ['vegetation'], resolution: 'auto', geodata: stubGeodata({ features: [hedge(33, path, 14000)] }) });
    const f = doc.layers[0].features[0];
    const p = f.mesh!.positions;
    const ix = f.mesh!.indices;
    for (let t = 0; t < ix.length; t += 3) {
      const [a, b, c] = [ix[t], ix[t + 1], ix[t + 2]].map((i) => [p[3 * i], p[3 * i + 1]]);
      expect(cross(a, b, c)).not.toBe(0);
    }
  });

  it('stops at the triangle cap before allocating more, and says the layer is incomplete', async () => {
    const { x, y } = CENTRE;
    // Twelve 11-vertex zigzags across a 5 km site: about 400 000 triangles each without a cap.
    const zigzag = (id: number) => hedge(id, Array.from({ length: 11 }, (_, k) => [x - 4990 + k * 998 + id, y + (k % 2 === 0 ? -4990 : 4990)]), 100_000);
    const doc = await buildSiteContext({ centre: CENTRE, radius: 5000, layers: ['vegetation'], resolution: 'auto', geodata: stubGeodata({ features: Array.from({ length: 12 }, (_, i) => zigzag(i)) }) });
    const layer = doc.layers[0];
    const triangles = layer.features.reduce((n, f) => n + (f.mesh ? f.mesh.indices.length / 3 : 0), 0);
    // The documented cap, independent of the source constant.
    expect(triangles).toBeLessThanOrEqual(2_000_000);
    expect(triangles).toBeGreaterThan(1_000_000);
    const cap = layer.issues.find((i) => i.code === 'vegetation-triangle-cap');
    expect(cap?.count).toBeGreaterThan(0);
    expect(layer.complete).toBe(false);
  });

  it('round-trips through the GLB', async () => {
    const { doc } = await vegetation({ features: [hedge(12, [[CENTRE.x - 5, CENTRE.y], [CENTRE.x + 5, CENTRE.y]], 10)] }, ['terrain', 'vegetation']);
    const back = decodeSiteContextGlb(encodeSiteContextGlb(doc));
    const veg = back.layers.find((l) => l.kind === 'vegetation')!;
    expect(veg.features.map((f) => f.id)).toEqual(['vegetation:12']);
    expect(Array.from(veg.features[0].mesh!.positions)).toEqual(Array.from(doc.layers[1].features[0].mesh!.positions));
  });
});
