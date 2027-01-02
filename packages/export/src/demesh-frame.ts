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

export type Shift = NonNullable<RenderFrameInfo['originShift']>;

/** The source as the session itself loads it. */
export interface Reference {
  /** Bounds per element as min x, y, z, max x, y, z, in the load's own frame. */
  places: ReadonlyMap<number, number[]>;
  /** How far the load moved its meshes, Y-up. */
  shift: Shift;
  /** The meshes of the elements with openings, and of the openings. */
  meshes: MeshData[];
}

export interface StatedFrame {
  coordinateInfo?: RenderFrameInfo;
  originShift?: Shift;
}

const ZERO: Shift = { x: 0, y: 0, z: 0 };
/** Two statements of one shift may differ by this much, in metres. */
const SAME_M = 1e-6;
/** The same element in two loads may lie this far apart, in metres. */
const SAME_PLACE_M = 1e-3;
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

/** Bounds of the occurrences in `meshes`, only those in `wanted` when given. */
export function placesOf(meshes: readonly MeshData[], wanted?: { has(id: number): boolean }): Map<number, number[]> {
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

/** How far `here`, moved by `by` (x, y, z), lies from `there`, and whether that is the same place. */
export function placeGap(here: readonly number[], there: readonly number[], by: readonly number[]): { gap: number; same: boolean } {
  const gap = Math.max(...there.map((v, i) => Math.abs(here[i] + by[i % 3] - v)));
  return { gap, same: gap <= SAME_PLACE_M };
}

/**
 * The full shift of supplied `meshes` as `simplifyMeshes` takes it: IFC Z-up
 * metres, engine and JS part summed.
 */
export async function demeshWorldOffset(
  gp: GeometryProcessor, source: Uint8Array, meshes: readonly MeshData[], { coordinateInfo, originShift }: StatedFrame,
  reference: () => Promise<Reference>,
): Promise<Shift> {
  if (coordinateInfo) {
    const other = coordinateInfo.originShift ?? ZERO;
    if (originShift && !(['x', 'y', 'z'] as const).every((k) => Math.abs(originShift[k] - other[k]) <= SAME_M)) {
      throw refuse('originShift differs from coordinateInfo.originShift');
    }
    if (await isComplete(gp, source, coordinateInfo)) return renderFrameWorldOffset(coordinateInfo);
  }

  const load = await reference();
  const pairs = [...placesOf(meshes, load.places)].map(([id, here]) => ({ here, there: load.places.get(id)! }));
  // originShift alone was documented in Y-up axes and worked in Z-up ones, so the meshes decide.
  const readings = coordinateInfo ? [totalYupOffset(coordinateInfo)] : [originShift ?? ZERO, ifcToViewerAxes(originShift ?? ZERO)];
  /** The readings that put most elements where the load has them, as a caller may have changed some, the closest first. */
  const fitting = readings.map((shift) => {
    const by = [shift.x - load.shift.x, shift.y - load.shift.y, shift.z - load.shift.z];
    const places = pairs.map(({ here, there }) => placeGap(here, there, by)).sort((m, n) => m.gap - n.gap);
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
