/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Elements as a load of the source has them, to check supplied meshes against
 * (#16107): where each one is, and how much volume and surface it has.
 */

import { GeometryProcessor, type MeshData, type Vec3 } from '@ifc-lite/geometry';
import { GEOM_CLASS_OCCURRENCE, geometryClassOf } from '@ifc-lite/geometry/geometry-class';
import { totalYupOffset, type RenderFrameInfo } from '@ifc-lite/geometry/world-frame';

/** One element, summed over its meshes, in metres. */
export interface Measure {
  /** Min x, y, z, max x, y, z in the meshes' own frame. */
  bounds: number[];
  volume: number;
  area: number;
  /** Length of all triangle edges: an edge moved by d changes the area by at most its length times d. */
  edges: number;
  /** Largest stored coordinate, which decides how coarsely f32 rounds. */
  reach: number;
}

export interface Reference {
  elements: ReadonlyMap<number, Measure>;
  /** How far the load moved its meshes, Y-up. */
  shift: Vec3;
  /** The meshes of the elements asked for. */
  meshes: MeshData[];
}

/** f32 rounds a coordinate by at most 2^-24 of it, which two loads can do in opposite directions. */
const ROUNDING = 2 ** -23;
/** The same element in two loads may lie this far apart, in metres, or as far as its coordinates are rounded. */
const SAME_PLACE_M = 1e-3;
/**
 * The vertices of the same shape may differ by the rounding of their
 * coordinates, but at least by 1 and at most by 10 micrometres. Meshes rounded
 * more coarsely cannot prove a small cut.
 */
const FINEST_M = 1e-6;
const COARSEST_M = 1e-5;

/** Measure the occurrences in `meshes`, only those in `wanted` when given. */
export function measure(meshes: readonly MeshData[], wanted?: { has(id: number): boolean }): Map<number, Measure> {
  const measures = new Map<number, Measure>();
  const shown = meshes.filter((m) => geometryClassOf(m) === GEOM_CLASS_OCCURRENCE && (!wanted || wanted.has(m.expressId)));
  for (const { expressId, positions, origin = [0, 0, 0] } of shown) {
    let m = measures.get(expressId);
    if (!m) measures.set(expressId, m = { bounds: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], volume: 0, area: 0, edges: 0, reach: 0 });
    for (let i = 0; i < positions.length; i++) {
      const v = positions[i] + origin[i % 3];
      m.reach = Math.max(m.reach, Math.abs(positions[i]));
      m.bounds[i % 3] = Math.min(m.bounds[i % 3], v);
      m.bounds[i % 3 + 3] = Math.max(m.bounds[i % 3 + 3], v);
    }
  }
  for (const { expressId, positions: p, indices, origin = [0, 0, 0] } of shown) {
    const m = measures.get(expressId)!;
    // From the element's own corner, so that an open surface has the same volume wherever it lies.
    const [ox, oy, oz] = [origin[0] - m.bounds[0], origin[1] - m.bounds[1], origin[2] - m.bounds[2]];
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
      const [ux, uy, uz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
      const [vx, vy, vz] = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
      const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      m.volume += ((p[a] + ox) * nx + (p[a + 1] + oy) * ny + (p[a + 2] + oz) * nz) / 6;
      m.area += Math.hypot(nx, ny, nz) / 2;
      m.edges += Math.hypot(ux, uy, uz) + Math.hypot(vx, vy, vz) + Math.hypot(vx - ux, vy - uy, vz - uz);
    }
  }
  return measures;
}

/** How far `here`, moved by `shift`, lies from `there`, and whether that is the same place. */
export function placeGap(here: Measure, there: Measure, shift: Readonly<Vec3>): { gap: number; same: boolean } {
  const by = [shift.x, shift.y, shift.z];
  const gap = Math.max(...there.bounds.map((v, i) => Math.abs(here.bounds[i] + by[i % 3] - v)));
  return { gap, same: gap <= Math.max(SAME_PLACE_M, there.reach * ROUNDING) };
}

/** Whether both have the same volume and surface, but for the rounding of their vertices. */
export function sameShape(here: Measure, there: Measure): boolean {
  const moved = Math.min(COARSEST_M, Math.max(FINEST_M, here.reach * ROUNDING, there.reach * ROUNDING));
  return Math.abs(here.volume - there.volume) <= there.area * moved && Math.abs(here.area - there.area) <= there.edges * moved;
}

/**
 * Load the source with every opening cut. A processor the caller shares may
 * skip cuts, so one of the session's own does it, at the caller's detail. The
 * engine cuts a little differently in another frame, so it uses the `engineOffset`
 * (IFC Z-up) the caller states. Zero says that the meshes were moved back, not
 * how they were loaded. Keeps the meshes of `keep` only.
 */
export async function loadReference(
  gp: GeometryProcessor, shared: boolean, source: Uint8Array, keep: { has(id: number): boolean }, engineOffset?: Readonly<Vec3> | null,
): Promise<Reference> {
  const sharedRtcOffset = engineOffset && (engineOffset.x || engineOffset.y || engineOffset.z) ? { ...engineOffset } : undefined;
  const load = async (cutting: GeometryProcessor): Promise<Reference> => {
    const meshes: MeshData[] = [];
    let frame: RenderFrameInfo | undefined;
    // One batch, as `process()` does it, which takes no offset.
    for await (const event of cutting.processAdaptive(source, { sizeThreshold: Infinity, sharedRtcOffset })) {
      if (event.type === 'batch') meshes.push(...event.meshes);
      if (event.type === 'complete') frame = event.coordinateInfo;
    }
    return { elements: measure(meshes), shift: totalYupOffset(frame), meshes: meshes.filter((m) => keep.has(m.expressId)) };
  };
  if (!shared) return load(gp);
  const { mergeLayers, tessellationQuality } = gp.meshingSettings();
  using own = new GeometryProcessor({ mergeLayers, tessellationQuality: tessellationQuality ?? undefined });
  await own.init();
  return await load(own);
}
