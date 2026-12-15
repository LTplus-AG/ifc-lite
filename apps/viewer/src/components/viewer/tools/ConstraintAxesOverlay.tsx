/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Orthogonal constraint axes drawn through a measurement's start point while
 * an axis lock is active: the three axes 2 m either side, the locked one solid.
 */

import type { MeasurementConstraintEdge } from '@/store/types';
import { HALO } from './measurement-overlay-style';
import type { MeasurementOverlaysProps } from './MeasurementVisuals';

export interface ConstraintAxesOverlayProps {
  start: NonNullable<MeasurementOverlaysProps['activeMeasurement']>['start'];
  constraintEdge: MeasurementConstraintEdge;
  projectToScreen: NonNullable<MeasurementOverlaysProps['projectToScreen']>;
}

export function ConstraintAxesOverlay({ start, constraintEdge, projectToScreen }: ConstraintAxesOverlayProps) {
  if (!constraintEdge.activeAxis) return null;
  const startWorld = start;
  const startScreen = { x: startWorld.screenX, y: startWorld.screenY };

  // Project axis endpoints to screen space
  const axisLength = 2.0; // 2 meters in world space

  const { axis1, axis2, axis3 } = constraintEdge.axes;
  const colors = constraintEdge.colors;

  // Calculate endpoints along each axis (positive and negative)
  const axis1End = projectToScreen({
    x: startWorld.x + axis1.x * axisLength,
    y: startWorld.y + axis1.y * axisLength,
    z: startWorld.z + axis1.z * axisLength,
  });
  const axis1Neg = projectToScreen({
    x: startWorld.x - axis1.x * axisLength,
    y: startWorld.y - axis1.y * axisLength,
    z: startWorld.z - axis1.z * axisLength,
  });
  const axis2End = projectToScreen({
    x: startWorld.x + axis2.x * axisLength,
    y: startWorld.y + axis2.y * axisLength,
    z: startWorld.z + axis2.z * axisLength,
  });
  const axis2Neg = projectToScreen({
    x: startWorld.x - axis2.x * axisLength,
    y: startWorld.y - axis2.y * axisLength,
    z: startWorld.z - axis2.z * axisLength,
  });
  const axis3End = projectToScreen({
    x: startWorld.x + axis3.x * axisLength,
    y: startWorld.y + axis3.y * axisLength,
    z: startWorld.z + axis3.z * axisLength,
  });
  const axis3Neg = projectToScreen({
    x: startWorld.x - axis3.x * axisLength,
    y: startWorld.y - axis3.y * axisLength,
    z: startWorld.z - axis3.z * axisLength,
  });

  if (!axis1End || !axis1Neg || !axis2End || !axis2Neg || !axis3End || !axis3Neg) return null;

  const activeAxis = constraintEdge.activeAxis;

  return (
    <svg
      className="absolute inset-0 pointer-events-none"
      style={{ overflow: 'visible', pointerEvents: 'none' }}
    >
      {/* Axis 1 */}
      <line
        x1={axis1Neg.x}
        y1={axis1Neg.y}
        x2={axis1End.x}
        y2={axis1End.y}
        stroke={colors.axis1}
        strokeWidth={activeAxis === 'axis1' ? 3 : 1.5}
        strokeOpacity={activeAxis === 'axis1' ? 0.9 : 0.3}
        strokeDasharray={activeAxis === 'axis1' ? 'none' : '4,4'}
        strokeLinecap="round"
      />
      {/* Axis 2 */}
      <line
        x1={axis2Neg.x}
        y1={axis2Neg.y}
        x2={axis2End.x}
        y2={axis2End.y}
        stroke={colors.axis2}
        strokeWidth={activeAxis === 'axis2' ? 3 : 1.5}
        strokeOpacity={activeAxis === 'axis2' ? 0.9 : 0.3}
        strokeDasharray={activeAxis === 'axis2' ? 'none' : '4,4'}
        strokeLinecap="round"
      />
      {/* Axis 3 */}
      <line
        x1={axis3Neg.x}
        y1={axis3Neg.y}
        x2={axis3End.x}
        y2={axis3End.y}
        stroke={colors.axis3}
        strokeWidth={activeAxis === 'axis3' ? 3 : 1.5}
        strokeOpacity={activeAxis === 'axis3' ? 0.9 : 0.3}
        strokeDasharray={activeAxis === 'axis3' ? 'none' : '4,4'}
        strokeLinecap="round"
      />
      {/* Center origin dot */}
      <circle
        cx={startScreen.x}
        cy={startScreen.y}
        r="4"
        fill={HALO}
        stroke={colors[activeAxis]}
        strokeWidth="2"
      />
    </svg>
  );
}
