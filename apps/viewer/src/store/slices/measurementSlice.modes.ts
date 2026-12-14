/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StateCreator } from 'zustand';
import {
  ANGLE_REQUIRED_PICKS,
  type PolylineMeasurement,
  type RadiusMeasurement,
} from '../types.js';
import { NO_MEASURE_POINT } from './measurePointSlice.js';
import { gestureReset } from './measureGesture.js';
import { polylineLength } from '@/components/viewer/tools/measure-modes/polyline.js';
import { isDuplicateClickPoint } from '@/components/viewer/measureClickPoint.js';
import { MIN_RADIUS_POINTS } from '@/components/viewer/tools/measure-modes/radius.js';
import type { MeasurementSlice } from './measurementSlice.types.js';

type MeasurementSliceSet = Parameters<StateCreator<MeasurementSlice, [], [], MeasurementSlice>>[0];

export type MeasurementModeActions = Pick<
  MeasurementSlice,
  | 'setMeasureMode'
  | 'setAngleKind'
  | 'addAnglePick'
  | 'cancelAngle'
  | 'deleteAngleMeasurement'
  | 'startPolyline'
  | 'addPolylinePoint'
  | 'finishPolyline'
  | 'cancelPolyline'
  | 'deletePolylineMeasurement'
  | 'startRadius'
  | 'addRadiusPoint'
  | 'finishRadius'
  | 'cancelRadius'
  | 'deleteRadiusMeasurement'
>;

export function createMeasurementModeActions(
  set: MeasurementSliceSet,
  deps: {
    nextMeasurementId: (prefix: string) => string;
    revealMeasurements: () => void;
    resetMeasureGesture: () => void;
  },
): MeasurementModeActions {
  const { nextMeasurementId, revealMeasurements, resetMeasureGesture } = deps;

  return {
    // Polyline (multi-click) measurement actions (#2199)
    setMeasureMode: (mode) => set((state) => {
      if (mode === state.measureMode) return {};
      // A mode switch is a gesture reset (#8786): the one field list in
      // gestureReset covers every mode, so a new mode cannot leave an arm
      // behind - the regression this slice documents at
      // `resetAllMeasurementState` was exactly a hand-maintained list that
      // missed a newly added field. Leaving Point mode also drops its placed
      // point, which belongs to that mode alone.
      return {
        measureMode: mode,
        ...gestureReset(state),
        ...(state.measureMode === 'point' ? NO_MEASURE_POINT : {}),
      };
    }),

    setAngleKind: (kind) => set((state) => {
      if (kind === state.angleKind) return {};
      // Switching kind mid-sequence discards it: picks already taken mean
      // something different under the new kind. It is a gesture reset (#8786).
      return { angleKind: kind, ...gestureReset(state) };
    }),

    addAnglePick: (pick) => {
      let recorded = false;
      set((state) => {
        const kind = state.angleKind;
        // Defence in depth: the handler filters by kind, but a mismatched pick
        // reaching the store would produce an angle measured from the wrong sort
        // of input, silently.
        if (pick.kind !== kind) return {};
        const prior = state.activeAngle?.kind === kind ? state.activeAngle.picks : [];
        const picks = [...prior, pick];
        if (picks.length < ANGLE_REQUIRED_PICKS[kind]) {
          return { activeAngle: { kind, picks } };
        }
        recorded = true;
        return {
          activeAngle: null,
          angleMeasurements: [...state.angleMeasurements, { id: nextMeasurementId('ang'), kind, picks }],
        };
      });
      if (recorded) revealMeasurements();
    },

    cancelAngle: resetMeasureGesture,

    deleteAngleMeasurement: (id) => set((state) => ({
      angleMeasurements: state.angleMeasurements.filter((m) => m.id !== id),
    })),

    startPolyline: (point) => set((state) => {
      if (state.activePolyline) return {}; // already accumulating — use addPolylinePoint
      return { activePolyline: { points: [point] } };
    }),

    addPolylinePoint: (point) => set((state) => {
      if (!state.activePolyline) return {};
      return { activePolyline: { points: [...state.activePolyline.points, point] } };
    }),

    finishPolyline: (closed, options) => {
      // Reports whether a measurement was actually recorded (as opposed to a
      // no-op — no active sequence, or too few points to satisfy `minPoints`
      // even after dropping a double-click's duplicate). The Enter shortcut
      // (useKeyboardShortcuts.ts) uses this to tell "finished" apart from
      // "did nothing register" and surface a toast for the latter — Enter on
      // a 1-point sequence used to be silently indistinguishable from a
      // successful finish.
      let recorded = false;
      set((state) => {
        const active = state.activePolyline;
        if (!active) return {};
        // Browsers dispatch click, click, dblclick for one physical double-click
        // (never just dblclick) — handlePolylineClick runs on both leading
        // clicks before this fires from the dblclick handler, so a double-click
        // meant to "place the last point and finish" has already appended a
        // near-duplicate a few px from the one the user intended. Drop trailing
        // duplicate point(s) before validating/recording, mirroring
        // the Room tool's polygon close (same double-click-to-close gesture,
        // same fix).
        //
        // SCOPED to that one gesture on purpose (#2641 review). The screen
        // coordinates this compares are not the click-time ones: the animation
        // loop's `updateMeasurementScreenCoords` reprojects every placed point
        // on every camera move, so after orbiting towards a top-down view two
        // genuinely distinct vertices separated along the view ray collapse to
        // within DUPLICATE_POINT_SCREEN_RADIUS_PX of each other. Running this
        // on the Enter path (useKeyboardShortcuts.ts) or the close-loop click
        // path (selectionHandlers.ts) would then delete real vertices and
        // report a short length with nothing on screen to say so. Neither of
        // those gestures synthesises an extra click — Enter appends nothing,
        // and a close-loop click returns before `addPolylinePoint` — so
        // neither can produce the duplicate this exists to remove.
        //
        // At most ONE point is dropped: the browser generates exactly one extra
        // `click` per double-click, so removing more could only ever be eating
        // a vertex the user placed on purpose.
        let points = active.points;
        if (
          options?.fromDoubleClick &&
          points.length >= 2 &&
          isDuplicateClickPoint(points[points.length - 1], points[points.length - 2])
        ) {
          points = points.slice(0, -1);
        }
        const minPoints = closed ? 3 : 2;
        if (points.length < minPoints) return {};
        const measurement: PolylineMeasurement = {
          id: nextMeasurementId('pl'),
          points,
          closed,
          length: polylineLength(points, closed),
        };
        recorded = true;
        return {
          polylineMeasurements: [...state.polylineMeasurements, measurement],
          activePolyline: null,
        };
      });
      if (recorded) revealMeasurements();
      return recorded;
    },

    cancelPolyline: resetMeasureGesture,

    deletePolylineMeasurement: (id) => set((state) => ({
      polylineMeasurements: state.polylineMeasurements.filter((m) => m.id !== id),
    })),

    startRadius: (point) => set((state) => {
      if (state.activeRadius) return {}; // already accumulating — use addRadiusPoint
      return { activeRadius: { points: [point] } };
    }),

    addRadiusPoint: (point) => set((state) => {
      if (!state.activeRadius) return {};
      return { activeRadius: { points: [...state.activeRadius.points, point] } };
    }),

    finishRadius: (options) => {
      // Mirrors `finishPolyline`'s recorded/no-op contract — see its comment
      // for why the double-click duplicate drop is scoped to that one gesture.
      let recorded = false;
      set((state) => {
        const active = state.activeRadius;
        if (!active) return {};
        let points = active.points;
        if (
          options?.fromDoubleClick &&
          points.length >= 2 &&
          isDuplicateClickPoint(points[points.length - 1], points[points.length - 2])
        ) {
          points = points.slice(0, -1);
        }
        if (points.length < MIN_RADIUS_POINTS) return {};
        const measurement: RadiusMeasurement = {
          id: nextMeasurementId('rad'),
          points,
        };
        recorded = true;
        return {
          radiusMeasurements: [...state.radiusMeasurements, measurement],
          activeRadius: null,
        };
      });
      if (recorded) revealMeasurements();
      return recorded;
    },

    cancelRadius: resetMeasureGesture,

    deleteRadiusMeasurement: (id) => set((state) => ({
      radiusMeasurements: state.radiusMeasurements.filter((m) => m.id !== id),
    })),
  };
}
