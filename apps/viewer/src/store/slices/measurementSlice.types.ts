/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SnapTarget } from '@ifc-lite/renderer';
import type {
  Vec3,
  MeasurePoint,
  Measurement,
  ActiveMeasurement,
  EdgeLockState,
  SnapVisualization,
  MeasurementConstraintEdge,
  OrthogonalAxis,
  MeasureMode,
  ActivePolyline,
  PolylineMeasurement,
  ActiveAngle,
  AngleKind,
  AngleMeasurement,
  AnglePick,
  ActiveRadius,
  RadiusMeasurement,
} from '../types.js';
import type { SnapAssistSlice } from './snapAssistSlice.js';
import type { MeasurePointSlice } from './measurePointSlice.js';

export interface MeasurementSlice extends MeasurePointSlice, SnapAssistSlice {
  // State
  measurements: Measurement[];
  activeMeasurement: ActiveMeasurement | null;
  snapTarget: SnapTarget | null;
  snapEnabled: boolean;
  /**
   * When on, the Measure tool shows real-world projected coordinates
   * (Eastings / Northings / Height) for picked points, derived from the
   * anchor model's IfcMapConversion. Only meaningful for georeferenced models
   * (the toggle is hidden otherwise). Mirrors {@link snapEnabled}.
   */
  geoReadoutEnabled: boolean;
  snapVisualization: SnapVisualization | null;
  edgeLockState: EdgeLockState;
  /** Edge constraint for perpendicular measurements (when shift is held) */
  measurementConstraintEdge: MeasurementConstraintEdge | null;
  /**
   * Temporary reference point for relative coordinate readouts (#2199 §5),
   * in RENDERER space (Y-up metres) — the same frame picked points arrive in,
   * so the offset is a plain subtraction with no frame conversion in between.
   *
   * Deliberately NOT cleared by {@link clearMeasurements}: the reference is a
   * setting-out datum the user established on purpose, and wiping it while
   * tidying up a list of distances would silently change what every later
   * coordinate readout is relative to.
   */
  measureReferencePoint: Vec3 | null;

  /**
   * Which Measure gesture is active (#2199): the original mousedown→mouseup
   * drag, or the multi-click polyline mode. The two are mutually exclusive
   * within a Measure session — {@link setMeasureMode} clears whichever
   * in-progress state belongs to the mode being left, so a sequence started
   * in one can never leak into the other while the tool stays active.
   *
   * Leaving the Measure tool entirely is a *different* boundary, enforced by
   * {@link resetMeasureGesture}: `setActiveTool` (uiSlice.ts) calls it
   * whenever the tool changes away from `'measure'`, which is the only way
   * `MeasureOverlay` ever unmounts (it is gated purely on
   * `activeTool === 'measure'` — see `ToolOverlays.tsx`), so this one call
   * site covers every route out of the tool: toolbar click, keyboard
   * shortcut, or the panel's own Close button (which itself calls
   * `setActiveTool('select')`).
   */
  measureMode: MeasureMode;
  /**
   * Bumped by every Measure gesture reset ({@link resetMeasureGesture}): Esc,
   * a mode switch, entering or leaving the tool, a model reposition (#8786).
   * The pointer and touch handlers note it when a press begins, so a press
   * that outlives a reset places nothing on release, and they cancel their
   * queued measure raycast frame when it changes.
   */
  measureGestureEpoch: number;
  /** A polyline sequence in progress (points accumulated via clicks, not yet finished). */
  activePolyline: ActivePolyline | null;
  /** Which angle the tool measures when `measureMode === 'angle'` (#2735). */
  angleKind: AngleKind;
  /** A fixed-length angle sequence in progress, or null. */
  activeAngle: ActiveAngle | null;
  /** Finished angle measurements. Picks only - degrees are derived on render. */
  angleMeasurements: AngleMeasurement[];
  /** Finished polyline measurements — kept separate from `measurements`
   *  (distance-only) rather than folded in, since they carry an extra basis
   *  (open length vs. closed perimeter) that a drag measurement never has. */
  polylineMeasurements: PolylineMeasurement[];
  /** A radius/diameter click sequence in progress when `measureMode ===
   *  'radius'` (#2737 item 2), or null. */
  activeRadius: ActiveRadius | null;
  /** Finished radius measurements. Picks only — the fit (or refusal) is
   *  derived on render by `fitRadius`. */
  radiusMeasurements: RadiusMeasurement[];

  // Drag-based measurement actions
  startMeasurement: (point: MeasurePoint) => void;
  updateMeasurement: (point: MeasurePoint) => void;
  finalizeMeasurement: () => void;
  cancelMeasurement: () => void;
  deleteMeasurement: (id: string) => void;
  clearMeasurements: () => void;
  /** Reproject stored points; `viewMoved` (default true): the camera moved or the scene was hidden/cut, which ends Point mode's Live (#8828, #8886). */
  updateMeasurementScreenCoords: (projectToScreen: (worldPos: { x: number; y: number; z: number }) => { x: number; y: number } | null, viewMoved?: boolean) => void;

  // Snap actions
  setSnapTarget: (target: SnapTarget | null) => void;
  setSnapVisualization: (viz: SnapVisualization | null) => void;
  toggleSnap: () => void;

  // Geo readout actions
  toggleGeoReadout: () => void;

  /** Set or clear the temporary reference point for relative coordinates. */
  setMeasureReferencePoint: (point: Vec3 | null) => void;

  // Edge lock actions
  setEdgeLock: (edge: EdgeLockState['edge'], meshExpressId: number | null, edgeT?: number) => void;
  updateEdgeLockPosition: (edgeT: number, isCorner: boolean, cornerValence: number) => void;
  clearEdgeLock: () => void;
  incrementEdgeLockStrength: () => void;

  // Orthogonal constraint actions (shift+drag)
  setMeasurementConstraintEdge: (edge: MeasurementConstraintEdge | null) => void;
  updateConstraintActiveAxis: (axis: OrthogonalAxis | null) => void;
  clearMeasurementConstraintEdge: () => void;

  // Polyline (multi-click) measurement actions (#2199)
  /** Switch gesture. Leaving 'drag' cancels any in-progress drag measurement;
   *  leaving 'polyline' discards any in-progress click sequence. A no-op if
   *  already in the requested mode (does not disturb in-progress state). */
  setMeasureMode: (mode: MeasureMode) => void;
  /** Switch which angle is measured. Discards any in-progress sequence. */
  setAngleKind: (kind: AngleKind) => void;
  /**
   * Append a pick. When the sequence reaches `ANGLE_REQUIRED_PICKS[kind]` it
   * finishes ITSELF into `angleMeasurements` - there is no finish gesture, so
   * unlike `finishPolyline` there is no double-click duplicate to defend
   * against.
   */
  addAnglePick: (pick: AnglePick) => void;
  cancelAngle: () => void;
  deleteAngleMeasurement: (id: string) => void;
  /** Begin a polyline sequence at `point`. No-op if one is already active —
   *  use {@link addPolylinePoint} to extend it. */
  startPolyline: (point: MeasurePoint) => void;
  /** Append a point to the in-progress polyline. No-op if none is active. */
  addPolylinePoint: (point: MeasurePoint) => void;
  /**
   * Finish the in-progress polyline and push it to `polylineMeasurements`.
   * `closed` is the caller's explicit basis (the click handler decides this
   * from screen-space proximity to the first point; Enter/double-click
   * always finish open) — never inferred here. No-op if fewer than 2 points
   * are accumulated (or fewer than 3 for `closed`, since a 2-point loop has
   * no interior).
   *
   * `fromDoubleClick` opts into dropping the trailing near-duplicate point a
   * physical double-click leaves behind. It is OFF by default and belongs to
   * exactly one call site (useMouseControls.ts's `dblclick` handler) — see
   * the implementation for why every other finish path must not dedup.
   *
   * Returns whether a measurement was actually recorded, so a caller (the
   * Enter shortcut) can tell "finished" apart from "did nothing register"
   * and give feedback instead of leaving the no-op silent.
   */
  finishPolyline: (closed: boolean, options?: { fromDoubleClick?: boolean }) => boolean;
  /** Discard the in-progress polyline without recording a measurement. */
  cancelPolyline: () => void;
  deletePolylineMeasurement: (id: string) => void;

  // Radius/diameter (multi-click, unbounded) measurement actions (#2737 item 2)
  /** Begin a radius sequence at `point`. No-op if one is already active —
   *  use {@link addRadiusPoint} to extend it. Mirrors `startPolyline`. */
  startRadius: (point: MeasurePoint) => void;
  /** Append a point to the in-progress radius sequence. No-op if none is
   *  active. */
  addRadiusPoint: (point: MeasurePoint) => void;
  /**
   * Finish the in-progress radius sequence and push it to
   * `radiusMeasurements`. No-op below {@link MIN_RADIUS_POINTS} — `fitRadius`
   * needs at least three picks to attempt anything, so recording fewer would
   * only ever produce a stored "insufficient-points" readout, which is not a
   * measurement.
   *
   * `fromDoubleClick` mirrors `finishPolyline`'s option of the same name: it
   * opts into dropping the trailing near-duplicate point a physical
   * double-click leaves behind (browsers dispatch click, click, dblclick),
   * and belongs to exactly one call site the same way.
   *
   * Returns whether a measurement was actually recorded, so the Enter
   * shortcut can tell "finished" apart from "did nothing register".
   */
  finishRadius: (options?: { fromDoubleClick?: boolean }) => boolean;
  /** Discard the in-progress radius sequence without recording a measurement. */
  cancelRadius: () => void;
  deleteRadiusMeasurement: (id: string) => void;

  /**
   * Discard whatever measurement gesture is in progress — a drag mid-flight
   * or a polyline click sequence — without touching finished measurements,
   * snap/geo toggles, or the user's last-picked {@link measureMode}. It also
   * drops the gesture's edge lock and snap glyph and bumps
   * {@link measureGestureEpoch} (#8786). Esc (`cancel*`) and
   * {@link setMeasureMode} are this same reset.
   *
   * This is the single call `setActiveTool` (uiSlice.ts) makes whenever the
   * tool changes away from `'measure'`. See the {@link measureMode} doc
   * comment for why that one call site is enough to cover every way the
   * Measure tool can be left.
   */
  resetMeasureGesture: () => void;

  /**
   * Reset EVERY piece of state this slice owns to its just-loaded default —
   * finished measurements of both kinds, any in-progress gesture, the
   * relative-coordinate datum, and the gesture mode itself. This is the one
   * place a new model's `resetViewerState` (`store/index.ts`) reaches into
   * the measurement slice: a model switch is a new scene, and every field
   * here is either keyed to the outgoing model's geometry (world-space
   * points) or a session choice that should not silently outlive it.
   *
   * Deliberately broader than {@link clearMeasurements} (the user-facing
   * "Clear all" button), which intentionally PRESERVES `measureReferencePoint`
   * and `measureMode` — tidying up a distance list must not move the user's
   * setting-out origin or flip their tool mode underneath them. A model
   * switch has no such continuity to protect.
   *
   * #2641 review: `resetViewerState` used to list a hand-picked subset of
   * these fields inline (`measurements`, `activeMeasurement`, `snapTarget`,
   * `measureReferencePoint`) and silently missed `activePolyline`,
   * `polylineMeasurements` and `measureMode` — the previous model's
   * world-space polylines kept rendering against the new one. Owning the
   * full field list here, beside the state declarations, means a future
   * field added to this slice is far more likely to be added to this one
   * function than to be remembered at every call site that resets state.
   */
  resetAllMeasurementState: () => void;
}
