/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The snap indicator drawn at the measurement cursor: one accent glyph per
 * snap kind, and the position it is drawn at.
 */

import React, { useMemo } from 'react';
import { SnapType, type SnapTarget } from '@ifc-lite/renderer/core';
import { OVERLAY_GLOW_FILTER } from '../../viewport-ui/scene';
import { ACCENT } from './measurement-overlay-style';
import type { MeasurementOverlaysProps } from './MeasurementVisuals';

/**
 * Where the snap indicator goes. Priority: activeMeasurement.current >
 * snapTarget projected position > hoverPosition (fallback). Keyed on the
 * coordinates, not the object identities, so a re-created but unmoved target
 * does not re-project.
 */
export function useSnapIndicatorPosition(
  activeMeasurement: MeasurementOverlaysProps['activeMeasurement'],
  snapTarget: SnapTarget | null,
  projectToScreen: MeasurementOverlaysProps['projectToScreen'],
  hoverPosition: MeasurementOverlaysProps['hoverPosition'],
): { x: number; y: number } | null {
  const activeX = activeMeasurement?.current.screenX;
  const activeY = activeMeasurement?.current.screenY;
  const snapX = snapTarget?.position.x;
  const snapY = snapTarget?.position.y;
  const snapZ = snapTarget?.position.z;
  const hoverX = hoverPosition?.x;
  const hoverY = hoverPosition?.y;
  return useMemo(() => {
    // During active measurement, use the measurement's current position
    if (activeX !== undefined && activeY !== undefined) {
      return { x: activeX, y: activeY };
    }
    // During hover, project the snap target's world position to screen
    // This ensures the indicator is at the actual snap point, not the cursor
    if (snapX !== undefined && snapY !== undefined && snapZ !== undefined && projectToScreen) {
      const projected = projectToScreen({ x: snapX, y: snapY, z: snapZ });
      if (projected) {
        return projected;
      }
    }
    // Fallback to hover position (cursor position)
    return hoverX !== undefined && hoverY !== undefined ? { x: hoverX, y: hoverY } : null;
  }, [activeX, activeY, snapX, snapY, snapZ, projectToScreen, hoverX, hoverY]);
}

export interface SnapIndicatorProps {
  screenX: number;
  screenY: number;
  snapType: SnapType;
}

/**
 * One glyph per snap kind, all in the accent (#5490): the shape says what was
 * snapped, so the kinds no longer each need a hue of their own. A
 * `Record<SnapType, …>` so a future SnapType without a glyph fails to compile
 * instead of silently rendering nothing (mirrors getBestSnapTarget's priority
 * map in snap-detector.ts).
 */
const SNAP_GLYPHS: Record<SnapType, (x: number, y: number) => React.ReactNode> = {
  // Vertex: filled dot (a point).
  [SnapType.VERTEX]: (x, y) => (
    <>
      <circle cx={x} cy={y} r="5" fill={ACCENT} opacity="0.3" />
      <circle cx={x} cy={y} r="2.5" fill={ACCENT} />
    </>
  ),
  // Edge: horizontal line with centre dot.
  [SnapType.EDGE]: (x, y) => (
    <>
      <line x1={x - 8} y1={y} x2={x + 8} y2={y} stroke={ACCENT} strokeWidth="2" strokeLinecap="round" />
      <circle cx={x} cy={y} r="2" fill={ACCENT} />
    </>
  ),
  // Face: filled square outline.
  [SnapType.FACE]: (x, y) => (
    <rect x={x - 5} y={y - 5} width="10" height="10" fill={ACCENT} fillOpacity="0.2" stroke={ACCENT} strokeWidth="1.5" />
  ),
  // Face centre: hollow square with centre dot.
  [SnapType.FACE_CENTER]: (x, y) => (
    <>
      <rect x={x - 5} y={y - 5} width="10" height="10" fill="none" stroke={ACCENT} strokeWidth="1.5" />
      <circle cx={x} cy={y} r="2" fill={ACCENT} />
    </>
  ),
  // Point cloud: a scan point, so a small dot inside a dotted ring, set apart
  // from the vertex's solid dot by shape now that both share the accent (#1860).
  [SnapType.POINT_CLOUD]: (x, y) => (
    <>
      <circle cx={x} cy={y} r="5" fill="none" stroke={ACCENT} strokeWidth="1.5" strokeDasharray="1.5,2" />
      <circle cx={x} cy={y} r="1.5" fill={ACCENT} />
    </>
  ),
};

export function SnapIndicator({ screenX, screenY, snapType }: SnapIndicatorProps) {
  return (
    <svg
      className="absolute inset-0 pointer-events-none"
      style={{ overflow: 'visible', pointerEvents: 'none' }}
      data-snap-kind={snapType}
    >
      {/* Outer glow ring - subtle pulsing indicator */}
      <circle
        cx={screenX}
        cy={screenY}
        r="10"
        fill="none"
        stroke={ACCENT}
        strokeWidth="1.5"
        strokeOpacity="0.4"
        filter={OVERLAY_GLOW_FILTER}
      />
      {SNAP_GLYPHS[snapType](screenX, screenY)}
    </svg>
  );
}
