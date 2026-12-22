/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { encodeIfcgGeoidGrid } from '@ifc-lite/geo';
import {
  analyzeSiteSolarShadows,
  buildSunVectorStepsForDay,
  certifySiteControlPoints,
  computeSiteEarthworks,
  evaluateSiteGeoidGrid,
} from '../src/index.js';
import { skipWithoutContextWasm } from '../../tiles3d/test/context-wasm.js';

const skip = skipWithoutContextWasm();

describe('site-context earthworks requests', () => {
  it('refuses a slope ratio that JSON cannot hold (#14219)', async () => {
    const terrain = { origin: [0, 0, 100], positions: [0, 0, 0, 50, 0, 0, 0, 50, 0], indices: [0, 1, 2] } as const;
    const pad = { id: 'pit', polygon_xy: [[5, 5], [9, 5], [9, 9], [5, 5]], target_elevation_m: 98 } as const;
    for (const batter_slope_ratio of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      await expect(computeSiteEarthworks({ terrain, pads: [{ ...pad, batter_slope_ratio }] }))
        .rejects.toThrow("batter_slope_ratio of grading pad 'pit' must be a finite number");
    }
  });
});

describe('site-context intelligence engines (Rust/WASM)', () => {
  it.skipIf(skip)('computes exact analytical earthworks cut/fill volumes and LandXML TIN via Rust WASM', async () => {
    // 10m x 10m sloped plane z = x (0..10), pad at z = 5 -> exact cut = 125 m3, fill = 125 m3
    const result = await computeSiteEarthworks({
      terrain: {
        origin: [2683000, 1247000, 400],
        positions: [
          0, 0, 0,
          10, 0, 10,
          10, 10, 10,
          0, 10, 0,
        ],
        indices: [0, 1, 2, 0, 2, 3],
      },
      pads: [
        {
          id: 'basement-pad',
          polygon_xy: [
            [2683000, 1247000],
            [2683010, 1247000],
            [2683010, 1247010],
            [2683000, 1247010],
            [2683000, 1247000],
          ],
          target_elevation_m: 405,
          batter_slope_ratio: 1.5,
        },
      ],
      include_graded_mesh: true,
      include_landxml: true,
      landxml_date: '2026-03-04',
      landxml_time: '05:06:07',
    });

    expect(result.total_cut_volume_m3).toBeCloseTo(125, 4);
    expect(result.total_fill_volume_m3).toBeCloseTo(125, 4);
    expect(result.total_net_volume_m3).toBeCloseTo(0, 4);
    // The pad fills the terrain, so no batter has ground to meet: every edge stands vertical.
    expect(result.pads[0]!.batter_footprint_width_m).toBe(0);
    expect(result.pads[0]!.vertical_batter_length_m).toBeCloseTo(40, 4);
    expect(result.pads[0]!.batter_cut_volume_m3).toBe(0);
    expect(result.pads[0]!.batter_fill_volume_m3).toBe(0);
    expect(result.graded_mesh).not.toBeNull();
    expect(result.landxml_surface).toContain('<LandXML');
    expect(result.landxml_surface).toContain('<Surface name="IfcLiteGradedTerrain">');
    expect(result.landxml_surface).toContain('date="2026-03-04"');
    expect(result.landxml_surface).toContain('time="05:06:07"');
  });

  it.skipIf(skip)('reports slope volumes apart from the pads and rejects refusals with an Error (#14219)', async () => {
    // Flat ground at 100 m, one pad 2 m below it and one 2 m above it, slopes at 1:1.
    const terrain = {
      origin: [0, 0, 100] as const,
      positions: [0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0],
      indices: [0, 1, 2, 0, 2, 3],
    };
    const square = (x: number, y: number) => [[x, y], [x + 10, y], [x + 10, y + 10], [x, y + 10], [x, y]] as const;
    const cut = { id: 'cut', polygon_xy: square(20, 45), target_elevation_m: 98, batter_slope_ratio: 1 };
    const fill = { id: 'fill', polygon_xy: square(70, 45), target_elevation_m: 102, batter_slope_ratio: 1 };
    const result = await computeSiteEarthworks({ terrain, pads: [cut, fill] });

    // Along the edges 40 * 2 * 2 / 2 m3, plus four corners in planes 30 degrees apart.
    const slope = 80 + 32 * Math.tan(Math.PI / 12);
    expect(result.total_cut_volume_m3).toBeCloseTo(200, 4);
    expect(result.total_fill_volume_m3).toBeCloseTo(200, 4);
    expect(result.total_cut_area_m2).toBeCloseTo(100, 4);
    expect(result.total_batter_cut_volume_m3).toBeCloseTo(slope, 4);
    expect(result.total_batter_fill_volume_m3).toBeCloseTo(slope, 4);
    const [cutPad, fillPad] = result.pads;
    expect(cutPad!.batter_cut_volume_m3).toBeCloseTo(slope, 4);
    expect(cutPad!.batter_fill_volume_m3).toBeCloseTo(0, 4);
    expect(fillPad!.batter_cut_volume_m3).toBeCloseTo(0, 4);
    expect(fillPad!.batter_fill_volume_m3).toBeCloseTo(slope, 4);
    // Two planes around a corner meet 2 m out from both, so the corner reaches farthest.
    expect(cutPad!.batter_edge_width_m).toBeCloseTo(2, 4);
    expect(cutPad!.batter_footprint_width_m).toBeCloseTo(2 / Math.cos(Math.PI / 12), 4);
    expect(cutPad!.vertical_batter_length_m).toBe(0);
    expect(cutPad!.vertical_batter_corners).toBe(0);

    const refusal = async (request: Parameters<typeof computeSiteEarthworks>[0]): Promise<unknown> =>
      computeSiteEarthworks(request).then(() => undefined, (reason: unknown) => reason);
    const undated = await refusal({ terrain, pads: [cut], include_landxml: true });
    expect(undated).toBeInstanceOf(Error);
    expect(undated).toHaveProperty('message', expect.stringContaining('landxml_date'));
    expect(undated).toHaveProperty('message', expect.stringContaining('landxml_time'));
    expect(await refusal({ terrain, pads: [cut, { ...fill, id: 'cut' }] })).toBeInstanceOf(Error);
    expect(await refusal({ terrain, pads: [{ ...cut, batter_slope_ratio: -1 }] })).toBeInstanceOf(Error);
    const misspelt = { ...cut, batter_slope_ration: 1 };
    expect(await refusal({ terrain, pads: [misspelt] })).toHaveProperty('message', expect.stringContaining('batter_slope_ration'));
  });

  it.skipIf(skip)('combines @ifc-lite/solar ephemeris sun steps with Rust WASM ray-triangle shadow occlusion', async () => {
    // Summer solstice in Zurich (47.3769 N, 8.5417 E)
    const steps = buildSunVectorStepsForDay(new Date('2026-06-21T12:00:00Z'), 47.3769, 8.5417, 60);
    expect(steps.length).toBeGreaterThan(10);

    // Tall proposed tower directly south of a neighbor facade -> casts measurable shadow on neighbor
    const tower = {
      id: 'proposed-tower',
      role: 'subject' as const,
      positions: [
        -10, -25, 0,  10, -25, 0,  10, -5, 0,  -10, -5, 0,
        -10, -25, 40, 10, -25, 40, 10, -5, 40, -10, -5, 40,
      ],
      indices: [
        0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5,
        2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
        4, 5, 6, 4, 6, 7,
      ],
    };

    const result = await analyzeSiteSolarShadows({
      meshes: [tower],
      samples: [
        {
          id: 'neighbor-south-window',
          owner_id: 'neighbor-building-1',
          owner_role: 'neighbor',
          position: [0, 5, 5],
          normal: [0, -1, 0],
        },
      ],
      sun_steps: steps,
      max_allowed_neighbor_loss_hours: 1.0,
    });

    const neighbor = result.owners.find((o) => o.owner_id === 'neighbor-building-1');
    expect(neighbor).toBeDefined();
    expect(neighbor!.avg_baseline_sun_hours).toBeGreaterThan(6);
    expect(neighbor!.max_sun_hours_lost).toBeGreaterThan(1.0);
    expect(neighbor!.exceeds_threshold).toBe(true);
  });

  it('bounds polar-day ephemeris sun intervals to 24.0 hours using half-open intervals (#13897)', async () => {
    const solstice = new Date('2026-06-21T00:00:00Z');
    const halfHour = buildSunVectorStepsForDay(solstice, 78, 15, 30);
    expect(halfHour).toHaveLength(48);
    expect(halfHour.some((s) => s.label === '2026-06-22T00:00:00.000Z')).toBe(false);
    expect(halfHour.reduce((sum, s) => sum + s.weight_hours, 0)).toBeCloseTo(24.0, 6);

    const fiftyMin = buildSunVectorStepsForDay(solstice, 78, 15, 50);
    expect(fiftyMin).toHaveLength(29);
    expect(fiftyMin.at(-1)!.weight_hours).toBeCloseTo(40 / 60, 6);
    expect(fiftyMin.reduce((sum, s) => sum + s.weight_hours, 0)).toBeCloseTo(24.0, 6);

    // Sub-minute intervals exceeding the daily sample budget must fail fast with RangeError.
    expect(() => buildSunVectorStepsForDay(solstice, 47.37, 8.54, 0.000001)).toThrow(RangeError);
    expect(() => buildSunVectorStepsForDay(solstice, 47.37, 8.54, 0.5)).toThrow(RangeError);
    expect(buildSunVectorStepsForDay(solstice, 78, 15, 1)).toHaveLength(1440);
  });

  it.skipIf(skip)('reports 24.0 possible hours for a polar day in Rust WASM (#13897)', async () => {
    const result = await analyzeSiteSolarShadows({
      meshes: [],
      samples: [{
        id: 'roof-point',
        owner_id: 'polar-building',
        owner_role: 'neighbor',
        position: [0, 0, 10],
        normal: [0, 0, 1],
      }],
      sun_steps: buildSunVectorStepsForDay(new Date('2026-06-21T00:00:00Z'), 78, 15, 30),
    });
    expect(result.total_sun_steps).toBe(48);
    expect(result.total_possible_hours).toBeCloseTo(24.0, 6);
  });

  it('refuses mismatched IFCG geoid grid SHA-256 digest pin before evaluation', async () => {
    const { bytes, sha256 } = await encodeIfcgGeoidGrid(
      {
        grid_id: 'chgeo2004-test',
        source_vertical_crs: 'EPSG:3855',
        target_vertical_crs: 'EPSG:5728',
        bounds: [8.0, 47.0, 9.0, 48.0],
        cols: 2,
        rows: 2,
        nodata: -9999,
        accuracy_metres: 0.02,
        attribution: 'Synthetic test',
      },
      [1.0, 3.0, 3.0, 5.0],
    );

    const wrongSha256 = sha256.startsWith('0') ? `1${sha256.slice(1)}` : `0${sha256.slice(1)}`;
    await expect(evaluateSiteGeoidGrid(bytes, [[8.5, 47.5]], wrongSha256)).rejects.toThrow(/SHA-256 digest mismatch/i);
    // Pin comparison matches Rust (case-insensitive, no whitespace trimming).
    await expect(evaluateSiteGeoidGrid(bytes, [[8.5, 47.5]], ` ${sha256} `)).rejects.toThrow(/SHA-256 digest mismatch/i);

    // Oversize pinned inputs must fail early with RangeError before copying or hashing.
    const oversizedGrid = new Uint8Array(32 * 1024 * 1024 + 1);
    await expect(evaluateSiteGeoidGrid(oversizedGrid, [], '0'.repeat(64))).rejects.toThrow(RangeError);
  });

  it.skipIf(skip)('evaluates IFCG binary geoid grid byte-identically in Rust WASM and emits deterministic control receipts', async () => {
    const { bytes, sha256 } = await encodeIfcgGeoidGrid(
      {
        grid_id: 'chgeo2004-test',
        source_vertical_crs: 'EPSG:3855',
        target_vertical_crs: 'EPSG:5728',
        bounds: [8.0, 47.0, 9.0, 48.0],
        cols: 2,
        rows: 2,
        nodata: -9999,
        accuracy_metres: 0.02,
        attribution: 'Synthetic test',
      },
      [1.0, 3.0, 3.0, 5.0],
    );

    const evalRes = await evaluateSiteGeoidGrid(bytes, [[8.5, 47.5], [10.0, 47.5]], sha256);
    expect(evalRes.grid_id).toBe('chgeo2004-test');
    expect(evalRes.source_vertical_crs).toBe('EPSG:3855');
    expect(evalRes.target_vertical_crs).toBe('EPSG:5728');
    expect(evalRes.accuracy_metres).toBeCloseTo(0.02, 6);
    expect(evalRes.sha256).toBe(sha256);
    expect(evalRes.shifts[0]).toBeCloseTo(3.0, 5);
    expect(evalRes.shifts[1]).toBeNull();

    // Incorrect expected SHA-256 digest pin must be refused before evaluation.
    const wrongSha256 = sha256.startsWith('0') ? `1${sha256.slice(1)}` : `0${sha256.slice(1)}`;
    await expect(evaluateSiteGeoidGrid(bytes, [[8.5, 47.5]], wrongSha256)).rejects.toThrow(/SHA-256 digest mismatch/i);

    const baseRequest = {
      horizontal_crs: 'EPSG:2056',
      vertical_crs: 'EPSG:5728',
      horizontal_tolerance_m: 0.05,
      vertical_tolerance_m: 0.05,
      grid_digests: [sha256],
      controls: [
        { id: 'BM-1', expected_xyz_m: [2683000, 1247000, 408.0] as const, observed_xyz_m: [2683000.02, 1246999.99, 408.01] as const },
        { id: 'BM-2', expected_xyz_m: [2683100, 1247050, 412.5] as const, observed_xyz_m: [2683099.98, 1247050.01, 412.49] as const },
      ],
    };
    const receipt = await certifySiteControlPoints(baseRequest);
    expect(receipt.passed).toBe(true);
    expect(receipt.receipt_sha256).toHaveLength(64);
    expect(receipt.horizontal_rmse_m).toBeLessThan(0.03);
    expect(receipt.vertical_rmse_m).toBeCloseTo(0.01, 6);

    // Deterministic under identical inputs, and sensitive to tolerance changes even when passed stays true.
    const sameReceipt = await certifySiteControlPoints(baseRequest);
    expect(sameReceipt.receipt_sha256).toBe(receipt.receipt_sha256);

    const looserHorizontal = await certifySiteControlPoints({ ...baseRequest, horizontal_tolerance_m: 0.10 });
    expect(looserHorizontal.passed).toBe(true);
    expect(looserHorizontal.receipt_sha256).not.toBe(receipt.receipt_sha256);

    const looserVertical = await certifySiteControlPoints({ ...baseRequest, vertical_tolerance_m: 0.10 });
    expect(looserVertical.passed).toBe(true);
    expect(looserVertical.receipt_sha256).not.toBe(receipt.receipt_sha256);
    expect(looserVertical.receipt_sha256).not.toBe(looserHorizontal.receipt_sha256);
  });
});
