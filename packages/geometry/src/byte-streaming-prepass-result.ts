/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ProjectUnitColumns } from './project-unit-batches.js';

export interface ByteStreamingPrePassResult {
  jobs: Uint32Array;
  totalJobs: number;
  unitScale: number;
  /** The model's length-unit factor is unusable (#7678): `unitScale` is NaN and
   *  every batch router refuses, so no geometry is meshed. Absent on an older wasm. */
  unitRefused?: boolean;
  rtcOffset?: Float64Array;
  needsShift: boolean;
  buildingRotation?: number | null;
  /** `IfcSite` world translation `[x,y,z]` in metres (IFC Z-up, before RTC);
   *  null when it does not resolve, absent on an older wasm. */
  siteOrigin?: Float64Array | null;
  voidKeys: Uint32Array;
  voidCounts: Uint32Array;
  voidValues: Uint32Array;
  styleIds: Uint32Array;
  styleColors: Uint8Array;
  /** #5582 `[metallic, roughness]` per style id, NaN when unauthored.
   *  Absent from an older wasm; install via `setStyleFinishes`. */
  styleFinishes?: Float32Array;
  /** Prepass-resolved plane-angle→radians scale (additive wire field). */
  planeAngleToRadians?: number;
  /** Only from a file whose projects use different units (#14634). */
  projectUnits?: ProjectUnitColumns;
  /** #407/#913 §2.3 per-element material colour lists (flat encoding). */
  materialElementIds?: Uint32Array;
  materialColorCounts?: Uint32Array;
  materialColors?: Uint8Array;
  /** True when the single entity scan encountered any `IfcBlobTexture` record. */
  hasBlobTexture?: boolean;
}

/**
 * Streamed once when an unusable length unit affects scheduled products.
 * Full streams and worker pools also report a whole-file refusal with no jobs.
 * Geometry from other projects with usable units can still follow.
 */
export interface UnitRefusedEvent {
  type: 'unitRefused';
  /** Other projects have usable length units. */
  partial?: boolean;
}
