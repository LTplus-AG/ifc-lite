/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeasurementOverlaysProps } from './MeasurementVisuals';

/**
 * Props-equality for the `React.memo` above. Exported so it can be tested
 * directly — the stale-readout bug it guards against is invisible in a render
 * test, because the component renders correctly when it renders at all.
 *
 * World coordinates are compared as well as screen ones: the axis breakdown
 * (`distanceComponents`) is derived from world x/y/z, so two different world
 * positions that project to the SAME screen point — moving along the view ray,
 * or snapping to a different depth under an unmoved cursor — must still
 * re-render. Screen-only comparison would leave a stale dX/dY/dZ on screen.
 */
export function measurementOverlaysPropsEqual(prevProps: MeasurementOverlaysProps, nextProps: MeasurementOverlaysProps): boolean {
  // Custom comparison to prevent unnecessary re-renders
  // Return true if props are equal (skip re-render), false if different (re-render)

  // Compare measurements - check both IDs AND screen coordinates
  if (prevProps.measurements.length !== nextProps.measurements.length) return false;
  for (let i = 0; i < prevProps.measurements.length; i++) {
    const prev = prevProps.measurements[i];
    const next = nextProps.measurements[i];
    if (!next || prev.id !== next.id) return false;
    // Check screen coordinates for zoom/camera changes
    if (prev.start.screenX !== next.start.screenX || prev.start.screenY !== next.start.screenY) return false;
    if (prev.end.screenX !== next.end.screenX || prev.end.screenY !== next.end.screenY) return false;
    // World coords too — the axis breakdown is derived from them.
    if (prev.start.x !== next.start.x || prev.start.y !== next.start.y || prev.start.z !== next.start.z) return false;
    if (prev.end.x !== next.end.x || prev.end.y !== next.end.y || prev.end.z !== next.end.z) return false;
  }

  // Compare activeMeasurement - check if it exists and if position changed
  if (!!prevProps.activeMeasurement !== !!nextProps.activeMeasurement) return false;
  if (prevProps.activeMeasurement && nextProps.activeMeasurement) {
    if (
      prevProps.activeMeasurement.current.screenX !== nextProps.activeMeasurement.current.screenX ||
      prevProps.activeMeasurement.current.screenY !== nextProps.activeMeasurement.current.screenY ||
      prevProps.activeMeasurement.start.screenX !== nextProps.activeMeasurement.start.screenX ||
      prevProps.activeMeasurement.start.screenY !== nextProps.activeMeasurement.start.screenY ||
      prevProps.activeMeasurement.current.x !== nextProps.activeMeasurement.current.x ||
      prevProps.activeMeasurement.current.y !== nextProps.activeMeasurement.current.y ||
      prevProps.activeMeasurement.current.z !== nextProps.activeMeasurement.current.z ||
      prevProps.activeMeasurement.start.x !== nextProps.activeMeasurement.start.x ||
      prevProps.activeMeasurement.start.y !== nextProps.activeMeasurement.start.y ||
      prevProps.activeMeasurement.start.z !== nextProps.activeMeasurement.start.z
    ) return false;
  }

  // Compare snapTarget - check type and position
  if (!!prevProps.snapTarget !== !!nextProps.snapTarget) return false;
  if (prevProps.snapTarget && nextProps.snapTarget) {
    if (
      prevProps.snapTarget.type !== nextProps.snapTarget.type ||
      prevProps.snapTarget.position.x !== nextProps.snapTarget.position.x ||
      prevProps.snapTarget.position.y !== nextProps.snapTarget.position.y ||
      prevProps.snapTarget.position.z !== nextProps.snapTarget.position.z
    ) return false;
  }

  // Compare snapVisualization
  if (!!prevProps.snapVisualization !== !!nextProps.snapVisualization) return false;
  if (prevProps.snapVisualization && nextProps.snapVisualization) {
    // Compare edgeLine3D (3D world coordinates)
    const prevEdge = prevProps.snapVisualization.edgeLine3D;
    const nextEdge = nextProps.snapVisualization.edgeLine3D;
    if (!!prevEdge !== !!nextEdge) return false;
    if (prevEdge && nextEdge) {
      if (
        prevEdge.v0.x !== nextEdge.v0.x ||
        prevEdge.v0.y !== nextEdge.v0.y ||
        prevEdge.v0.z !== nextEdge.v0.z ||
        prevEdge.v1.x !== nextEdge.v1.x ||
        prevEdge.v1.y !== nextEdge.v1.y ||
        prevEdge.v1.z !== nextEdge.v1.z
      ) return false;
    }
    // Compare slidingDot (t parameter only)
    const prevDot = prevProps.snapVisualization.slidingDot;
    const nextDot = nextProps.snapVisualization.slidingDot;
    if (!!prevDot !== !!nextDot) return false;
    if (prevDot && nextDot) {
      if (prevDot.t !== nextDot.t) return false;
    }
    // Compare cornerRings (atStart + valence)
    const prevCorner = prevProps.snapVisualization.cornerRings;
    const nextCorner = nextProps.snapVisualization.cornerRings;
    if (!!prevCorner !== !!nextCorner) return false;
    if (prevCorner && nextCorner) {
      if (
        prevCorner.atStart !== nextCorner.atStart ||
        prevCorner.valence !== nextCorner.valence
      ) return false;
    }
    const prevPlane = prevProps.snapVisualization.planeIndicator;
    const nextPlane = nextProps.snapVisualization.planeIndicator;
    if (!!prevPlane !== !!nextPlane) return false;
    if (prevPlane && nextPlane) {
      if (
        prevPlane.x !== nextPlane.x ||
        prevPlane.y !== nextPlane.y
      ) return false;
    }
  }

  // Compare projectToScreen (always re-render if it changes as we need it for projection)
  if (prevProps.projectToScreen !== nextProps.projectToScreen) return false;

  // Compare hoverPosition
  if (prevProps.hoverPosition?.x !== nextProps.hoverPosition?.x ||
      prevProps.hoverPosition?.y !== nextProps.hoverPosition?.y) return false;

  // Compare pending
  if (prevProps.pending?.screenX !== nextProps.pending?.screenX ||
      prevProps.pending?.screenY !== nextProps.pending?.screenY) return false;

  // Compare constraintEdge
  if (!!prevProps.constraintEdge !== !!nextProps.constraintEdge) return false;
  if (prevProps.constraintEdge && nextProps.constraintEdge) {
    if (prevProps.constraintEdge.activeAxis !== nextProps.constraintEdge.activeAxis) return false;
  }

  // Compare activePolyline — points array by length + last point (the only
  // part that changes on every accumulate/click) plus point count for the
  // in-between points, since a point inserted anywhere would otherwise be
  // invisible to a length+last-point-only check.
  const prevPoly = prevProps.activePolyline;
  const nextPoly = nextProps.activePolyline;
  if (!!prevPoly !== !!nextPoly) return false;
  if (prevPoly && nextPoly) {
    if (prevPoly.points.length !== nextPoly.points.length) return false;
    for (let i = 0; i < prevPoly.points.length; i++) {
      const a = prevPoly.points[i];
      const b = nextPoly.points[i];
      if (a.screenX !== b.screenX || a.screenY !== b.screenY || a.x !== b.x || a.y !== b.y || a.z !== b.z) return false;
    }
  }

  // Compare polylineMeasurements — ids AND point coordinates. An id list is
  // NOT enough: a finished polyline's points are not immutable, because
  // `updateMeasurementScreenCoords` reprojects them on every camera move.
  // Comparing ids only would report "equal" after a reprojection, React.memo
  // would skip the render, and the finished polyline's vertices, segments and
  // labels would stay frozen at their click-time screen position while the
  // model orbits underneath them. Screen coords catch the camera move; world
  // coords are compared for the same reason as `measurements` above, since a
  // point can move in world space while projecting to the same pixel.
  const prevPls = prevProps.polylineMeasurements ?? [];
  const nextPls = nextProps.polylineMeasurements ?? [];
  if (prevPls.length !== nextPls.length) return false;
  for (let i = 0; i < prevPls.length; i++) {
    const prevPl = prevPls[i];
    const nextPl = nextPls[i];
    if (prevPl.id !== nextPl.id) return false;
    if (prevPl.points.length !== nextPl.points.length) return false;
    for (let j = 0; j < prevPl.points.length; j++) {
      const a = prevPl.points[j];
      const b = nextPl.points[j];
      if (a.screenX !== b.screenX || a.screenY !== b.screenY || a.x !== b.x || a.y !== b.y || a.z !== b.z) return false;
    }
  }

  // Compare unitDisplayOverrides — every distance label routes through it
  // (#2199 formatDistance/unitDisplayOverrides gap). A shallow key/value
  // compare, not a reference compare: the store spreads a new object on
  // every `setUnitDisplayOverride` call, but an unrelated re-render must not
  // force this component to re-render just because its identity changed.
  const prevOverrides = prevProps.unitDisplayOverrides ?? {};
  const nextOverrides = nextProps.unitDisplayOverrides ?? {};
  const prevKeys = Object.keys(prevOverrides);
  const nextKeys = Object.keys(nextOverrides);
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of prevKeys) {
    if (prevOverrides[key] !== nextOverrides[key]) return false;
  }

  return true; // All props are equal, skip re-render
}
