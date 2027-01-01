/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RtcFrame } from './rtc-frame.js';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface AABB {
  min: Vec3;
  max: Vec3;
}

export interface CoordinateInfo {
  /** Y-up translation in metres subtracted by JavaScript after any WASM shift. */
  originShift: Vec3;
  /** Y-up bounds before the JavaScript shift, already relative to any WASM RTC. */
  originalBounds: AABB;
  /** Y-up bounds in the final render frame. */
  shiftedBounds: AABB;
  /**
   * True when the JavaScript shift ran. WASM RTC is recorded separately in
   * `wasmRtcOffset`. Whole-model processing can apply both shifts. Use
   * `renderFrameWorldOffset` from `@ifc-lite/geometry/world-frame` for their
   * combined translation in IFC Z-up metres.
   */
  hasLargeCoordinates: boolean;
  /**
   * Number of flat batches and GPU-instanced shards (#5210), each counted
   * once, that held a vertex at or beyond `MAX_REASONABLE_COORD` or a
   * non-finite one. The corrupted vertex is left out of the bounds, not
   * reported, so this is the only way to learn that the mesher emitted one at
   * all. A vertex left out only for lying beyond `RTC_LOCAL_LIMIT_M`, and a
   * shard that could not be read, are not counted.
   */
  boundsRecoveryFallbackCount?: number;
  /** RTC offset subtracted by WASM in IFC Z-up metres, absent when unapplied. */
  wasmRtcOffset?: Vec3;
  /**
   * Exact RTC frame selected by the WASM mesh producer, in IFC Z-up metres.
   * Absence means the producer did not publish provenance (for example a
   * native path), not that no shift was applied.
   */
  wasmRtcFrame?: RtcFrame;
  /** Building rotation angle in radians, resolved from the IfcSite placement. */
  buildingRotation?: number;
  /**
   * World translation of the IfcSite placement in IFC Z-up metres, before any
   * RTC or origin shift, resolved by the WASM pre-pass from the same placement
   * as {@link buildingRotation}. Lets georeferencing read an authored site
   * anchor, height included, that the geometry bounds cannot separate from
   * the building's own extent (#9480). Absent when no site placement resolves
   * or the producer does not publish it.
   */
  siteOrigin?: Vec3;
  /**
   * Length-unit scale (file units to metres) from IfcProject's unit assignment,
   * e.g. `0.001` for millimetre files. Lets consumers map externally-resolved
   * geometry into the render frame. See issue #945.
   */
  lengthUnitScale?: number;
}
