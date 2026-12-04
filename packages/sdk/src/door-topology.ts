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

async function topologyJson(bytes: Uint8Array, from?: number, to?: number): Promise<string> {
  const processor = new GeometryProcessor({ preferNative: false });
  try {
    await processor.init();
    return processor.doorTopology(bytes, from, to);
  } finally {
    processor.dispose();
  }
}

/** Read door evidence from one IFC STEP model using model-local EXPRESS IDs. */
export async function analyzeDoorTopology(bytes: Uint8Array): Promise<DoorTopologyGraph> {
  return JSON.parse(await topologyJson(bytes)) as DoorTopologyGraph;
}

/** Minimum-door route through eligible inferred connections in a STEP model. */
export async function findDoorTopologyRoute(
  bytes: Uint8Array, from: number, to: number,
): Promise<DoorTopologyRoute> {
  for (const id of [from, to]) {
    if (!Number.isInteger(id) || id < 1 || id > 0xffff_ffff) {
      throw new RangeError('Space EXPRESS IDs must be positive 32-bit integers.');
    }
  }
  return JSON.parse(await topologyJson(bytes, from, to)) as DoorTopologyRoute;
}
