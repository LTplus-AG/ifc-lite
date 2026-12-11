/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Exact analytical cut-and-fill earthworks volume calculation, excavation pad
 * grading mesh generation, and LandXML 1.2 TIN export via the shared Rust core.
 */

import { computeContextEarthworks } from '@ifc-lite/tiles3d';

export interface TerrainMeshInput {
  origin: readonly [number, number, number];
  /** Flat XYZ relative to `origin` in projected metres. */
  positions: readonly number[];
  indices: readonly number[];
}

export interface GradingPadInput {
  id: string;
  /** Closed metric XY ring in the same projected CRS as `terrain`. */
  polygon_xy: readonly (readonly [number, number])[];
  /** Target finished grade elevation in metres (same vertical datum as terrain). */
  target_elevation_m: number;
  /** Optional horizontal:vertical batter slope ratio (e.g. 1.5 = 1V:1.5H). */
  batter_slope_ratio?: number;
}

export interface EarthworksRequest {
  terrain: TerrainMeshInput;
  pads: readonly GradingPadInput[];
  include_graded_mesh?: boolean;
  include_landxml?: boolean;
}

export interface PadEarthworksSummary {
  id: string;
  target_elevation_m: number;
  cut_volume_m3: number;
  fill_volume_m3: number;
  net_volume_m3: number;
  cut_area_m2: number;
  fill_area_m2: number;
  max_cut_depth_m: number;
  max_fill_depth_m: number;
  perimeter_m: number;
  batter_footprint_width_m: number;
}

export interface GradedTerrainMesh {
  origin: [number, number, number];
  positions: number[];
  normals: number[];
  indices: number[];
}

export interface EarthworksResult {
  pads: PadEarthworksSummary[];
  total_cut_volume_m3: number;
  total_fill_volume_m3: number;
  total_net_volume_m3: number;
  total_cut_area_m2: number;
  total_fill_area_m2: number;
  graded_mesh: GradedTerrainMesh | null;
  landxml_surface: string | null;
}

/** Run exact analytical earthworks cut/fill calculation in the shared Rust/WASM engine. */
export async function computeSiteEarthworks(request: EarthworksRequest): Promise<EarthworksResult> {
  const json = await computeContextEarthworks(JSON.stringify(request));
  return JSON.parse(json) as EarthworksResult;
}
