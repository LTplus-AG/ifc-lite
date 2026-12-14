/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The animation loop's measurement-reprojection gate: whether any
 * measurement state could hold stale screen coordinates after a camera move.
 * Pure and store-free (it reads only the structural
 * {@link PendingMeasurementState}), so it is testable with a minimal
 * fixture. Re-exported from `viewportUtils.ts`.
 */

import {
  REPROJECTED_MEASUREMENT_FIELDS,
  REPROJECTED_MEASUREMENT_FIELD_NAMES,
  type ReprojectedMeasurementField,
} from '../store/measurementReprojectionFields.js';

/**
 * The subset of measurement-slice state that decides whether the animation
 * loop's per-frame reprojection pass (`updateMeasurementScreenCoords`) needs
 * to run at all.
 *
 * DERIVED from `REPROJECTED_MEASUREMENT_FIELDS` rather than listed here: that
 * registry is the one place the reprojected field set is written down, and
 * the reprojection pass is typed against it too. Structural, not imported
 * from the store, so this stays a pure function callable from a test with a
 * minimal fixture — while the live `useViewerStore.getState()` at
 * Viewport.tsx's call site still has to satisfy it, which is what catches a
 * field registered under the wrong kind.
 */
export type PendingMeasurementState = {
  [K in ReprojectedMeasurementField]: (typeof REPROJECTED_MEASUREMENT_FIELDS)[K] extends 'list'
    ? { length: number }
    : unknown;
};

/**
 * True when there is any measurement state whose screen coordinates could
 * be stale after a camera move — drag-mode measurements/gesture,
 * polyline-mode sequences/finished polylines (#2641 review defect: this used
 * to check only `measurements`/`activeMeasurement`, so with polyline-only
 * state the reprojection pass never ran and placed points, segments and
 * labels froze at their click-time screen position while orbiting), or angle
 * sequences/measurements (#2735, the same defect a third time).
 *
 * This gate and `updateMeasurementScreenCoords` are a PAIR: reprojection
 * logic added there without an arm here is dead code, and the symptom is
 * identical to having written no reprojection at all. Neither side spells
 * the pair out by hand any more — both read `REPROJECTED_MEASUREMENT_FIELDS`,
 * so a new measurement kind reaches this gate as soon as it is registered,
 * and cannot be reprojected without being registered.
 */
export function hasPendingMeasurementState(state: PendingMeasurementState): boolean {
  for (const field of REPROJECTED_MEASUREMENT_FIELD_NAMES) {
    // The mapped type above ties each field's shape to its registered kind,
    // so these two reads are the only ones the registry can produce.
    const value: unknown = state[field];
    if (REPROJECTED_MEASUREMENT_FIELDS[field] === 'list') {
      if ((value as { length: number }).length > 0) return true;
    } else if (value !== null) {
      return true;
    }
  }
  return false;
}
