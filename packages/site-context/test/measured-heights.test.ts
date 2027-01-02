/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Buildings whose source states no height, measured on a surface model over the ground they are set on. */

import { describe, expect, it } from 'vitest';
import { contextSnapshotFromFootprintIntermediate, decodeContextSnapshotGlb, encodeContextSnapshotGlb, type CityModelData, type MeasuredSurface } from '../src/index.js';

type Building = { id: string; height?: number | null; above?: number; lon?: number; parents?: string[]; children?: string[] };
const GROUND = 410;

/** Each outline is about 38 m by 56 m, with its south-western corner at `lon`, 47° N. */
function model(buildings: Building[]): CityModelData {
  return {
    version: '2.0', complete: true, diagnostics: [],
    metadata: { artifact_kind: 'context-footprint-intermediate-v1', horizontal_crs: 'OGC:CRS84', height_reference: 'unknown', massing: 'disabled', trusted_placement: false },
    features: buildings.map(({ id, height = null, above = null, lon = 8, parents = [], children = [] }) => ({
      id, object_type: parents.length ? 'BuildingPart' : 'Building', parents, children, origin: [lon, 47, 0],
      attributes: {
        source_wkb_hex: '010300000000000000', source_height: height, source_min_height: above,
        polygons: [[[[lon, 47], [lon + 0.0005, 47], [lon + 0.0005, 47.0005], [lon, 47.0005], [lon, 47]]]],
      },
      mesh: {
        positions: [0, 0, 0, 0.0005, 0, 0, 0, 0.0005, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2],
        parts: [{ name: 'GroundSurface', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
      },
    })) as CityModelData['features'],
  };
}

interface Asked { id: string; rings: Array<Array<[number, number]>>; height: { kind: string; height_m: number; min_height_m?: number } }

/** Stands in for the massing engine, and keeps what it was asked. */
function engine() {
  const asked: Asked[] = [];
  const extrude = (json: string) => {
    const requests = JSON.parse(json) as Asked[];
    asked.push(...requests);
    return JSON.stringify(requests.map(({ id, rings, height }) => ({
      id, origin: [...rings[0][0], 0], positions: [0, 0, 0, 1, 0, 0, 0, 1, height.height_m], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2],
      parts: [{ name: 'wall', first_index: 0, index_count: 3 }], estimated: height.kind === 'estimated',
      height_provenance: height.kind === 'estimated' ? 'estimated-massing' : 'source-attribute-relative', height_m: height.height_m, min_height_m: height.min_height_m ?? 0,
    })));
  };
  return { asked, extrude };
}

const SURFACE_FRAME: MeasuredSurface['source']['frame'] = {
  crs: 'EPSG:32632', verticalCrs: 'EPSG:5701', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'],
};
const SURFACE_RIGHTS: MeasuredSurface['source']['rights'] = {
  display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow',
};
const SURFACE_ATTRIBUTION: MeasuredSurface['attribution'] = [{
  datasetId: 'test-surface-1m',
  text: '© Test survey 2022. Lidar surface model (first return)',
  licence: 'Open Government Licence v3.0',
  termsUrl: 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
  restrictions: [],
  termsVerifiedOn: '2026-12-23',
}];

const [WEST, NORTH] = [423_900, 5_205_900];
/** A square kilometre at 1 m around the buildings, `heightAt` metres above the ground. */
function surface(heightAt: (x: number, y: number) => number, gaps: string[] = []): MeasuredSurface {
  const side = 1000;
  const values = Float32Array.from({ length: side * side }, (_, i) => GROUND + heightAt(WEST + i % side, NORTH - Math.floor(i / side)));
  return {
    name: 'Test survey', gaps, grid: { origin: { x: WEST, y: NORTH }, resolution: 1, width: side, height: side, values },
    attribution: SURFACE_ATTRIBUTION,
    source: {
      id: 'surface', providerId: 'test', datasetId: 'surface', release: '2022', frame: SURFACE_FRAME, rights: SURFACE_RIGHTS,
      operation: { kind: 'identity', description: 'test', accuracyMetres: 0 }, provenance: {},
    },
  };
}

type Options = NonNullable<Parameters<typeof contextSnapshotFromFootprintIntermediate>[3]>;
async function load(buildings: Building[], measured?: MeasuredSurface, options: Partial<Options> = {}) {
  const { asked, extrude } = engine();
  const snapshot = await contextSnapshotFromFootprintIntermediate(model(buildings), { id: 'outlines', name: 'outlines.json' }, 'EPSG:32632', {
    mode: 'estimated', sampleGroundElevation: () => GROUND, extrude, ...(measured ? { surface: measured } : {}), ...options,
  });
  const [layer] = snapshot.layers;
  const about = (id: string) => (layer.features.find(feature => feature.sourceObjectId === id)!.attributes as { FootprintPreview: { Attributes: Record<string, unknown> } }).FootprintPreview.Attributes;
  const roof = (id: string) => {
    const { mesh, origin } = layer.features.find(feature => feature.sourceObjectId === id)!;
    return mesh && origin[2] + Math.max(...Array.from(mesh.positions).filter((_, i) => i % 3 === 2));
  };
  const said = (code: string) => layer.issues.find(issue => issue.code === code)?.message;
  return { snapshot, layer, asked, about, roof, said };
}

/** The outline of the building at 8° E as the engine gets it, in EPSG:32632. */
const outline = async (lon = 8) => (await load([{ id: 'a', lon }])).asked[0].rings[0];
/** How far a place lies inside a convex outline, negative outside. */
const inside = (ring: Array<[number, number]>, x: number, y: number) => Math.min(...ring.slice(1).map(([bx, by], i) => {
  const [ax, ay] = ring[i];
  return ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / Math.hypot(bx - ax, by - ay);
}));

describe('a building without a height in its source', () => {
  it('gets the height of most of its roof, whatever stands beside it, on its edge or on a corner of it', async () => {
    const ring = await outline();
    const measured = surface((x, y) => {
      const depth = inside(ring, x, y);
      if (depth < 0) return 60; // A tower next door, or trees.
      if (depth < 0.95) return 0.2; // The street, where the outline is off.
      return x < ring[0][0] + 8 ? 45 : 21.4;
    });
    const { about, roof, said, layer, asked } = await load([{ id: 'a' }], measured);
    expect(about('a')).toMatchObject({ estimated_height: false, height_provenance: 'measured-surface-model', ground_elevation_m: GROUND });
    expect(about('a').measured_height_m).toBeCloseTo(21.4, 2);
    // 36 m by 54 m are left inside the edge.
    expect(about('a').measured_height_samples).toBeGreaterThan(1900);
    expect(about('a').measured_height_samples).toBeLessThan(2050);
    expect(roof('a')).toBeCloseTo(GROUND + 21.4, 2);
    expect(asked).toHaveLength(1);
    expect(said('building-heights-measured')).toBe('Building heights measured by lidar (Test survey): 1. Estimated, for lack of a usable measurement: 0.');
    expect(said('footprint-visualization-plane-only')).toContain('(1 extruded, 1 with a measured height, 0 visibly estimated, 1 seated on sampled terrain)');
    expect(layer.attribution.map(credit => credit.text)).toEqual(expect.arrayContaining(SURFACE_ATTRIBUTION.map(credit => credit.text)));
  });

  it('keeps the height that the source states, and measures only its neighbour', async () => {
    const { about, roof, said } = await load([{ id: 'stated', height: 12 }, { id: 'open', lon: 8.001 }], surface(() => 30));
    expect(about('stated')).toMatchObject({ estimated_height: false, height_provenance: 'source-attribute-relative' });
    expect(about('stated')).not.toHaveProperty('measured_height_m');
    expect([roof('stated'), roof('open')]).toEqual([GROUND + 12, GROUND + 30]);
    expect(said('building-heights-measured')).toContain('measured by lidar (Test survey): 1.');
  });

  it.each([
    ['is lower than a storey', () => 2.4, 'implausible-height'],
    ['is higher than any building', () => 351, 'implausible-height'],
    ['was not surveyed', () => NaN, 'too-few-samples'],
  ])('is estimated as before where the surface %s', async (_case, heightAt, reason) => {
    const { about, roof, said, layer, snapshot } = await load([{ id: 'a' }], surface(heightAt));
    expect(about('a')).toMatchObject({ estimated_height: true, height_provenance: 'estimated-massing', height_not_measured: reason });
    expect(roof('a')).toBe(GROUND + 9);
    expect(said('building-heights-measured')).toBe('Building heights measured by lidar (Test survey): 0. Estimated, for lack of a usable measurement: 1.');
    // Nothing of the surface is shown, so nothing of it is credited.
    expect(layer.attribution).toEqual([]);
    expect(snapshot.sources).toHaveLength(1);
  });

  it('is estimated where nearly all of it lies beyond the surface', async () => {
    const ring = await outline();
    // Of 38 m, without the metre at the edge.
    const seen = (metres: number) => load([{ id: 'a' }], surface(x => (x < ring[0][0] + metres ? 15 : NaN)));
    expect((await seen(7)).about('a')).toMatchObject({ height_provenance: 'measured-surface-model', measured_height_m: 15 });
    expect((await seen(3)).about('a')).toMatchObject({ height_provenance: 'estimated-massing', height_not_measured: 'too-few-samples' });
  });

  it('names the gaps of the surface beside the numbers', async () => {
    const { said } = await load([{ id: 'a' }], surface(() => 15, ['TQ38se: HTTP 404', 'missing samples']));
    expect(said('building-heights-surface-gaps')).toBe('The lidar surface has gaps here, so more building heights are estimated: TQ38se: HTTP 404; missing samples');
  });

  it('does not begin a part above the roof that was measured', async () => {
    const { about } = await load([{ id: 'a', above: 20 }], surface(() => 15));
    expect(about('a')).toMatchObject({ height_not_measured: 'implausible-height' });
  });
});

it('a building drawn by its parts is counted by them only', async () => {
  const { roof, about, said } = await load([
    { id: 'whole', children: ['low', 'high'] },
    { id: 'low', parents: ['whole'] }, { id: 'high', parents: ['whole'], lon: 8.001 },
  ], surface(x => (x < 424_060 ? 10 : 40)));
  expect([roof('whole'), roof('low'), roof('high')]).toEqual([null, GROUND + 10, GROUND + 40]);
  expect(about('whole')).not.toHaveProperty('measured_height_m');
  expect(said('building-heights-measured')).toContain('(Test survey): 2. Estimated, for lack of a usable measurement: 0.');
  expect(said('footprint-visualization-plane-only')).toContain('(2 extruded, 2 with a measured height');
});

it('measured heights allow no use that the outlines do not', async () => {
  const { snapshot } = await load([{ id: 'a' }], surface(() => 15));
  const replay = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(snapshot));
  expect(replay.frame).toMatchObject({ crs: 'EPSG:32632', verticalCrs: 'EPSG:5701' });
  expect(replay.sources.map(({ id, rights }) => [id, rights.export])).toEqual([['outlines', 'unknown'], ['surface', 'allow']]);
  expect(replay.layers[0].features.map(feature => feature.sourceId)).toEqual(['outlines']);
  expect(replay.layers[0].features[0].attributes).toMatchObject({ FootprintPreview: { Attributes: { height_provenance: 'measured-surface-model', measured_height_m: 15 } } });
});

it('source heights and flat outlines are not measured', async () => {
  const { asked, said } = await load([{ id: 'a' }, { id: 'stated', height: 12 }], surface(() => 15), { mode: 'source-heights' });
  expect(asked.map(({ height }) => height.height_m)).toEqual([12]);
  expect(said('building-heights-measured')).toBeUndefined();
  expect((await load([{ id: 'a' }], surface(() => 15), { mode: 'planar' })).said('building-heights-measured')).toBeUndefined();
});

it('leaves out courtyards, and stops at the limit on the work', async () => {
  const measuredHeightsPath = '../src/measured-heights.js';
  const measuredHeights: typeof import('../src/measured-heights.js') | null =
    await import(measuredHeightsPath).catch(() => null);
  if (!measuredHeights) {
    expect(measuredHeights, 'measured-heights module must exist').not.toBeNull();
    return;
  }
  const { createHeightMeasurer } = measuredHeights;
  const square = (x: number, y: number, size: number): Array<[number, number]> => [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];
  const values = Float32Array.from({ length: 10_000 }, (_, i) => {
    const [x, y] = [i % 100, 99 - Math.floor(i / 100)];
    return x >= 20 && x <= 80 && y >= 20 && y <= 80 ? 1 : 18;
  });
  const grid = { origin: { x: 0, y: 99 }, resolution: 1, width: 100, height: 100, values };
  const outlines = [{ rings: [square(10.5, 10.5, 79), square(19.5, 19.5, 61)], ground: 0 }];
  // 77 by 77 samples lie at least a metre inside, less the 63 by 63 of the courtyard and the metre around it.
  expect(createHeightMeasurer(grid)(outlines)).toEqual({ heightMetres: 18, samples: 77 ** 2 - 63 ** 2 });
  const measure = createHeightMeasurer(grid, 7000);
  expect(measure(outlines)).toHaveProperty('heightMetres');
  expect(measure(outlines)).toHaveProperty('heightMetres');
  expect(measure(outlines)).toEqual({ reason: 'work-limit' });
});
