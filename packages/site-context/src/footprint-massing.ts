/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Building bodies from the shared Rust massing engine, merged per footprint feature. */

import type { CityModelData } from './city-model.js';
import { SiteContextFormatError } from './glb-validation.js';

interface RustMassingPart {
  name: string;
  first_index?: number;
  index_count?: number;
  firstIndex?: number;
  indexCount?: number;
}

export interface RustMassingMesh {
  id: string;
  origin: [number, number, number];
  positions: number[];
  normals: number[];
  indices: number[];
  parts?: RustMassingPart[];
  estimated: boolean;
  height_provenance: string;
  height_m: number;
  min_height_m: number;
}

interface ResolvedPartRange {
  name: string;
  firstIndex: number;
  indexCount: number;
}

function resolveMassingPartRanges(mesh: RustMassingMesh): ResolvedPartRange[] {
  if (Array.isArray(mesh.parts) && mesh.parts.length > 0) {
    const ranges: ResolvedPartRange[] = [];
    let cursor = 0;
    let valid = true;
    for (const part of mesh.parts) {
      const firstIndex = part.first_index ?? part.firstIndex;
      const indexCount = part.index_count ?? part.indexCount;
      if (typeof firstIndex !== 'number' || typeof indexCount !== 'number' || !Number.isSafeInteger(firstIndex) || !Number.isSafeInteger(indexCount) || indexCount < 0 || indexCount % 3 !== 0 || firstIndex !== cursor) {
        valid = false;
        break;
      }
      if (indexCount > 0) ranges.push({ name: part.name, firstIndex, indexCount });
      cursor += indexCount;
    }
    if (valid && cursor === mesh.indices.length && ranges.length > 0) return ranges;
  }
  return [{
    name: mesh.estimated ? 'estimated-massing' : 'source-height-massing',
    firstIndex: 0,
    indexCount: mesh.indices.length,
  }];
}

export function mergeExtrudedParts(
  entries: Array<{ mesh: RustMassingMesh; groundZ: number | null; foundationDepth: number }>,
): {
  origin: [number, number, number];
  mesh: CityModelData['features'][number]['mesh'];
  estimated: boolean;
  heightProvenance: string;
  groundElevation: number | null;
} {
  const allGrounded = entries.every((e) => typeof e.groundZ === 'number' && Number.isFinite(e.groundZ));
  const anyGrounded = entries.some((e) => typeof e.groundZ === 'number' && Number.isFinite(e.groundZ));
  if (anyGrounded && !allGrounded) {
    throw new Error('Cannot merge grounded and ungrounded multipart footprint parts');
  }
  const groundElevation = allGrounded ? Math.min(...entries.map((e) => e.groundZ as number)) : null;
  const first = entries[0];
  const baseOrigin: [number, number, number] = [
    first.mesh.origin[0],
    first.mesh.origin[1],
    first.mesh.origin[2] + (first.groundZ ?? 0),
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const partBuckets = new Map<string, number[]>();

  for (const { mesh, groundZ, foundationDepth } of entries) {
    const partOriginZ = mesh.origin[2] + (groundZ ?? 0);
    const dx = mesh.origin[0] - baseOrigin[0];
    const dy = mesh.origin[1] - baseOrigin[1];
    const dz = partOriginZ - baseOrigin[2];
    const applySkirt = groundZ !== null && foundationDepth > 0;
    const vBase = positions.length / 3;

    for (let i = 0; i < mesh.positions.length; i += 3) {
      let z = mesh.positions[i + 2];
      if (applySkirt && Math.abs(z - mesh.min_height_m) < 1e-4) z -= foundationDepth;
      positions.push(mesh.positions[i] + dx, mesh.positions[i + 1] + dy, z + dz);
      normals.push(mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]);
    }
    for (const range of resolveMassingPartRanges(mesh)) {
      let bucket = partBuckets.get(range.name);
      if (!bucket) { bucket = []; partBuckets.set(range.name, bucket); }
      const end = range.firstIndex + range.indexCount;
      for (let k = range.firstIndex; k < end; k++) bucket.push(mesh.indices[k] + vBase);
    }
  }

  const orderedNames = [...partBuckets.keys()].sort((a, b) => {
    const rank = (name: string) => (name === 'roof' ? 0 : name === 'wall' ? 1 : 2);
    return rank(a) - rank(b);
  });
  const indices: number[] = [];
  const parts: CityModelData['features'][number]['mesh']['parts'] = [];
  const semanticBase = { type: 'Building', estimated: first.mesh.estimated, height_provenance: first.mesh.height_provenance };
  for (let i = 0; i < orderedNames.length; i++) {
    const name = orderedNames[i];
    const bucket = partBuckets.get(name)!;
    if (bucket.length === 0) continue;
    const firstIndex = indices.length;
    for (const idx of bucket) indices.push(idx);
    parts.push({
      name,
      first_index: firstIndex,
      index_count: bucket.length,
      geometry_index: 0,
      surface_index: i,
      boundary_path: [],
      lod: '1',
      semantic: { ...semanticBase, surface: name },
    });
  }

  return {
    origin: baseOrigin,
    mesh: { positions, normals, indices, parts },
    estimated: entries.some((entry) => entry.mesh.estimated),
    heightProvenance: first.mesh.height_provenance,
    groundElevation,
  };
}

/**
 * Extrude every outline. The bridge refuses a whole batch for one outline it cannot build,
 * so then each one is tried alone and only the refused ones are left out, with the reason.
 */
export async function extrudeEach(
  inputs: Record<string, unknown>[],
  extrude: (inputJson: string) => Promise<string> | string,
): Promise<Array<{ mesh: RustMassingMesh } | { refused: string }>> {
  const run = async (batch: Record<string, unknown>[]) => JSON.parse(await extrude(JSON.stringify(batch))) as RustMassingMesh[];
  let reason: unknown;
  try {
    const meshes = await run(inputs);
    if (meshes.length === inputs.length) return meshes.map(mesh => ({ mesh }));
    throw new SiteContextFormatError('Massing returned a different number of buildings than requested');
  } catch (error) {
    reason = error;
  }
  const results: Array<{ mesh: RustMassingMesh } | { refused: string }> = [];
  for (const input of inputs) {
    try {
      const [mesh] = inputs.length > 1 ? await run([input]) : [];
      if (!mesh) throw reason;
      results.push({ mesh });
    } catch (error) {
      results.push({ refused: error instanceof Error ? error.message : String(error) });
    }
  }
  // Nothing worked, so the engine failed rather than an outline.
  if (inputs.length > 1 && results.every(result => 'refused' in result)) throw reason;
  return results;
}
