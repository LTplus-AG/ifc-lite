// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { GeometryProcessor } from '@ifc-lite/geometry';

export type DoorTopologyStatus =
  | 'connected' | 'unresolved' | 'ambiguous' | 'missing_unique_opening'
  | 'missing_unique_host' | 'unusable_opening' | 'blocked_aperture'
  | 'unavailable_host_geometry' | 'incomplete_space_coverage' | 'work_limit';

export interface DoorTopologyEvidence {
  door: number;
  opening: number | null;
  host: number | null;
  authored_boundaries: { relationship: number; space: number }[];
  spaces: [number, number] | null;
  sides: [number | null, number | null] | null;
  routing_eligible: boolean;
  status: DoorTopologyStatus;
}

export interface DoorTopologyGraph {
  spaces: number[];
  doors: DoorTopologyEvidence[];
  unavailable_spaces: number[];
}

export type DoorTopologyRoute =
  | { status: 'found'; spaces: number[]; doors: number[]; work_limit_reached: boolean }
  | { status: 'no_known_route'; work_limit_reached: boolean }
  | { status: 'unknown_space' | 'unavailable_space'; space: number };

async function topologyJson(bytes: Uint8Array, from?: number, to?: number, spatial = false): Promise<string> {
  const processor = new GeometryProcessor({ preferNative: false });
  try {
    await processor.init();
    await processor.ensureExtras();
    return processor.doorTopology(bytes, from, to, spatial);
  } finally {
    processor.dispose();
  }
}

/** Read door evidence from one IFC STEP model using model-local EXPRESS IDs. */
export async function analyzeDoorTopology(bytes: Uint8Array): Promise<DoorTopologyGraph> {
  return JSON.parse(await topologyJson(bytes)) as DoorTopologyGraph;
}

/** Minimum-door route through eligible inferred connections in the known graph of a STEP model. When `work_limit_reached` is true, a shorter route may exist. */
export async function findDoorTopologyRoute(
  bytes: Uint8Array, from: number, to: number,
): Promise<DoorTopologyRoute> {
  validateEndpoints(from, to);
  return JSON.parse(await topologyJson(bytes, from, to)) as DoorTopologyRoute;
}

function validateEndpoints(from: number, to: number): void {
  for (const id of [from, to]) {
    if (!Number.isInteger(id) || id < 1 || id > 0xffff_ffff) {
      throw new RangeError('Space EXPRESS IDs must be positive 32-bit integers.');
    }
  }
}

export interface SpatialTopologyGraph {
  doors: DoorTopologyGraph;
  occupancy: { element: number; space: number; samples_inside: number; samples_tested: number }[];
  /** One row per room pair; a wall between several rooms has several rows. */
  shared_walls: { wall: number; spaces: [number, number] }[];
  circulation: {
    element: number;
    kind: 'stair' | 'ramp';
    lower_space: number | null;
    upper_space: number | null;
  }[];
  work_limit_reached: boolean;
}

export type SpatialTopologyRoute =
  | { status: 'found'; spaces: number[]; connectors: number[]; work_limit_reached: boolean }
  | Exclude<DoorTopologyRoute, { status: 'found' }>;

/** Read hosted doors, sampled occupancy, shared walls and circulation evidence. */
export async function analyzeSpatialTopology(bytes: Uint8Array): Promise<SpatialTopologyGraph> {
  return JSON.parse(await topologyJson(bytes, undefined, undefined, true)) as SpatialTopologyGraph;
}

/** Minimum-connector route through eligible doors, stairs and ramps in the known graph. When `work_limit_reached` is true, a shorter route may exist. */
export async function findSpatialTopologyRoute(
  bytes: Uint8Array, from: number, to: number,
): Promise<SpatialTopologyRoute> {
  validateEndpoints(from, to);
  return JSON.parse(await topologyJson(bytes, from, to, true)) as SpatialTopologyRoute;
}
