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
import { GEOM_CLASS_OCCURRENCE, geometryClassOf } from '@ifc-lite/geometry/geometry-class';
import { ifcToViewerAxes, renderFrameWorldOffset, totalYupOffset, viewerToIfcAxes, type RenderFrameInfo } from '@ifc-lite/geometry/world-frame';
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
/** The same element in two loads may differ by this much, in metres or as a part of its size. */
const SAME_PLACE_M = 1e-3;
const SAME_PLACE_OF_SIZE = 1e-6;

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

/** Bounds per element as min x, y, z, max x, y, z, in the meshes' own frame. */
function placesOf(meshes: readonly MeshData[], wanted?: ReadonlyMap<number, number[]>): Map<number, number[]> {
  const places = new Map<number, number[]>();
  for (const mesh of meshes) {
    const { expressId, positions, origin = [0, 0, 0] } = mesh;
    if (geometryClassOf(mesh) !== GEOM_CLASS_OCCURRENCE || (wanted && !wanted.has(expressId))) continue;
    let box = places.get(expressId);
    if (!box) places.set(expressId, box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    for (let i = 0; i < positions.length; i++) {
      const v = positions[i] + origin[i % 3];
      box[i % 3] = Math.min(box[i % 3], v);
      box[i % 3 + 3] = Math.max(box[i % 3 + 3], v);
    }
  }
  return places;
}

/**
 * The full shift of the session's meshes as `simplifyMeshes` takes it: IFC
 * Z-up metres, engine and JS part summed. `frame` is the session's own when it
 * meshed the source itself; then there is nothing to check.
 */
export async function demeshWorldOffset(
  gp: GeometryProcessor, source: Uint8Array, frame: RenderFrameInfo, { meshes, coordinateInfo, originShift }: StatedFrame,
): Promise<Shift> {
  if (!meshes) return renderFrameWorldOffset(frame);
  if (coordinateInfo) {
    const other = coordinateInfo.originShift ?? ZERO;
    if (originShift && !(['x', 'y', 'z'] as const).every((k) => Math.abs(originShift[k] - other[k]) <= SAME_M)) {
      throw refuse('originShift differs from coordinateInfo.originShift');
    }
    if (await isComplete(gp, source, coordinateInfo)) return renderFrameWorldOffset(coordinateInfo);
  }

  const supplied = placesOf(meshes);
  const load = await gp.process(source);
  const loaded = placesOf(load.meshes, supplied);
  const loadedBy = totalYupOffset(load.coordinateInfo);
  /** Whether `shift` puts the meshes where the load has them: most elements, as a caller may have changed some. */
  const fits = (shift: Shift): boolean => 2 * [...loaded].filter(([id, there]) => {
    const size = Math.max(there[3] - there[0], there[4] - there[1], there[5] - there[2]);
    return there.every((v, i) => {
      const axis = (['x', 'y', 'z'] as const)[i % 3];
      return Math.abs(supplied.get(id)![i] + shift[axis] - v - loadedBy[axis]) <= Math.max(SAME_PLACE_M, size * SAME_PLACE_OF_SIZE);
    });
  }).length > loaded.size;
  // originShift alone was documented in Y-up axes and worked in Z-up ones, so the meshes decide.
  const readings = coordinateInfo ? [totalYupOffset(coordinateInfo)] : [originShift ?? ZERO, ifcToViewerAxes(originShift ?? ZERO)];
  const reading = readings.find(fits);
  if (!reading) throw refuse(`${coordinateInfo ? 'coordinateInfo is incomplete' : 'coordinateInfo is missing'} and the meshes are not where the file puts them`);
  return viewerToIfcAxes(reading);
}
