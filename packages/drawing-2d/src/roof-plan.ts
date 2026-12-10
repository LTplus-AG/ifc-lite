/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A roof in a plan: drawn whole down to its eaves, with its ridges, hips and valleys.
 *
 * A plan's projection stops at its band's floor, which is right for a floor but cuts a roof seen from above off
 * short: a roof plan whose projection is shallower than the roof is tall drew a contour at the band's floor, not the
 * eaves. A roof the band reaches into is projected down to its lowest point (`roofBands`).
 *
 * A roof that is not an extrusion (any IfcRoof with a body of its own) projects in a plan by its outline (the
 * `outlineProvider`, or the silhouette): the eaves and nothing inside them. Its slopes meet at creases that face the
 * viewer on both sides; those are the lines a roof plan adds (`roofCreaseLines`). A crease with one side turned away
 * is on the outline already, and one with both sides turned away is the roof's underside.
 *
 * Only for a plan (looking down, or up in a reflected ceiling plan) and only for an IfcRoof: in a plan, the creases
 * of other meshes (furniture, terrain, stairs) are tessellation more often than edges a drawing wants.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { DrawingLine, EdgeData, SectionPlaneConfig } from './types.js';
import { EdgeExtractor } from './edge-extractor.js';
import { computeFaceNormal, weldVertices } from './edge-weld.js';
import { type ProjectionBandDepths } from './projection-bands.js';
import { getViewDirectionForPlane, signedDepth } from './projection-depth.js';
import { vec3, vec3Dot, vec3Lerp, vec3Normalize } from './math.js';

/**
 * The least angle between two slopes that is drawn, 10 degrees: a ridge between two 5 degree slopes. Lower than the
 * generator's 30 degree crease angle, which leaves out the ridge of any roof pitched under 15 degrees.
 */
const ROOF_CREASE_DEGREES = 10;

/** How far a face must turn toward the viewer to count as seen, as the silhouette test's deadband. */
const FACING_EPSILON = 1e-4;

/** Slack under the roof's lowest point, so its eaves lie inside the band rather than on its floor. */
const BAND_MARGIN = 1e-3;

/** Scale-relative volume floor for trusting signed-volume outward orientation on a closed component. */
const WINDING_VOLUME_EPSILON = 1e-6;

const extractor = new EdgeExtractor(ROOF_CREASE_DEGREES);

/**
 * Orient individual triangles consistently per connected component across shared manifold edges, then orient each
 * closed component outward by signed volume (or preserve area-weighted majority winding on an open shell).
 * `MeshData.indices` does not guarantee uniform per-face winding, and a single reversed face can leave total volume
 * positive while breaking crease angles and the facing filter.
 */
function orientMeshFaces(mesh: MeshData): MeshData {
  const { positions, indices } = mesh;
  const vertexCount = Math.floor(positions.length / 3);
  const triangleCount = Math.floor(indices.length / 3);
  if (triangleCount === 0 || vertexCount < 3) return mesh;

  const { rep, tolerance } = weldVertices(positions);
  const triVerts = new Uint32Array(triangleCount * 3);
  const triArea2 = new Float64Array(triangleCount);
  const edgeFaces = new Map<number, number[]>();

  const addHalfEdge = (a: number, b: number, tri: number): void => {
    const min = a < b ? a : b;
    const max = a < b ? b : a;
    const key = min * vertexCount + max;
    let list = edgeFaces.get(key);
    if (!list) {
      list = [];
      edgeFaces.set(key, list);
    }
    list.push(tri, a < b ? 1 : -1);
  };

  for (let t = 0; t < triangleCount; t++) {
    const r0 = rep[indices[t * 3]];
    const r1 = rep[indices[t * 3 + 1]];
    const r2 = rep[indices[t * 3 + 2]];
    if (r0 === r1 || r1 === r2 || r2 === r0) continue;
    if (!computeFaceNormal(positions, r0, r1, r2, tolerance)) continue;
    triVerts[t * 3] = r0;
    triVerts[t * 3 + 1] = r1;
    triVerts[t * 3 + 2] = r2;
    const ax = positions[r0 * 3], ay = positions[r0 * 3 + 1], az = positions[r0 * 3 + 2];
    const e1x = positions[r1 * 3] - ax, e1y = positions[r1 * 3 + 1] - ay, e1z = positions[r1 * 3 + 2] - az;
    const e2x = positions[r2 * 3] - ax, e2y = positions[r2 * 3 + 1] - ay, e2z = positions[r2 * 3 + 2] - az;
    triArea2[t] = Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
    addHalfEdge(r0, r1, t);
    addHalfEdge(r1, r2, t);
    addHalfEdge(r2, r0, t);
  }

  const adj: number[][] = Array.from({ length: triangleCount }, () => []);
  const hasBoundaryEdge = new Uint8Array(triangleCount);
  for (const list of edgeFaces.values()) {
    if (list.length === 2) {
      hasBoundaryEdge[list[0]] = 1;
      continue;
    }
    if (list.length !== 4 || list[0] === list[2]) continue;
    const rel = list[1] !== list[3] ? 1 : -1;
    adj[list[0]].push(list[2], rel);
    adj[list[2]].push(list[0], rel);
  }

  const orient = new Int8Array(triangleCount);
  const queue: number[] = [];
  let anyFlipped = false;

  for (let seed = 0; seed < triangleCount; seed++) {
    if (triArea2[seed] === 0 || orient[seed] !== 0) continue;
    orient[seed] = 1;
    queue.length = 0;
    queue.push(seed);
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head];
      const curOrient = orient[cur];
      const neighbors = adj[cur];
      for (let i = 0; i < neighbors.length; i += 2) {
        const next = neighbors[i];
        if (orient[next] !== 0) continue;
        orient[next] = curOrient * neighbors[i + 1];
        queue.push(next);
      }
    }

    const ref = triVerts[seed * 3] * 3;
    const rx = positions[ref], ry = positions[ref + 1], rz = positions[ref + 2];
    let isClosed = true;
    let volume6 = 0;
    let majority = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < queue.length; i++) {
      const t = queue[i];
      if (hasBoundaryEdge[t]) isClosed = false;
      const s = orient[t];
      majority += s * triArea2[t];
      const b0 = triVerts[t * 3] * 3, b1 = triVerts[t * 3 + 1] * 3, b2 = triVerts[t * 3 + 2] * 3;
      const ax = positions[b0] - rx, ay = positions[b0 + 1] - ry, az = positions[b0 + 2] - rz;
      const bx = positions[b1] - rx, by = positions[b1 + 1] - ry, bz = positions[b1 + 2] - rz;
      const cx = positions[b2] - rx, cy = positions[b2 + 1] - ry, cz = positions[b2 + 2] - rz;
      volume6 += s * (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx));
      if (ax < minX) minX = ax; if (ax > maxX) maxX = ax;
      if (ay < minY) minY = ay; if (ay > maxY) maxY = ay;
      if (az < minZ) minZ = az; if (az > maxZ) maxZ = az;
      if (bx < minX) minX = bx; if (bx > maxX) maxX = bx;
      if (by < minY) minY = by; if (by > maxY) maxY = by;
      if (bz < minZ) minZ = bz; if (bz > maxZ) maxZ = bz;
      if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
      if (cz < minZ) minZ = cz; if (cz > maxZ) maxZ = cz;
    }
    const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
    const floor = WINDING_VOLUME_EPSILON * diag * diag * diag;
    const flipComponent = isClosed && Math.abs(volume6 / 6) > floor ? volume6 < 0 : majority < 0;
    if (flipComponent) {
      for (let i = 0; i < queue.length; i++) orient[queue[i]] = -orient[queue[i]];
    }
    for (let i = 0; i < queue.length; i++) {
      if (orient[queue[i]] < 0) { anyFlipped = true; break; }
    }
  }

  if (!anyFlipped) return mesh;
  const fixed = new Uint32Array(indices);
  for (let t = 0; t < triangleCount; t++) {
    if (orient[t] < 0) {
      const base = t * 3;
      const tmp = fixed[base + 1];
      fixed[base + 1] = fixed[base + 2];
      fixed[base + 2] = tmp;
    }
  }
  return { ...mesh, indices: fixed };
}

/** Whether `ifcType` is a roof whose creases a plan draws. */
export function isRoofType(ifcType: string | undefined | null): boolean {
  return typeof ifcType === 'string' && ifcType.toUpperCase() === 'IFCROOF';
}

/** `edge` as one piece per side of the cut, so a hip crossing it is solid below and dashed above. */
function splitAtCut(edge: EdgeData, plane: SectionPlaneConfig): EdgeData[] {
  const d0 = signedDepth(edge.v0, plane);
  const d1 = signedDepth(edge.v1, plane);
  if (!((d0 < 0 && d1 > 0) || (d0 > 0 && d1 < 0))) return [edge];
  const lerped = vec3Lerp(edge.v0, edge.v1, d0 / (d0 - d1));
  const mid = !plane.customPlane && plane.axis === 'y' ? vec3(lerped.x, plane.position, lerped.z) : lerped;
  return [{ ...edge, v1: mid }, { ...edge, v0: mid }];
}

/**
 * Consistently orient individual triangles of a roof mesh seen in a plan so creases, silhouettes and eaves agree
 * even when individual triangles have reversed winding. Returns `mesh` unchanged for non-roofs or non-plan views.
 */
export function orientRoofMesh(mesh: MeshData, plane: SectionPlaneConfig): MeshData {
  if (plane.axis !== 'y' || plane.customPlane || !isRoofType(mesh.ifcType)) return mesh;
  return orientMeshFaces(mesh);
}

/**
 * The projection lines of the creases of `mesh` whose two faces both face the viewer of `plane`: the ridges, hips and
 * valleys of a roof seen in a plan. None for a mesh that is not a roof or a plane that is not a plan's.
 */
export function roofCreaseLines(
  mesh: MeshData,
  plane: SectionPlaneConfig,
  bands: ProjectionBandDepths,
  alreadyOriented: boolean = false,
): DrawingLine[] {
  if (plane.axis !== 'y' || plane.customPlane || !isRoofType(mesh.ifcType)) return [];
  const view = vec3Normalize(getViewDirectionForPlane(plane));
  const target = alreadyOriented ? mesh : orientMeshFaces(mesh);
  const seen = extractor.extractEdges(target, { preserveNormals: true }).filter((e) => e.type === 'crease' && e.face0Normal !== null && e.face1Normal !== null
    && vec3Dot(e.face0Normal, view) < -FACING_EPSILON && vec3Dot(e.face1Normal, view) < -FACING_EPSILON);
  return extractor.edgesToProjectionLines(seen.flatMap((e) => splitAtCut(e, plane)), plane, bands);
}

/**
 * The bands `mesh` is projected with in a plan: `bands`, deepened to the lowest point of a roof that reaches into them
 * (or through the cut), so the roof is drawn to its eaves rather than cut off at the band's floor.
 */
export function roofBands(mesh: MeshData, plane: SectionPlaneConfig, bands: ProjectionBandDepths): ProjectionBandDepths {
  if (plane.axis !== 'y' || plane.customPlane || bands.below <= 0 || !isRoofType(mesh.ifcType)) return bands;
  const { positions, origin } = mesh;
  const [ox, oy, oz] = origin ?? [0, 0, 0];
  let nearest = -Infinity;
  let farthest = Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const d = signedDepth(vec3(positions[i] + ox, positions[i + 1] + oy, positions[i + 2] + oz), plane);
    if (d > nearest) nearest = d;
    if (d < farthest) farthest = d;
  }
  return nearest >= -bands.below && -farthest > bands.below ? { ...bands, below: -farthest + BAND_MARGIN } : bands;
}
