/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How far the meshes of a {@link DemeshSession} were moved for rendering
 * (#16107). Simplified elements are written back by that distance. A complete
 * statement of it is taken at its word. Anything less is compared with where a
 * load of the source puts the same elements, and a difference is an error.
 */

import type { GeometryProcessor, MeshData } from '@ifc-lite/geometry';
import { ifcToViewerAxes, renderFrameWorldOffset, totalYupOffset, viewerToIfcAxes, type RenderFrameInfo } from '@ifc-lite/geometry/world-frame';
import { measure, placeGap, type Reference } from './demesh-reference.js';
export type { RenderFrameInfo };

export type Shift = NonNullable<RenderFrameInfo['originShift']>;

export interface StatedFrame {
  meshes?: readonly MeshData[];
  coordinateInfo?: RenderFrameInfo;
  originShift?: Shift;
}

const ZERO: Shift = { x: 0, y: 0, z: 0 };
/** Two statements of one shift may differ by this much, in metres. */
const SAME_M = 1e-6;
/** Two readings of one shift closer than this write the same file, in metres. */
const SAME_READING_M = 1e-5;
/** One reading is clearly the better one when the other leaves the meshes this many times farther off. */
const CLEARLY = 3;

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
  return true;
}

/** Whether `info` states both shifts. A load near the origin reports no engine offset, which the engine confirms. */
async function isComplete(gp: GeometryProcessor, source: Uint8Array, info: RenderFrameInfo): Promise<boolean> {
  if (!info.originShift) return false;
  if (info.wasmRtcOffset) return true;
  return 'shiftedBounds' in info && !await engineMoves(gp, source);
}

/**
 * The full shift of the session's meshes as `simplifyMeshes` takes it: IFC
 * Z-up metres, engine and JS part summed. `frame` is the session's own when it
 * meshed the source itself; then there is nothing to check.
 */
export async function demeshWorldOffset(
  gp: GeometryProcessor, source: Uint8Array, frame: RenderFrameInfo, { meshes, coordinateInfo, originShift }: StatedFrame,
  reference: () => Promise<Reference>,
): Promise<Shift> {
  if (!meshes) return renderFrameWorldOffset(frame);
  if (coordinateInfo) {
    const other = coordinateInfo.originShift ?? ZERO;
    if (originShift && !(['x', 'y', 'z'] as const).every((k) => Math.abs(originShift[k] - other[k]) <= SAME_M)) {
      throw refuse('originShift differs from coordinateInfo.originShift');
    }
    if (await isComplete(gp, source, coordinateInfo)) return renderFrameWorldOffset(coordinateInfo);
  }

  const load = await reference();
  const pairs = [...measure(meshes, load.elements)].map(([id, here]) => ({ here, there: load.elements.get(id)! }));
  // originShift alone was documented in Y-up axes and worked in Z-up ones, so the meshes decide.
  const readings = coordinateInfo ? [totalYupOffset(coordinateInfo)] : [originShift ?? ZERO, ifcToViewerAxes(originShift ?? ZERO)];
  /** The readings that put most elements where the load has them, as a caller may have changed some, the closest first. */
  const fitting = readings.map((shift) => {
    const back = { x: shift.x - load.shift.x, y: shift.y - load.shift.y, z: shift.z - load.shift.z };
    const places = pairs.map(({ here, there }) => placeGap(here, there, back)).sort((m, n) => m.gap - n.gap);
    return { shift, gap: places[places.length >> 1]?.gap ?? Infinity, fits: 2 * places.filter((p) => p.same).length > places.length };
  }).filter((r) => r.fits).sort((m, n) => m.gap - n.gap);
  const [best, other] = fitting;
  if (!best) throw refuse(`${coordinateInfo ? 'coordinateInfo is incomplete' : 'coordinateInfo is missing'} and the meshes are not where the file puts them`);
  if (other && other.gap <= CLEARLY * best.gap
    && (['x', 'y', 'z'] as const).some((k) => Math.abs(best.shift[k] - other.shift[k]) > SAME_READING_M)) {
    throw refuse('originShift fits the file about as well in Y-up as in Z-up axes');
  }
  return viewerToIfcAxes(best.shift);
}
