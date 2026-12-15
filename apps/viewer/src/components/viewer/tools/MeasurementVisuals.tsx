/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * SVG measurement overlay visualizations (lines, snap indicators) and the
 * world-anchored labels (`WorldLabel`, #5502): ink when finished, accent
 * while live. Lines still use the store's per-frame `screenX`/`screenY`;
 * labels anchor to the world point through the scene projector, which is
 * the same camera projection one frame apart at most.
 */

import React from 'react';
import type { Measurement, SnapVisualization, ActivePolyline, PolylineMeasurement } from '@/store';
import type { MeasurementConstraintEdge } from '@/store/types';
import type { SnapTarget } from '@ifc-lite/renderer/core';
import { formatDistance } from './formatDistance';
import { distanceComponents, formatAxisDeltas, formatHorizontalVertical } from './measure-modes/components';
import { inclination, formatInclination } from './measure-modes/inclination';
import { polylineOpenLength, polylineBasisLabelKey } from './measure-modes/polyline';
import { CLOSE_LOOP_SCREEN_RADIUS_PX } from '../measureHandlers';
import { useTranslation } from '@/i18n/useTranslation';
import { OVERLAY_GLOW_FILTER, WorldLabel } from '../../viewport-ui/scene';
import { INK, ACCENT, HALO } from './measurement-overlay-style';
import { measurementOverlaysPropsEqual } from './measurement-overlays-equal';
import { SnapIndicator, useSnapIndicatorPosition } from './MeasurementSnapIndicator';
import { ConstraintAxesOverlay } from './ConstraintAxesOverlay';
import { SnapVisualizationOverlay } from './SnapVisualizationOverlay';

export { measurementOverlaysPropsEqual } from './measurement-overlays-equal';

// Label placement: centred above its anchor. `translate` composes with the
// inline `transform` WorldLabel writes for `offset`, so the card ends up
// centred horizontally with its bottom edge 6 px above the point.
const LABEL_OFFSET = { dx: 0, dy: -6 };
const LABEL_CLASS = '-translate-x-1/2 -translate-y-full leading-tight';
const SUB_CLASS = 'text-2xs text-overlay-ink-muted';

type Point3 = { x: number; y: number; z: number };

function midpoint(a: Point3, b: Point3): Point3 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
}

function centroid(points: readonly Point3[]): Point3 {
  const n = points.length;
  return {
    x: points.reduce((s, p) => s + p.x, 0) / n,
    y: points.reduce((s, p) => s + p.y, 0) / n,
    z: points.reduce((s, p) => s + p.z, 0) / n,
  };
}

/** dX/dY/dZ, H/V and inclination under a distance label (#2199 §4). */
function Breakdown({ components, unitDisplayOverrides }: { components: ReturnType<typeof distanceComponents>; unitDisplayOverrides: Record<string, string> }) {
  return (
    <div className={SUB_CLASS}>
      <div>{formatAxisDeltas(components, unitDisplayOverrides)}</div>
      <div>{formatHorizontalVertical(components, unitDisplayOverrides)}</div>
      <div>{formatInclination(inclination(components))}</div>
    </div>
  );
}

export interface MeasurementOverlaysProps {
  measurements: Measurement[];
  /** Point mode's placed point, drawn as the pending-point mark (as is a just-set Distance start). */
  pending: { screenX: number; screenY: number } | null;
  // `current` carries world x/y/z (the store's ActiveMeasurement uses a full
  // MeasurePoint) so the live label can show the same axis breakdown.
  activeMeasurement: { start: { screenX: number; screenY: number; x: number; y: number; z: number }; current: { screenX: number; screenY: number; x: number; y: number; z: number }; distance: number } | null;
  snapTarget: SnapTarget | null;
  snapVisualization: SnapVisualization | null;
  hoverPosition?: { x: number; y: number } | null;
  projectToScreen?: (worldPos: { x: number; y: number; z: number }) => { x: number; y: number } | null;
  constraintEdge?: MeasurementConstraintEdge | null;
  /** The user's per-unit-type display override (#1573); defaults to none so
   *  callers that don't pass it keep the previous auto-scaled-metric labels. */
  unitDisplayOverrides?: Record<string, string>;
  /** In-progress multi-click polyline sequence (#2199), or null when the
   *  Measure tool is in drag mode / has nothing accumulated yet. */
  activePolyline?: ActivePolyline | null;
  /** Finished polyline measurements (open length or closed perimeter). */
  polylineMeasurements?: PolylineMeasurement[];
}

export const MeasurementOverlays = React.memo(function MeasurementOverlays({ measurements, pending, activeMeasurement, snapTarget, snapVisualization, hoverPosition, projectToScreen, constraintEdge, unitDisplayOverrides = {}, activePolyline = null, polylineMeasurements = [] }: MeasurementOverlaysProps) {
  const { t } = useTranslation();
  // Priority: activeMeasurement.current > snapTarget projected position > hoverPosition (fallback)
  const snapIndicatorPos = useSnapIndicatorPosition(activeMeasurement, snapTarget, projectToScreen, hoverPosition);

  // A just-set Distance start (#8785): the end has not left the start yet (a
  // tap, which has no hover, or a click before the first move). It draws as the
  // pending-point mark, not a zero-length line with a "0 mm" label.
  const startOnly = activeMeasurement?.distance === 0;
  const pendingMark = pending ?? (startOnly ? activeMeasurement.start : null);

  return (
    <>
      {/* Completed measurements */}
      {measurements.map((m) => {
        const components = distanceComponents(m.start, m.end);
        return (
        <div key={m.id} className="pointer-events-none">
          {/* Line connecting start and end */}
          <svg
            className="absolute inset-0 pointer-events-none"
            style={{ overflow: 'visible', pointerEvents: 'none' }}
          >
            <line
              x1={m.start.screenX}
              y1={m.start.screenY}
              x2={m.end.screenX}
              y2={m.end.screenY}
              stroke={INK}
              strokeWidth="2"
              strokeDasharray="6,3"
              filter={OVERLAY_GLOW_FILTER}
            />
            {/* Start point */}
            <circle
              cx={m.start.screenX}
              cy={m.start.screenY}
              r="5"
              fill={HALO}
              stroke={INK}
              strokeWidth="2"
            />
            {/* End point */}
            <circle
              cx={m.end.screenX}
              cy={m.end.screenY}
              r="5"
              fill={HALO}
              stroke={INK}
              strokeWidth="2"
            />
          </svg>

          {/* Distance label at the midpoint: ink, the measurement is finished. */}
          <WorldLabel worldPoint={midpoint(m.start, m.end)} offset={LABEL_OFFSET} className={LABEL_CLASS}>
            <div className="font-medium">{formatDistance(m.distance, unitDisplayOverrides)}</div>
            {/* Axis breakdown, derived on render (see measure-modes/components). */}
            <Breakdown components={components} unitDisplayOverrides={unitDisplayOverrides} />
          </WorldLabel>
        </div>
        );
      })}

      {/* Completed polyline measurements (#2199 multi-click mode) */}
      {polylineMeasurements.map((pl) => {
        if (pl.points.length < 2) return null;
        const pathPoints = pl.closed ? [...pl.points, pl.points[0]] : pl.points;
        const d = pathPoints.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.screenX} ${p.screenY}`).join(' ');
        return (
          <div key={pl.id} className="pointer-events-none">
            <svg className="absolute inset-0 pointer-events-none" style={{ overflow: 'visible', pointerEvents: 'none' }}>
              <path d={d} fill="none" stroke={INK} strokeWidth="2" strokeDasharray="6,3" filter={OVERLAY_GLOW_FILTER} />
              {pl.points.map((p, i) => (
                <circle key={i} cx={p.screenX} cy={p.screenY} r="4" fill={HALO} stroke={INK} strokeWidth="2" />
              ))}
            </svg>
            {/* Label at the vertex centroid — stable regardless of point
                order, and always inside a closed loop. Basis is printed
                alongside the number, never left implicit (#2199). */}
            <WorldLabel worldPoint={centroid(pl.points)} offset={LABEL_OFFSET} className={LABEL_CLASS}>
              <div className={SUB_CLASS}>{t(polylineBasisLabelKey(pl.closed))}</div>
              <div className="font-medium">{formatDistance(pl.length, unitDisplayOverrides)}</div>
            </WorldLabel>
          </div>
        );
      })}

      {/* In-progress polyline sequence (#2199 multi-click mode) */}
      {activePolyline && activePolyline.points.length >= 1 && (() => {
        const points = activePolyline.points;
        const last = points[points.length - 1];
        const first = points[0];
        const canClose = points.length >= 3;
        const placedD = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.screenX} ${p.screenY}`).join(' ');
        const runningLength = polylineOpenLength(points);
        return (
          <div className="pointer-events-none">
            <svg className="absolute inset-0 pointer-events-none" style={{ overflow: 'visible', pointerEvents: 'none' }}>
              <path d={placedD} fill="none" stroke={ACCENT} strokeWidth="2" strokeDasharray="6,3" strokeOpacity="0.85" filter={OVERLAY_GLOW_FILTER} />
              {/* Rubber-band segment to the cursor's current snap/hover position. */}
              {hoverPosition && (
                <line
                  x1={last.screenX}
                  y1={last.screenY}
                  x2={hoverPosition.x}
                  y2={hoverPosition.y}
                  stroke={ACCENT}
                  strokeWidth="1.5"
                  strokeDasharray="3,3"
                  strokeOpacity="0.5"
                />
              )}
              {points.map((p, i) => (
                <circle key={i} cx={p.screenX} cy={p.screenY} r="5" fill={HALO} stroke={ACCENT} strokeWidth="2" />
              ))}
              {/* First point gets a visible "close the loop here" ring once
                  there are enough points to close (>= 3) — clicking inside
                  this ring finishes as a closed perimeter instead of adding
                  another point (see isNearPolylineStart in measureHandlers.ts,
                  same radius). */}
              {canClose && (
                <circle
                  cx={first.screenX}
                  cy={first.screenY}
                  r={CLOSE_LOOP_SCREEN_RADIUS_PX}
                  fill="none"
                  stroke={ACCENT}
                  strokeWidth="1.5"
                  strokeDasharray="2,2"
                  strokeOpacity="0.8"
                />
              )}
            </svg>
            {/* Live running length at the last placed point: accent. */}
            <WorldLabel worldPoint={last} active offset={LABEL_OFFSET} className={LABEL_CLASS}>
              <div className={SUB_CLASS}>
                {t('measure.visuals.polylineSoFar', { basis: t('measure.polyline.basisLength'), count: points.length })}
              </div>
              <div className="font-medium">{formatDistance(runningLength, unitDisplayOverrides)}</div>
            </WorldLabel>
          </div>
        );
      })()}

      {/* Active measurement (live preview while dragging) */}
      {activeMeasurement && !startOnly && (
        <div className="pointer-events-none">
          <svg
            className="absolute inset-0 pointer-events-none"
            style={{ overflow: 'visible', pointerEvents: 'none' }}
          >
            {/* Animated dashed line (marching ants effect) */}
            <line
              x1={activeMeasurement.start.screenX}
              y1={activeMeasurement.start.screenY}
              x2={activeMeasurement.current.screenX}
              y2={activeMeasurement.current.screenY}
              stroke={ACCENT}
              strokeWidth="2"
              strokeDasharray="6,3"
              strokeOpacity="0.7"
              filter={OVERLAY_GLOW_FILTER}
            />
            {/* Start point */}
            <circle
              cx={activeMeasurement.start.screenX}
              cy={activeMeasurement.start.screenY}
              r="6"
              fill={HALO}
              stroke={ACCENT}
              strokeWidth="2"
              filter={OVERLAY_GLOW_FILTER}
            />
            {/* Current point (slightly larger, pulsing) */}
            <circle
              cx={activeMeasurement.current.screenX}
              cy={activeMeasurement.current.screenY}
              r="7"
              fill={HALO}
              stroke={ACCENT}
              strokeWidth="2"
              filter={OVERLAY_GLOW_FILTER}
              className="animate-pulse"
            />
          </svg>

          {/* Live distance label: accent while dragging. Mirrors the finished
              label's breakdown — the drag is exactly when a setting-out user
              wants dX/dY/dZ, so the live readout must not be the poorer one. */}
          <WorldLabel worldPoint={midpoint(activeMeasurement.start, activeMeasurement.current)} active offset={LABEL_OFFSET} className={LABEL_CLASS}>
            <div className="font-medium">{formatDistance(activeMeasurement.distance, unitDisplayOverrides)}</div>
            <Breakdown components={distanceComponents(activeMeasurement.start, activeMeasurement.current)} unitDisplayOverrides={unitDisplayOverrides} />
          </WorldLabel>
        </div>
      )}

      {/* Orthogonal constraint axes visualization */}
      {activeMeasurement && constraintEdge?.activeAxis && projectToScreen && (
        <ConstraintAxesOverlay start={activeMeasurement.start} constraintEdge={constraintEdge} projectToScreen={projectToScreen} />
      )}

      {snapVisualization && <SnapVisualizationOverlay snapVisualization={snapVisualization} projectToScreen={projectToScreen} />}

      {/* Snap indicator */}
      {snapTarget && snapIndicatorPos && (
        <SnapIndicator
          screenX={snapIndicatorPos.x}
          screenY={snapIndicatorPos.y}
          snapType={snapTarget.type}
        />
      )}

      {/* Pending point: a just-set Distance start, or Point mode's placed point */}
      {pendingMark && (
        <svg
          className="absolute inset-0 pointer-events-none"
          style={{ overflow: 'visible', pointerEvents: 'none' }}
        >
          <circle cx={pendingMark.screenX} cy={pendingMark.screenY} r="5" fill="none" stroke={ACCENT} strokeWidth="1.5" />
          <circle cx={pendingMark.screenX} cy={pendingMark.screenY} r="2.5" fill={ACCENT} />
        </svg>
      )}
    </>
  );
}, measurementOverlaysPropsEqual);
