/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact witnesses of the doors and windows an elevation or section cut passes, so the opening lines
 * of `@ifc-lite/drawing-2d` (`buildElevationOpeningLines`) can be drawn without keeping any mesh: the
 * extreme vertices along the element's own three axes and along the view axis, which are all that
 * function measures (extent in the element's frame, nearest and farthest depth).
 */

import { openingFrameOf, type OpeningFrame } from '@ifc-lite/drawing-2d';
import type { MeshData } from '@ifc-lite/geometry';

export type Vec3Tuple = [number, number, number];

export interface Extremum {
  value: number;
  point: Vec3Tuple | null;
}

export const hi = (): Extremum => ({ value: -Infinity, point: null });
export const lo = (): Extremum => ({ value: Infinity, point: null });

export function updateMin(slot: Extremum, metric: number, x: number, y: number, z: number): void {
  if (metric < slot.value) { slot.value = metric; slot.point = [x, y, z]; }
}

export function updateMax(slot: Extremum, metric: number, x: number, y: number, z: number): void {
  if (metric > slot.value) { slot.value = metric; slot.point = [x, y, z]; }
}

export interface ElevationSummary {
  expressId: number;
  ifcType: string;
  modelIndex: number;
  localToWorld: number[];
  frame: OpeningFrame;
  /** World index (0 or 2) of the view axis. */
  axis: 0 | 2;
  /** Extrema along local X, local Y, local Z and the view axis (min then max of each). */
  extrema: Extremum[];
}

/** A summary for an opening with a usable placement, else null (`buildElevationOpeningLines` draws nothing for it). */
export function newElevationSummary(
  mesh: Pick<MeshData, 'expressId' | 'ifcType' | 'modelIndex'>,
  localToWorld: number[] | undefined,
  axis: 0 | 2,
): ElevationSummary | null {
  const frame = openingFrameOf(localToWorld);
  if (!frame || !localToWorld) return null;
  return {
    expressId: mesh.expressId,
    ifcType: mesh.ifcType ?? 'IfcDoor',
    modelIndex: mesh.modelIndex ?? 0,
    localToWorld,
    frame,
    axis,
    extrema: [lo(), hi(), lo(), hi(), lo(), hi(), lo(), hi()],
  };
}

export function addMeshToElevationSummary(summary: ElevationSummary, mesh: MeshData): void {
  const p = mesh.positions;
  const o = mesh.origin ?? [0, 0, 0];
  const { x, y, z } = summary.frame;
  const ex = summary.extrema;
  for (let i = 0; i + 2 < p.length; i += 3) {
    const wx = p[i] + o[0], wy = p[i + 1] + o[1], wz = p[i + 2] + o[2];
    if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) continue;
    const a = x[0] * wx + x[1] * wy + x[2] * wz;
    const b = y[0] * wx + y[1] * wy + y[2] * wz;
    const c = z[0] * wx + z[1] * wy + z[2] * wz;
    const d = summary.axis === 0 ? wx : wz;
    updateMin(ex[0], a, wx, wy, wz); updateMax(ex[1], a, wx, wy, wz);
    updateMin(ex[2], b, wx, wy, wz); updateMax(ex[3], b, wx, wy, wz);
    updateMin(ex[4], c, wx, wy, wz); updateMax(ex[5], c, wx, wy, wz);
    updateMin(ex[6], d, wx, wy, wz); updateMax(ex[7], d, wx, wy, wz);
  }
}

/** The witnesses as one small mesh carrying the opening's placement; null when the opening had no finite vertex. */
export function elevationSummaryToMesh(summary: ElevationSummary): MeshData | null {
  const pts = summary.extrema.map((e) => e.point);
  const first = pts[0];
  if (!first) return null;
  const positions = new Float32Array(pts.length * 3);
  pts.forEach((pt, i) => {
    const q = pt ?? first;
    positions[i * 3] = q[0] - first[0];
    positions[i * 3 + 1] = q[1] - first[1];
    positions[i * 3 + 2] = q[2] - first[2];
  });
  return {
    expressId: summary.expressId,
    ifcType: summary.ifcType,
    modelIndex: summary.modelIndex,
    positions,
    normals: new Float32Array(positions.length),
    indices: new Uint32Array(0),
    color: [0.5, 0.5, 0.5, 1],
    origin: [first[0], first[1], first[2]],
    localToWorld: summary.localToWorld,
  };
}
