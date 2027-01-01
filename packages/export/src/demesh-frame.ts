/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { renderFrameWorldOffset, totalYupOffset, type RenderFrameInfo } from '@ifc-lite/geometry/world-frame';
export type { RenderFrameInfo };

/** The engine moves a model whose coordinates exceed this (`LARGE_COORD_THRESHOLD_METERS`). */
const FAR_M = 1000;

interface StatedFrame {
  meshes?: readonly MeshData[];
  coordinateInfo?: RenderFrameInfo;
  originShift?: RenderFrameInfo['originShift'];
}

/** The frame the caller stated for its meshes. Two different answers are an error, not a silent choice. */
export function demeshFrame({ coordinateInfo, originShift }: StatedFrame): RenderFrameInfo {
  if (!coordinateInfo) return { originShift };
  const stated = coordinateInfo.originShift;
  if (originShift && (['x', 'y', 'z'] as const).some((k) => originShift[k] !== (stated?.[k] ?? 0))) {
    throw new Error('DemeshSession: originShift differs from coordinateInfo.originShift. Pass coordinateInfo only.');
  }
  return coordinateInfo;
}

/**
 * The full shift of the session's meshes as `simplifyMeshes` takes it: IFC
 * Z-up metres, engine and JS part summed (#16107).
 *
 * Meshes supplied without their `coordinateInfo` may carry an engine shift
 * nobody stated, and every written element would land that far away. Their
 * placements are absolute, so it shows when most far placements have their
 * mesh near the origin instead. Two limits: coordinates that are large in the
 * geometry, not the placement, leave no trace, and geometry that really leads
 * from a far placement back to the origin looks the same. `coordinateInfo`
 * settles both, so nothing is checked when it is given.
 */
export function demeshWorldOffset(frame: RenderFrameInfo, { meshes, coordinateInfo }: StatedFrame) {
  if (meshes && !coordinateInfo) {
    const shift = totalYupOffset(frame);
    let far = 0;
    let moved = 0;
    for (const { positions: p, origin: o, localToWorld: m } of meshes) {
      const placed = m?.length === 16 && p.length >= 3 ? Math.hypot(m[3], m[7], m[11]) : 0;
      if (placed <= FAR_M) continue;
      far++;
      const at = Math.hypot(p[0] + (o?.[0] ?? 0) + shift.x, p[1] + (o?.[1] ?? 0) + shift.y, p[2] + (o?.[2] ?? 0) + shift.z);
      if (at * 2 < placed) moved++;
    }
    if (moved * 2 > far) {
      throw new Error(
        'DemeshSession: coordinateInfo is missing for the supplied meshes, which lie near the origin although their IFC '
        + 'placements do not; pass the coordinateInfo of the complete event, or of the process() result, they came from.',
      );
    }
  }
  return renderFrameWorldOffset(frame);
}
