/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Snap feedback beyond the cursor glyph: the snapped edge in 3D-projected
 * screen space (with corner rings at a vertex) and the face-snap cross.
 */

import type { SnapVisualization } from '@/store';
import { OVERLAY_GLOW_FILTER } from '../../viewport-ui/scene';
import { ACCENT, HALO } from './measurement-overlay-style';
import type { MeasurementOverlaysProps } from './MeasurementVisuals';

export interface SnapVisualizationOverlayProps {
  snapVisualization: SnapVisualization;
  projectToScreen?: MeasurementOverlaysProps['projectToScreen'];
}

export function SnapVisualizationOverlay({ snapVisualization, projectToScreen }: SnapVisualizationOverlayProps) {
  return (
    <>
      {/* Edge highlight - draw full edge in 3D-projected screen space */}
      {snapVisualization?.edgeLine3D && projectToScreen && (() => {
        const start = projectToScreen(snapVisualization.edgeLine3D.v0);
        const end = projectToScreen(snapVisualization.edgeLine3D.v1);
        if (!start || !end) return null;

        // Corner position (at v0 or v1)
        const cornerPos = snapVisualization.cornerRings
          ? (snapVisualization.cornerRings.atStart ? start : end)
          : null;

        return (
          <svg
            className="absolute inset-0 pointer-events-none"
            style={{ overflow: 'visible', pointerEvents: 'none' }}
          >
            {/* Edge line with snap color (orange for edges) */}
            <line
              x1={start.x}
              y1={start.y}
              x2={end.x}
              y2={end.y}
              stroke={ACCENT}
              strokeWidth="4"
              strokeOpacity="0.9"
              strokeLinecap="round"
              filter={OVERLAY_GLOW_FILTER}
            />
            {/* Outer glow line for better visibility */}
            <line
              x1={start.x}
              y1={start.y}
              x2={end.x}
              y2={end.y}
              stroke={ACCENT}
              strokeWidth="8"
              strokeOpacity="0.3"
              strokeLinecap="round"
            />
            {/* Edge endpoints */}
            <circle cx={start.x} cy={start.y} r="4" fill={ACCENT} fillOpacity="0.6" />
            <circle cx={end.x} cy={end.y} r="4" fill={ACCENT} fillOpacity="0.6" />

            {/* Corner rings - shows strong attraction at corners */}
            {cornerPos && snapVisualization.cornerRings && (
              <>
                {/* Outer pulsing ring */}
                <circle
                  cx={cornerPos.x}
                  cy={cornerPos.y}
                  r="18"
                  fill="none"
                  stroke={ACCENT}
                  strokeWidth="2"
                  strokeOpacity="0.4"
                  className="animate-pulse"
                />
                {/* Middle ring */}
                <circle
                  cx={cornerPos.x}
                  cy={cornerPos.y}
                  r="12"
                  fill="none"
                  stroke={ACCENT}
                  strokeWidth="2"
                  strokeOpacity="0.6"
                />
                {/* Inner ring */}
                <circle
                  cx={cornerPos.x}
                  cy={cornerPos.y}
                  r="6"
                  fill={ACCENT}
                  fillOpacity="0.8"
                  stroke={HALO}
                  strokeWidth="1"
                />
                {/* Center dot */}
                <circle
                  cx={cornerPos.x}
                  cy={cornerPos.y}
                  r="2"
                  fill={HALO}
                />
                {/* Valence indicators (small dots around corner) */}
                {snapVisualization.cornerRings.valence >= 3 && (
                  <>
                    <circle cx={cornerPos.x - 10} cy={cornerPos.y} r="2" fill={ACCENT} fillOpacity="0.7" />
                    <circle cx={cornerPos.x + 10} cy={cornerPos.y} r="2" fill={ACCENT} fillOpacity="0.7" />
                    <circle cx={cornerPos.x} cy={cornerPos.y - 10} r="2" fill={ACCENT} fillOpacity="0.7" />
                  </>
                )}
              </>
            )}
          </svg>
        );
      })()}

      {/* Plane indicator - subtle grid/cross for face snaps */}
      {snapVisualization?.planeIndicator && (
        <svg
          className="absolute inset-0 pointer-events-none"
          style={{ overflow: 'visible', pointerEvents: 'none' }}
        >
          {/* Cross indicator */}
          <line
            x1={snapVisualization.planeIndicator.x - 20}
            y1={snapVisualization.planeIndicator.y}
            x2={snapVisualization.planeIndicator.x + 20}
            y2={snapVisualization.planeIndicator.y}
            stroke={ACCENT}
            strokeWidth="2"
            strokeOpacity="0.4"
          />
          <line
            x1={snapVisualization.planeIndicator.x}
            y1={snapVisualization.planeIndicator.y - 20}
            x2={snapVisualization.planeIndicator.x}
            y2={snapVisualization.planeIndicator.y + 20}
            stroke={ACCENT}
            strokeWidth="2"
            strokeOpacity="0.4"
          />
          {/* Small circle at center */}
          <circle
            cx={snapVisualization.planeIndicator.x}
            cy={snapVisualization.planeIndicator.y}
            r="4"
            fill={ACCENT}
            fillOpacity="0.6"
          />
        </svg>
      )}
    </>
  );
}
