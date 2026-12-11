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

describe('site-context intelligence engines (Rust/WASM)', () => {
  it('computes exact analytical earthworks cut/fill volumes and LandXML TIN via Rust WASM', async () => {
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
    });

    expect(result.total_cut_volume_m3).toBeCloseTo(125, 4);
    expect(result.total_fill_volume_m3).toBeCloseTo(125, 4);
    expect(result.total_net_volume_m3).toBeCloseTo(0, 4);
    expect(result.pads[0]!.batter_footprint_width_m).toBeCloseTo(7.5, 4);
    expect(result.graded_mesh).not.toBeNull();
    expect(result.landxml_surface).toContain('<LandXML');
    expect(result.landxml_surface).toContain('<Surface name="IfcLiteGradedTerrain">');
  });

  it('combines @ifc-lite/solar ephemeris sun steps with Rust WASM ray-triangle shadow occlusion', async () => {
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

  it('evaluates IFCG binary geoid grid byte-identically in Rust WASM and emits deterministic control receipts', async () => {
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
