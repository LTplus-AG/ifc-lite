/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Measurement, constraint, and edge-lock types for the viewer store.
 */

// ============================================================================
// Measurement Types
// ============================================================================

export interface MeasurePoint {
  x: number;
  y: number;
  z: number;
  screenX: number;
  screenY: number;
}

export interface Measurement {
  id: string;
  start: MeasurePoint;
  end: MeasurePoint;
  distance: number;
}

/** Active measurement for drag-based interaction */
export interface ActiveMeasurement {
  start: MeasurePoint;
  current: MeasurePoint;
  distance: number;
}

// ============================================================================
// Polyline Measurement Types (multi-click accumulate mode, issue #2199)
// ============================================================================

/**
 * Which gesture the Measure tool is currently listening for. `'drag'` is the
 * original mousedown→mouseup distance measurement (unchanged by this mode).
 * `'polyline'` accumulates points via successive clicks instead; `'angle'`
 * (#2735) accumulates a FIXED number of clicks and finishes itself. `'radius'`
 * (#2737 item 2) accumulates an UNBOUNDED number of clicks (three minimum)
 * and finishes on the same gesture polyline uses — double-click or Enter —
 * because there is no natural "last pick" the way angle has one. `'point'`
 * (#8770) takes ONE click and reads that point's coordinates; it records no
 * measurement. All five are mutually exclusive so a sequence started in one
 * can never leak state into another (see `setMeasureMode` in
 * measurementSlice.ts).
 */
export type MeasureMode = 'drag' | 'polyline' | 'angle' | 'radius' | 'point';

/**
 * The input the viewport saw last (#8879): `'touch'` for a finger or a pen,
 * `'mouse'` for a mouse. The Measure hint words itself for it, so a hybrid
 * device (a touch laptop with a mouse) shows the wording for whichever was
 * used last.
 */
export type PointerInput = 'mouse' | 'touch';

/** A multi-click sequence in progress, not yet finished or cancelled. */
export interface ActivePolyline {
  points: MeasurePoint[];
}

/**
 * A finished multi-click measurement. `closed` is the basis for `length` and
 * must always be read alongside it (never assumed): for an open polyline,
 * `length` is the sum of the placed segments; for a closed loop it is the
 * perimeter, i.e. the same sum PLUS the closing segment back to the first
 * point. The tool never blends the two under one unlabelled number.
 */
export interface PolylineMeasurement {
  id: string;
  points: MeasurePoint[];
  closed: boolean;
  length: number;
}

// ============================================================================
// Angle Measurement Types (issue #2735, split from #2199 §4)
// ============================================================================

/**
 * Which angle the tool is measuring. Only `'points'` ships today; the edge and
 * face kinds are the later slices of #2735 and are named here so the store
 * shape does not have to change when they land.
 */
export type AngleKind = 'points' | 'edges' | 'faces';

/** How many picks each kind needs before the measurement finishes itself. */
export const ANGLE_REQUIRED_PICKS: Record<AngleKind, number> = {
  points: 3,
  // FOUR, not two. `SnapTarget.metadata.vertices` yields tessellation
  // segments rather than topological edges - one straight 2.000 m slab edge
  // reported as four collinear pieces on #2199 - so two picks cannot identify
  // two edges. #2735 sanctions the alternative directly: "scope itself to
  // explicitly-picked point pairs". Each edge is two picks the user places,
  // so the direction measured is the one they chose.
  edges: 4,
  faces: 2,
};

/** One pick in an angle sequence. */
export interface AnglePick {
  kind: AngleKind;
  point: MeasurePoint;
  /**
   * Surface normal at the pick, for `'faces'` only.
   *
   * Carried on the pick rather than derived later because it is only knowable
   * at pick time: it comes from the raycast hit, and the stored point alone
   * cannot recover which face was under the cursor.
   */
  normal?: { x: number; y: number; z: number };
}

/** A fixed-length sequence in progress, not yet complete or cancelled. */
export interface ActiveAngle {
  kind: AngleKind;
  picks: AnglePick[];
}

/**
 * A finished angle measurement.
 *
 * Only the PICKS are stored, never the resulting degrees - the readout is
 * derived on render by `threePointAngle`. That follows `inclination.ts` rather
 * than `PolylineMeasurement` (which does store its `length`): an angle's value
 * is pure maths over its picks, so deriving it means a correction to the maths
 * retroactively fixes every measurement already on screen, and there is no
 * second copy of the answer to fall out of step with the picks.
 */
export interface AngleMeasurement {
  id: string;
  kind: AngleKind;
  picks: AnglePick[];
}

// ============================================================================
// Radius Measurement Types (issue #2737 item 2, split from #2199 §3)
// ============================================================================

/**
 * A radius/diameter click sequence in progress, not yet finished or
 * cancelled. Unbounded, like {@link ActivePolyline} rather than
 * {@link ActiveAngle}: `fitRadius` (measure-modes/radius.ts) takes three or
 * more picks and there is no fixed count at which the measurement finishes
 * itself, so the same explicit finish gesture polyline uses (double-click or
 * Enter) applies here too.
 */
export interface ActiveRadius {
  points: MeasurePoint[];
}

/**
 * A finished radius measurement. Only the PICKS are stored, never the fitted
 * radius/diameter — mirrors {@link AngleMeasurement}: the fit (including
 * which refusal reason, if any) is derived on render by `fitRadius`, so a
 * correction to the maths retroactively fixes every measurement already
 * listed rather than leaving a second, independently-stale copy of the
 * answer.
 */
export interface RadiusMeasurement {
  id: string;
  points: MeasurePoint[];
}

/** Orthogonal constraint axis type */
export type OrthogonalAxis = 'axis1' | 'axis2' | 'axis3';

/** Vec3 type for constraint calculations */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Orthogonal constraint for measurements (shift+drag) */
export interface MeasurementConstraintEdge {
  /** Three orthogonal axes for constraint snapping */
  axes: {
    axis1: Vec3;
    axis2: Vec3;
    axis3: Vec3;
  };
  /** Axis colors for visualization */
  colors: {
    axis1: string;
    axis2: string;
    axis3: string;
  };
  /** Currently active constraint axis (computed from cursor direction) */
  activeAxis: OrthogonalAxis | null;
}

// ============================================================================
// Edge Lock Types (Magnetic Snapping)
// ============================================================================

export interface EdgeLockState {
  /** The locked edge vertices (in world space) */
  edge: { v0: { x: number; y: number; z: number }; v1: { x: number; y: number; z: number } } | null;
  /** Which mesh the edge belongs to */
  meshExpressId: number | null;
  /** Current position along the edge (0-1, where 0 = v0, 1 = v1) */
  edgeT: number;
  /** Lock strength (increases over time while locked, affects escape threshold) */
  lockStrength: number;
  /** Is this a corner (vertex where 2+ edges meet)? */
  isCorner: boolean;
  /** Number of edges meeting at corner (valence) */
  cornerValence: number;
}
