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
  /** Must be unique within the request. */
  id: string;
  /** Closed metric XY ring in the same projected CRS as `terrain`. */
  polygon_xy: readonly (readonly [number, number])[];
  /** Target finished grade elevation in metres (same vertical datum as terrain). */
  target_elevation_m: number;
  /**
   * Optional horizontal:vertical batter slope ratio (e.g. 1.5 = 1V:1.5H).
   * 0 or absent leaves the pad edge vertical. A negative or non-finite ratio is refused.
   */
  batter_slope_ratio?: number;
}

/** The core refuses field names it does not know, here and in the terrain and pads. */
export interface EarthworksRequest {
  terrain: TerrainMeshInput;
  pads: readonly GradingPadInput[];
  include_graded_mesh?: boolean;
  /** Return the graded surface as LandXML. Needs `landxml_date` and `landxml_time`. */
  include_landxml?: boolean;
  /** Date written into the LandXML file, `YYYY-MM-DD`. LandXML 1.2 requires it and the core has no clock. */
  landxml_date?: string;
  /** Time written into the LandXML file, `HH:MM:SS`. Required together with `landxml_date`. */
  landxml_time?: string;
}

/** Volumes, areas and depths cover the pad only, without the slopes around it, unless a field says otherwise. */
export interface PadEarthworksSummary {
  id: string;
  target_elevation_m: number;
  cut_volume_m3: number;
  fill_volume_m3: number;
  /** Cut minus fill. */
  net_volume_m3: number;
  /** Ground cut away for the slopes around this pad. 0 without a batter. */
  batter_cut_volume_m3: number;
  /** Ground filled in for the slopes around this pad. 0 without a batter. */
  batter_fill_volume_m3: number;
  cut_area_m2: number;
  fill_area_m2: number;
  max_cut_depth_m: number;
  max_fill_depth_m: number;
  /** Around the pad and its courtyards, without the cuts that join their rings. */
  perimeter_m: number;
  /** Farthest distance from the pad at which a batter meets the ground, corners included. */
  batter_footprint_width_m: number;
  /**
   * Farthest that a batter reaches straight out from an edge. On a hillside a slope
   * around a corner may run on much farther, up to `batter_footprint_width_m`.
   */
  batter_edge_width_m: number;
  /**
   * Pad edge that stands vertical because its batter never meets the ground.
   * Edge where the slope of a deeper pad (cut) or a higher pad (fill) cuts off the
   * pad's own slope at once is not counted, and neither is an edge that two pads share.
   */
  vertical_batter_length_m: number;
  /**
   * Outer corners without a batter of their own that have a vertical step beside them.
   * A corner whose own batter another pad's slope cuts off at once is not counted.
   */
  vertical_batter_corners: number;
}

export interface GradedTerrainMesh {
  origin: [number, number, number];
  positions: number[];
  normals: number[];
  indices: number[];
}

export interface EarthworksResult {
  pads: PadEarthworksSummary[];
  /** Pads only, without the slopes around them. */
  total_cut_volume_m3: number;
  /** Pads only, without the slopes around them. */
  total_fill_volume_m3: number;
  /** Cut minus fill. Pads only, without the slopes around them. */
  total_net_volume_m3: number;
  /** Ground cut away for the slopes around all pads. Not part of `total_cut_volume_m3`. */
  total_batter_cut_volume_m3: number;
  /** Ground filled in for the slopes around all pads. Not part of `total_fill_volume_m3`. */
  total_batter_fill_volume_m3: number;
  /** Pads only, without the slopes around them. */
  total_cut_area_m2: number;
  /** Pads only, without the slopes around them. */
  total_fill_area_m2: number;
  graded_mesh: GradedTerrainMesh | null;
  landxml_surface: string | null;
}

/** Run exact analytical earthworks cut/fill calculation in the shared Rust/WASM engine. */
export async function computeSiteEarthworks(request: EarthworksRequest): Promise<EarthworksResult> {
  // JSON has no NaN or infinity. They would turn into null, which means no slope.
  const endless = request.pads.find((pad) => typeof pad?.batter_slope_ratio === 'number' && !Number.isFinite(pad.batter_slope_ratio));
  if (endless) throw new RangeError(`batter_slope_ratio of grading pad '${endless.id}' must be a finite number`);
  const json = await computeContextEarthworks(JSON.stringify(request));
  return JSON.parse(json) as EarthworksResult;
}
