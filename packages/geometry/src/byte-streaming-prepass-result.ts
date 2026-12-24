/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ProjectUnitColumns } from './project-units.js';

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
  /** #407/#913 §2.3 per-element material colour lists (flat encoding). */
  materialElementIds?: Uint32Array;
  materialColorCounts?: Uint32Array;
  materialColors?: Uint8Array;
  /** The elements written in other units than the first project's (#14634); absent in any other file. The instance that
   *  ran the pre-pass holds them; another one needs `setProjectUnits` after its `setEntityIndex`. */
  projectUnits?: ProjectUnitColumns;
}

/**
 * Streamed once, right after `rtcOffset`, when the model's length-unit factor
 * is unusable (#7678): every element is refused, so the stream carries no
 * geometry. The data model is unaffected. With `laterProjects` the unit is
 * that of a project after the file's first (#14634): only the objects of such
 * projects are refused.
 */
export interface UnitRefusedEvent { type: 'unitRefused'; laterProjects?: true }
