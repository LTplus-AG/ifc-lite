/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { clipContextTerrain } from '@ifc-lite/tiles3d';
import type { MeshData } from '@ifc-lite/geometry';

export type TerrainTriangle = [[number, number], [number, number], [number, number]];
const MAX_INPUT_VERTICES = 20_000;
const MAX_TRIANGLES = 2048;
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
/** Actual decoded triangles, including their holes, drive subtraction. No
 * dataset extent is a replacement mask. Original buffers remain referenced. */
export async function subtractTerrain(meshes: readonly MeshData[], coverage: TerrainTriangle[], translation: readonly number[]): Promise<MeshData[]> {
  if (meshes.reduce((n, m) => n + m.positions.length / 3, 0) > MAX_INPUT_VERTICES || coverage.length > MAX_TRIANGLES) {
    throw new Error('Terrain replacement input budget exceeded');
  }
  const out: MeshData[] = [];
  let verticesUsed = 0;
  for (const mesh of meshes) {
    if (mesh.entityIds || mesh.textureRef) throw new Error('Terrain replacement does not support merged or textured vertex channels');
    const offset = [0, 1, 2].map(axis => (mesh.origin?.[axis] ?? 0) + translation[axis]);
    const vertices: number[][] = [];
    for (let i = 0; i < mesh.positions.length; i += 3) {
      vertices.push([mesh.positions[i] + offset[0], mesh.positions[i + 1] + offset[1], mesh.positions[i + 2] + offset[2],
        mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2], ...(mesh.uvs ? [mesh.uvs[i / 3 * 2], mesh.uvs[i / 3 * 2 + 1]] : [])]);
    }
    const result = JSON.parse(await clipContextTerrain(JSON.stringify({ vertices, indices: [...mesh.indices], coverage }))) as { vertices: number[][]; indices: number[] };
    verticesUsed += result.vertices.length;
    if (verticesUsed > MAX_OUTPUT_VERTICES) throw new Error('Terrain replacement output budget exceeded');
    const positions = new Float32Array(result.vertices.length * 3);
    const normals = new Float32Array(positions.length);
    const uvs = mesh.uvs ? new Float32Array(result.vertices.length * 2) : undefined;
    result.vertices.forEach((p, i) => {
      positions.set([p[0] - offset[0], p[1] - offset[1], p[2] - offset[2]], i * 3);
      const length = Math.hypot(p[3], p[4], p[5]) || 1;
      normals.set([p[3] / length, p[4] / length, p[5] / length], i * 3);
      uvs?.set([p[6], p[7]], i * 2);
    });
    const { appearanceSource: _appearance, ...retained } = mesh;
    out.push({ ...retained, positions, normals, indices: new Uint32Array(result.indices), ...(uvs ? { uvs } : {}) });
  }
  return out;
}
