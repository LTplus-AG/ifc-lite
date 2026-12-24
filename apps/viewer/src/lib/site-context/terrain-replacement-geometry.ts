/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { clipContextTerrain } from '@ifc-lite/tiles3d';
import type { MeshData } from '@ifc-lite/geometry';

export type TerrainTriangle = [[number, number], [number, number], [number, number]];
/** Vertices sent to the clipper, over all meshes. */
const MAX_INPUT_VERTICES = 20_000;
const MAX_TRIANGLES = 2048;
const MAX_OUTPUT_VERTICES = 100_000;
/** The clipper refuses larger values (`clip_terrain` in `terrain_clip.rs`). */
const MAX_VALUE = 1e12;
const usable = (value: number) => Math.abs(value) <= MAX_VALUE; // Not a number is not usable either.
export function terrainTriangles(meshes: readonly MeshData[], translation: readonly number[]): TerrainTriangle[] {
  if (meshes.reduce((n, m) => n + m.indices.length / 3, 0) > MAX_TRIANGLES) throw new Error('Terrain replacement triangle budget exceeded');
  const out: TerrainTriangle[] = [];
  for (const mesh of meshes) {
    const point = (i: number): [number, number] => [mesh.positions[i * 3] + (mesh.origin?.[0] ?? 0) + translation[0],
      mesh.positions[i * 3 + 2] + (mesh.origin?.[2] ?? 0) + translation[2]];
    for (let i = 0; i < mesh.indices.length; i += 3) out.push([point(mesh.indices[i]), point(mesh.indices[i + 1]), point(mesh.indices[i + 2])]);
  }
  return out;
}

interface ClipPart {
  mesh: MeshData;
  offset: number[];
  /** Triangles clear of the coverage, and the source vertices they use. */
  kept: { from: number[]; indices: number[] };
  /** Triangles the clipper has to look at, and the source vertices they use. */
  sent: { from: number[]; indices: number[] };
}

/** Collects triangles on a vertex list of their own that has each source vertex once. */
function collector() {
  const from: number[] = [];
  const indices: number[] = [];
  const at = new Map<number, number>();
  const add = (vertex: number) => {
    let index = at.get(vertex);
    if (index === undefined) {
      index = from.length;
      at.set(vertex, index);
      from.push(vertex);
    }
    indices.push(index);
  };
  return { from, indices, add };
}

/** Separate the triangles that can meet the coverage from those that cannot.
 * The clipper answers every triangle with vertices of its own, so sending it the
 * whole surface would grow a shared-vertex grid about six times with the first cut (#14742).
 * What the clipper would refuse is refused here, also where it is not sent. */
function clipPart(mesh: MeshData, bounds: readonly number[], translation: readonly number[]): ClipPart {
  const [minX, minZ, maxX, maxZ] = bounds;
  const { positions, normals, uvs } = mesh;
  const offset = [0, 1, 2].map(axis => (mesh.origin?.[axis] ?? 0) + translation[axis]);
  if (!offset.every(usable)) throw new Error('The position of the terrain is not a number, or is too large to cut.');
  const isUsable = (i: number) => usable(positions[i * 3] + offset[0]) && usable(positions[i * 3 + 1] + offset[1]) && usable(positions[i * 3 + 2] + offset[2])
    && usable(normals[i * 3]) && usable(normals[i * 3 + 1]) && usable(normals[i * 3 + 2]) && (!uvs || (usable(uvs[i * 2]) && usable(uvs[i * 2 + 1])));
  const kept = collector();
  const sent = collector();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = mesh.indices[t], b = mesh.indices[t + 1], c = mesh.indices[t + 2];
    const ax = positions[a * 3] + offset[0], az = positions[a * 3 + 2] + offset[2];
    const bx = positions[b * 3] + offset[0], bz = positions[b * 3 + 2] + offset[2];
    const cx = positions[c * 3] + offset[0], cz = positions[c * 3 + 2] + offset[2];
    const clear = (ax <= minX && bx <= minX && cx <= minX) || (ax >= maxX && bx >= maxX && cx >= maxX)
      || (az <= minZ && bz <= minZ && cz <= minZ) || (az >= maxZ && bz >= maxZ && cz >= maxZ);
    if (!isUsable(a) || !isUsable(b) || !isUsable(c)) throw new Error('The terrain has a point with a value that is not a number, or is too large to cut.');
    const { add } = clear ? kept : sent;
    add(a); add(b); add(c);
  }
  return { mesh, offset, kept, sent };
}

/** Actual decoded triangles, including their holes, drive subtraction. No
 * dataset extent is a replacement mask. Original buffers remain referenced.
 *
 * Triangles clear of the coverage keep their shared vertices, and vertices that are no
 * longer used are dropped. So neither the clipper's input nor the result has more vertices
 * than with the whole surface sent. */
export async function subtractTerrain(meshes: readonly MeshData[], coverage: TerrainTriangle[], translation: readonly number[]): Promise<MeshData[]> {
  if (coverage.length > MAX_TRIANGLES) throw new Error('Terrain replacement input budget exceeded');
  if (!coverage.flat(2).every(usable)) throw new Error('The outline to cut out has a coordinate that is not a number, or is too large to cut.');
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, z] of coverage.flat()) {
    bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], z);
    bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], z);
  }
  const parts: ClipPart[] = [];
  let sentVertices = 0;
  let verticesUsed = 0;
  for (const mesh of meshes) {
    if (mesh.entityIds || mesh.textureRef) throw new Error('Terrain replacement does not support merged or textured vertex channels');
    const part = clipPart(mesh, bounds, translation);
    sentVertices += part.sent.from.length;
    if (sentVertices > MAX_INPUT_VERTICES) throw new Error('Terrain replacement input budget exceeded');
    verticesUsed += part.kept.from.length;
    if (verticesUsed > MAX_OUTPUT_VERTICES) throw new Error('Terrain replacement output budget exceeded');
    parts.push(part);
  }
  const out: MeshData[] = [];
  for (const { mesh, offset, kept, sent } of parts) {
    const vertices = sent.from.map(i => [mesh.positions[i * 3] + offset[0], mesh.positions[i * 3 + 1] + offset[1], mesh.positions[i * 3 + 2] + offset[2],
      mesh.normals[i * 3], mesh.normals[i * 3 + 1], mesh.normals[i * 3 + 2], ...(mesh.uvs ? [mesh.uvs[i * 2], mesh.uvs[i * 2 + 1]] : [])]);
    const result = vertices.length
      ? JSON.parse(await clipContextTerrain(JSON.stringify({ vertices, indices: sent.indices, coverage }))) as { vertices: number[][]; indices: number[] }
      : { vertices: [], indices: [] };
    verticesUsed += result.vertices.length;
    if (verticesUsed > MAX_OUTPUT_VERTICES) throw new Error('Terrain replacement output budget exceeded');
    const first = kept.from.length;
    const count = first + result.vertices.length;
    const positions = new Float32Array(count * 3);
    const normals = new Float32Array(count * 3);
    const uvs = mesh.uvs ? new Float32Array(count * 2) : undefined;
    kept.from.forEach((from, at) => {
      positions.set(mesh.positions.subarray(from * 3, from * 3 + 3), at * 3);
      normals.set(mesh.normals.subarray(from * 3, from * 3 + 3), at * 3);
      if (mesh.uvs) uvs?.set(mesh.uvs.subarray(from * 2, from * 2 + 2), at * 2);
    });
    result.vertices.forEach((p, i) => {
      const at = first + i;
      positions.set([p[0] - offset[0], p[1] - offset[1], p[2] - offset[2]], at * 3);
      const length = Math.hypot(p[3], p[4], p[5]) || 1;
      normals.set([p[3] / length, p[4] / length, p[5] / length], at * 3);
      uvs?.set([p[6], p[7]], at * 2);
    });
    const indices = new Uint32Array(kept.indices.length + result.indices.length);
    indices.set(kept.indices);
    indices.set(result.indices.map(i => i + first), kept.indices.length);
    const { appearanceSource: _appearance, ...retained } = mesh;
    out.push({ ...retained, positions, normals, indices, ...(uvs ? { uvs } : {}) });
  }
  return out;
}
