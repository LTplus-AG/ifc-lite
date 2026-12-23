/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { clipContextTerrain } from '@ifc-lite/tiles3d';
import type { MeshData } from '@ifc-lite/geometry';

export type TerrainTriangle = [[number, number], [number, number], [number, number]];
/** Vertices sent to the clipper in one call, over all meshes. */
const MAX_INPUT_VERTICES = 20_000;
const MAX_TRIANGLES = 2048;
/** Vertices of the finished meshes together, over all meshes. */
const MAX_OUTPUT_VERTICES = 100_000;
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
  /** Triangles clear of the coverage, still on the mesh's own vertices. */
  kept: number[];
  /** Triangles the clipper has to look at, on their own compact vertex list. */
  vertices: number[][];
  indices: number[];
}

/** Separate the triangles that can meet the coverage from those that cannot.
 * The clipper answers every triangle with vertices of its own, so sending it the
 * whole surface would grow a shared-vertex grid about six times per cut (#14742). */
function clipPart(mesh: MeshData, bounds: readonly number[], translation: readonly number[]): ClipPart {
  const [minX, minZ, maxX, maxZ] = bounds;
  const { positions, normals, uvs } = mesh;
  const offset = [0, 1, 2].map(axis => (mesh.origin?.[axis] ?? 0) + translation[axis]);
  const kept: number[] = [];
  const vertices: number[][] = [];
  const indices: number[] = [];
  const sent = new Map<number, number>();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = mesh.indices[t], b = mesh.indices[t + 1], c = mesh.indices[t + 2];
    const ax = positions[a * 3] + offset[0], az = positions[a * 3 + 2] + offset[2];
    const bx = positions[b * 3] + offset[0], bz = positions[b * 3 + 2] + offset[2];
    const cx = positions[c * 3] + offset[0], cz = positions[c * 3 + 2] + offset[2];
    if ((ax <= minX && bx <= minX && cx <= minX) || (ax >= maxX && bx >= maxX && cx >= maxX)
      || (az <= minZ && bz <= minZ && cz <= minZ) || (az >= maxZ && bz >= maxZ && cz >= maxZ)) {
      kept.push(a, b, c);
      continue;
    }
    for (const i of [a, b, c]) {
      let at = sent.get(i);
      if (at === undefined) {
        at = vertices.length;
        sent.set(i, at);
        vertices.push([positions[i * 3] + offset[0], positions[i * 3 + 1] + offset[1], positions[i * 3 + 2] + offset[2],
          normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2], ...(uvs ? [uvs[i * 2], uvs[i * 2 + 1]] : [])]);
      }
      indices.push(at);
    }
  }
  return { mesh, offset, kept, vertices, indices };
}

/** Actual decoded triangles, including their holes, drive subtraction. No
 * dataset extent is a replacement mask. Original buffers remain referenced.
 *
 * Every result mesh starts with the vertices of its source mesh, in order and
 * unchanged; the vertices a cut adds follow them. */
export async function subtractTerrain(meshes: readonly MeshData[], coverage: TerrainTriangle[], translation: readonly number[]): Promise<MeshData[]> {
  if (coverage.length > MAX_TRIANGLES) throw new Error('Terrain replacement input budget exceeded');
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
    verticesUsed += mesh.positions.length / 3;
    if (verticesUsed > MAX_OUTPUT_VERTICES) throw new Error('Terrain replacement output budget exceeded');
    const part = clipPart(mesh, bounds, translation);
    sentVertices += part.vertices.length;
    if (sentVertices > MAX_INPUT_VERTICES) throw new Error('Terrain replacement input budget exceeded');
    parts.push(part);
  }
  const out: MeshData[] = [];
  for (const { mesh, offset, kept, vertices, indices } of parts) {
    const result = indices.length
      ? JSON.parse(await clipContextTerrain(JSON.stringify({ vertices, indices, coverage }))) as { vertices: number[][]; indices: number[] }
      : { vertices: [], indices: [] };
    verticesUsed += result.vertices.length;
    if (verticesUsed > MAX_OUTPUT_VERTICES) throw new Error('Terrain replacement output budget exceeded');
    const sourceVertices = mesh.positions.length / 3;
    const count = sourceVertices + result.vertices.length;
    const positions = new Float32Array(count * 3);
    const normals = new Float32Array(count * 3);
    const uvs = mesh.uvs ? new Float32Array(count * 2) : undefined;
    positions.set(mesh.positions);
    normals.set(mesh.normals);
    if (mesh.uvs) uvs?.set(mesh.uvs);
    result.vertices.forEach((p, i) => {
      const at = sourceVertices + i;
      positions.set([p[0] - offset[0], p[1] - offset[1], p[2] - offset[2]], at * 3);
      const length = Math.hypot(p[3], p[4], p[5]) || 1;
      normals.set([p[3] / length, p[4] / length, p[5] / length], at * 3);
      uvs?.set([p[6], p[7]], at * 2);
    });
    const nextIndices = new Uint32Array(kept.length + result.indices.length);
    nextIndices.set(kept);
    nextIndices.set(result.indices.map(i => i + sourceVertices), kept.length);
    const { appearanceSource: _appearance, ...retained } = mesh;
    out.push({ ...retained, positions, normals, indices: nextIndices, ...(uvs ? { uvs } : {}) });
  }
  return out;
}
