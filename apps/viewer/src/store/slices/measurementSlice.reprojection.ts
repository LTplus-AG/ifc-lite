/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeasurePoint } from '../types.js';
import type { REPROJECTED_MEASUREMENT_FIELDS, ReprojectedMeasurementField } from '../measurementReprojectionFields.js';
import type { MeasurementSlice } from './measurementSlice.types.js';

/**
 * The registered KIND of each reprojected field must match that field's real
 * shape on the slice.
 *
 * The exhaustive `set()` payload below pins the field NAMES, and
 * `PendingMeasurementState` turns a `nullable` field registered as `list`
 * into a compile error (a `T | null` has no `length`). The opposite mistake
 * is silent without this check: registering a LIST field as `nullable` maps
 * it to `unknown`, which any array satisfies, so nothing fails to compile —
 * and `hasPendingMeasurementState` then tests it with `!== null`, which an
 * array never is. The gate would report "pending" forever and the
 * per-frame reprojection pass would never stop running.
 *
 * VERIFIED BY RUNNING `tsc` before this was added: flipping
 * `angleMeasurements` to `'nullable'` produced zero errors anywhere.
 *
 * Each entry resolves to `true` when the kind matches, and to a descriptive
 * tuple when it does not — which fails the `Record<..., true>` constraint and
 * names the offending field in the error.
 */
type RegisteredKindMatchesSliceShape = {
  [K in ReprojectedMeasurementField]: (typeof REPROJECTED_MEASUREMENT_FIELDS)[K] extends 'list'
    ? MeasurementSlice[K] extends readonly unknown[]
      ? true
      : ['registered as `list` but is not an array', K]
    : null extends MeasurementSlice[K]
      ? true
      : ['registered as `nullable` but cannot be null', K];
};
type AssertAllTrue<T extends Record<ReprojectedMeasurementField, true>> = T;
export type _ReprojectedKindsMatch = AssertAllTrue<RegisteredKindMatchesSliceShape>;

export function computeReprojectedMeasurementState(
  state: MeasurementSlice,
  projectToScreen: (worldPos: { x: number; y: number; z: number }) => { x: number; y: number } | null,
  viewMoved = true,
): Partial<MeasurementSlice> | null {
  let hasChanges = false;

  // Check completed measurements for changes
  const updatedMeasurements = state.measurements.map((m) => {
    const startScreen = projectToScreen(m.start);
    const endScreen = projectToScreen(m.end);

    const newStartX = startScreen?.x ?? m.start.screenX;
    const newStartY = startScreen?.y ?? m.start.screenY;
    const newEndX = endScreen?.x ?? m.end.screenX;
    const newEndY = endScreen?.y ?? m.end.screenY;

    if (
      newStartX !== m.start.screenX ||
      newStartY !== m.start.screenY ||
      newEndX !== m.end.screenX ||
      newEndY !== m.end.screenY
    ) {
      hasChanges = true;
    }

    return {
      ...m,
      start: { ...m.start, screenX: newStartX, screenY: newStartY },
      end: { ...m.end, screenX: newEndX, screenY: newEndY },
    };
  });

  // Check active measurement for changes
  let updatedActiveMeasurement = state.activeMeasurement;
  if (state.activeMeasurement) {
    const startScreen = projectToScreen(state.activeMeasurement.start);
    const currentScreen = projectToScreen(state.activeMeasurement.current);

    const newStartX = startScreen?.x ?? state.activeMeasurement.start.screenX;
    const newStartY = startScreen?.y ?? state.activeMeasurement.start.screenY;
    const newCurrentX = currentScreen?.x ?? state.activeMeasurement.current.screenX;
    const newCurrentY = currentScreen?.y ?? state.activeMeasurement.current.screenY;

    if (
      newStartX !== state.activeMeasurement.start.screenX ||
      newStartY !== state.activeMeasurement.start.screenY ||
      newCurrentX !== state.activeMeasurement.current.screenX ||
      newCurrentY !== state.activeMeasurement.current.screenY
    ) {
      hasChanges = true;
    }

    updatedActiveMeasurement = {
      ...state.activeMeasurement,
      start: { ...state.activeMeasurement.start, screenX: newStartX, screenY: newStartY },
      current: { ...state.activeMeasurement.current, screenX: newCurrentX, screenY: newCurrentY },
    };
  }

  // Reproject a single point, returning it unchanged if the projector
  // can't place it (e.g. behind the camera) — same fallback the
  // measurements/activeMeasurement paths above use.
  const reprojectPoint = <P extends MeasurePoint>(point: P): P => {
    const screen = projectToScreen(point);
    const newX = screen?.x ?? point.screenX;
    const newY = screen?.y ?? point.screenY;
    if (newX !== point.screenX || newY !== point.screenY) {
      hasChanges = true;
    }
    return { ...point, screenX: newX, screenY: newY };
  };

  // Polyline points keep their click-time screenX/screenY forever unless
  // reprojected here too (#2641 review) — both the in-progress sequence
  // (segments/vertices/close-loop hit-testing all read live screen coords)
  // and every FINISHED polyline (its placed vertices are still rendered
  // and can still be re-selected after the camera moves).
  let updatedActivePolyline = state.activePolyline;
  if (state.activePolyline) {
    updatedActivePolyline = { points: state.activePolyline.points.map(reprojectPoint) };
  }

  const updatedPolylineMeasurements = state.polylineMeasurements.map((m) => ({
    ...m,
    points: m.points.map(reprojectPoint),
  }));

  // Angle picks (#2735) need the same treatment, and for the same reason the
  // polyline comment above gives: the overlay draws its rays and label from
  // `screenX/screenY`, so without reprojection every finished angle would
  // stay frozen at its click-time pixel while the model orbits underneath.
  // `reprojectPoint` sets `hasChanges` itself, so an angle moving is enough
  // to defeat the early exit below even when nothing else changed.
  let updatedActiveAngle = state.activeAngle;
  if (state.activeAngle) {
    updatedActiveAngle = {
      ...state.activeAngle,
      picks: state.activeAngle.picks.map((pick) => ({ ...pick, point: reprojectPoint(pick.point) })),
    };
  }

  const updatedAngleMeasurements = state.angleMeasurements.map((m) => ({
    ...m,
    picks: m.picks.map((pick) => ({ ...pick, point: reprojectPoint(pick.point) })),
  }));

  // Radius picks (#2737 item 2) need the same treatment, for the same
  // reason the angle comment above gives — the list panel re-derives the
  // fit from these points on every render, and while the fit itself is
  // frame-independent (world-space x/y/z, untouched here), the stored
  // screenX/screenY would otherwise stay frozen at click time.
  let updatedActiveRadius = state.activeRadius;
  if (state.activeRadius) {
    updatedActiveRadius = { points: state.activeRadius.points.map(reprojectPoint) };
  }

  const updatedRadiusMeasurements = state.radiusMeasurements.map((m) => ({
    ...m,
    points: m.points.map(reprojectPoint),
  }));

  const measurePointLast = state.measurePointLast && reprojectPoint(state.measurePointLast); // its marker (#8770)
  const measurePointLive = viewMoved ? null : state.measurePointLive; // a moved camera puts another point under the cursor (#8828)
  const liveEnded = measurePointLive !== state.measurePointLive;
  if (!hasChanges && !liveEnded) return null; // nothing changed

  // Typed as an EXHAUSTIVE map over the shared field registry, which is the
  // same registry `hasPendingMeasurementState` (utils/pendingMeasurementState.ts)
  // derives the gate deciding whether this pass runs at all. A registered
  // field with no arm above is a missing-property error here; an arm for a
  // field nobody registered is an excess-property error. Either way the
  // divergence #2641 and #2735 each shipped stops being expressible.
  const reprojected: { [K in ReprojectedMeasurementField]: MeasurementSlice[K] } = {
    measurements: updatedMeasurements,
    activeMeasurement: updatedActiveMeasurement,
    activePolyline: updatedActivePolyline,
    polylineMeasurements: updatedPolylineMeasurements,
    activeAngle: updatedActiveAngle,
    angleMeasurements: updatedAngleMeasurements,
    activeRadius: updatedActiveRadius,
    radiusMeasurements: updatedRadiusMeasurements,
    measurePointLast, measurePointLive,
  };
  return liveEnded ? { ...reprojected, snapTarget: null, snapVisualization: null } : reprojected; // the snap glyph goes with an ended Live
}
