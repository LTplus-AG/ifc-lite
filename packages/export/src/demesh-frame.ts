/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How far the meshes of a {@link DemeshSession} were moved for rendering
 * (#16107). Simplified elements are written back by that distance, so for
 * meshes the caller supplies it is stated or checked, never assumed: the
 * engine is asked what it does to the source, and doubt is an error.
 */

import { NORMAL_COORD_THRESHOLD_M, type GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { renderFrameWorldOffset, viewerToIfcAxes, type RenderFrameInfo } from '@ifc-lite/geometry/world-frame';
export type { RenderFrameInfo };

type Shift = NonNullable<RenderFrameInfo['originShift']>;

interface StatedFrame {
  meshes?: readonly MeshData[];
  coordinateInfo?: RenderFrameInfo;
  originShift?: Shift;
}

const ZERO: Shift = { x: 0, y: 0, z: 0 };
/** Two statements of one shift may differ by this much, in metres. */
const SAME_M = 1e-6;
const same = (a: Shift, b: Shift): boolean =>
  Math.abs(a.x - b.x) <= SAME_M && Math.abs(a.y - b.y) <= SAME_M && Math.abs(a.z - b.z) <= SAME_M;

const refuse = (why: string): Error => new Error(
  `DemeshSession: ${why}, so simplified elements could be written to the wrong place. Pass coordinateInfo from the same `
  + 'result as the meshes (the complete event, or what process() returned), or omit meshes.',
);

/** Whether the engine moves this model towards the origin: its own pre-pass answers before anything is meshed. */
async function engineMoves(gp: GeometryProcessor, source: Uint8Array): Promise<boolean> {
  for await (const event of gp.processStreaming(source)) {
    if (event.type === 'rtcOffset') return event.hasRtc;
    if (event.type === 'batch' || event.type === 'complete') break;
  }
  throw refuse('the engine did not report whether it moves this model');
}

/**
 * The full shift of the session's meshes as `simplifyMeshes` takes it: IFC
 * Z-up metres, engine and JS part summed. `frame` is the session's own when it
 * meshed the source itself; then there is nothing to check.
 */
export async function demeshWorldOffset(
  gp: GeometryProcessor, source: Uint8Array, frame: RenderFrameInfo, { meshes, coordinateInfo, originShift = ZERO }: StatedFrame,
): Promise<Shift> {
  if (!meshes) return renderFrameWorldOffset(frame);
  const stated = !same(originShift, ZERO);
  if (coordinateInfo) {
    if (stated && !same(originShift, coordinateInfo.originShift ?? ZERO)) {
      throw refuse('originShift differs from coordinateInfo.originShift');
    }
    // Any stated engine offset is the caller's answer: a federation moves all its models by one of them.
    if (!coordinateInfo.wasmRtcOffset && await engineMoves(gp, source)) {
      throw refuse('coordinateInfo has no wasmRtcOffset although the engine moves this model');
    }
    return renderFrameWorldOffset(coordinateInfo);
  }

  if (!stated && await engineMoves(gp, source)) throw refuse('coordinateInfo is missing and the engine moves this model');
  // The JS side decides on the meshes, and the supplied ones may be a selection. Only a load of the source can tell.
  const { coordinateInfo: load } = await gp.process(source);
  const { originShift: moved, originalBounds: { min, max }, wasmRtcOffset: engine } = load;
  if (engine) {
    // Callers who worked around #16107 passed the engine's own offset.
    if (same(originShift, engine) && same(moved, ZERO)) return originShift;
    throw refuse('originShift is not the whole shift of this model');
  }
  if (!stated) {
    // A stream decides on its first batch alone, which can reach no further than the whole model.
    const reach = Math.max(
      Math.hypot(...(['x', 'y', 'z'] as const).map((k) => Math.max(Math.abs(min[k]), Math.abs(max[k])))),
      max.x - min.x, max.y - min.y, max.z - min.z,
    );
    if (reach > NORMAL_COORD_THRESHOLD_M) throw refuse('coordinateInfo is missing and this model is moved when it is loaded');
    return ZERO;
  }
  const turned = viewerToIfcAxes(originShift);
  if (same(originShift, turned) || same(originShift, viewerToIfcAxes(moved))) return originShift;
  if (same(originShift, moved)) return turned;
  throw refuse('originShift alone does not say which axes it is in');
}
