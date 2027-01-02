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

/** What a footprint preview shows and what it does not establish. It is stored with the snapshot, so it stays English. */
export function describePreview({ extruded, measured, estimated, grounded }: { extruded: number; measured: number; estimated: number; grounded: number }): string {
  const accuracy = 'horizontal conversion accuracy is unestablished.';
  if (!extruded) return 'VISUALIZATION PLANE ONLY: Z=0 is not ground height or measured elevation. Vertical CRS and source heights are unknown; no extrusion or trusted analysis placement. Horizontal conversion accuracy is unestablished.';
  if (measured) return `OPT-IN MASSING PREVIEW (${extruded} extruded, ${measured} with a measured height, ${estimated} visibly estimated, ${grounded} seated on sampled terrain): Estimated heights remain unmeasured; ${accuracy}`;
  if (grounded) return `OPT-IN MASSING PREVIEW (${extruded} extruded, ${estimated} visibly estimated, ${grounded} seated on sampled terrain): Missing heights remain unmeasured; ${accuracy}`;
  return `OPT-IN MASSING PREVIEW (${extruded} extruded, ${estimated} visibly estimated): Z=0 base plane is not measured ground elevation. Missing heights remain unmeasured; ${accuracy}`;
}

export const MAX_MASSING_INPUT_BYTES = 16 * 1024 * 1024;
export const MAX_MASSING_FALLBACK_CALLS = 256;
export const MAX_MASSING_FALLBACK_BYTES = 32 * 1024 * 1024;

const utf8Encoder = new TextEncoder();
const utf8ByteLength = (text: string): number => utf8Encoder.encode(text).byteLength;

function isHardMassingError(error: unknown): boolean {
  return (
    error instanceof SiteContextFormatError
    || error instanceof SyntaxError
    || error instanceof TypeError
    || error instanceof RangeError
    || error instanceof ReferenceError
    || error instanceof URIError
    || error instanceof EvalError
    || (typeof WebAssembly !== 'undefined' && (
      error instanceof WebAssembly.RuntimeError
      || error instanceof WebAssembly.CompileError
      || error instanceof WebAssembly.LinkError
    ))
  );
}

export interface ExtrudeBatchResult {
  results: Array<{ mesh: RustMassingMesh } | { refused: string }>;
  /** Root refusal when a multi-item batch had every outline refused by the massing engine. */
  allRefusedError?: unknown;
}

/**
 * Extrude every outline under explicit aggregate UTF-8 serialization and retry budgets,
 * returning per-item refusal diagnostics even when every outline in a multi-item batch was refused.
 * Hard format, budget, protocol, and runtime errors propagate immediately without bisection.
 */
export async function extrudeBatch(
  inputs: Record<string, unknown>[],
  extrude: (inputJson: string) => Promise<string> | string,
  limits: { maxInputBytes?: number; maxFallbackCalls?: number; maxFallbackBytes?: number } = {},
): Promise<ExtrudeBatchResult> {
  if (inputs.length === 0) return { results: [] };
  const maxInputBytes = limits.maxInputBytes ?? MAX_MASSING_INPUT_BYTES;
  const maxFallbackCalls = limits.maxFallbackCalls ?? MAX_MASSING_FALLBACK_CALLS;
  const maxFallbackBytes = limits.maxFallbackBytes ?? MAX_MASSING_FALLBACK_BYTES;

  const encoded: string[] = new Array(inputs.length);
  const encodedBytes: number[] = new Array(inputs.length);
  let totalBytes = 2; // '[' + ']'
  for (let i = 0; i < inputs.length; i++) {
    const item = JSON.stringify(inputs[i]);
    const itemBytes = utf8ByteLength(item);
    totalBytes += itemBytes + (i > 0 ? 1 : 0);
    if (totalBytes > maxInputBytes) {
      throw new SiteContextFormatError(`Footprint massing request exceeds serialization budget (${maxInputBytes} bytes)`);
    }
    encoded[i] = item;
    encodedBytes[i] = itemBytes;
  }

  const runRange = async (start: number, end: number): Promise<RustMassingMesh[]> => {
    const payload = `[${encoded.slice(start, end).join(',')}]`;
    const raw = await extrude(payload);
    let meshes: unknown;
    try {
      meshes = JSON.parse(raw);
    } catch (error) {
      throw new SiteContextFormatError(
        `Massing returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!Array.isArray(meshes) || meshes.length !== end - start) {
      throw new SiteContextFormatError('Massing returned a different number of buildings than requested');
    }
    return meshes as RustMassingMesh[];
  };

  let rootReason: unknown;
  try {
    const meshes = await runRange(0, inputs.length);
    return { results: meshes.map(mesh => ({ mesh })) };
  } catch (error) {
    if (isHardMassingError(error)) throw error;
    rootReason = error;
  }

  if (inputs.length === 1) {
    return { results: [{ refused: rootReason instanceof Error ? rootReason.message : String(rootReason) }] };
  }

  const results: Array<{ mesh: RustMassingMesh } | { refused: string }> = new Array(inputs.length);
  let fallbackCalls = 0;
  let fallbackBytes = 0;

  const rangeBytes = (start: number, end: number): number => {
    let bytes = 2;
    for (let i = start; i < end; i++) bytes += encodedBytes[i] + (i > start ? 1 : 0);
    return bytes;
  };

  const isolate = async (start: number, end: number): Promise<void> => {
    const count = end - start;
    if (count <= 0) return;
    const cost = rangeBytes(start, end);
    if (fallbackCalls >= maxFallbackCalls || fallbackBytes + cost > maxFallbackBytes) {
      const msg = 'Massing fallback retry budget exceeded';
      for (let i = start; i < end; i++) results[i] = { refused: msg };
      return;
    }
    fallbackCalls++;
    fallbackBytes += cost;
    try {
      const meshes = await runRange(start, end);
      for (let i = 0; i < meshes.length; i++) results[start + i] = { mesh: meshes[i] };
      return;
    } catch (error) {
      if (isHardMassingError(error)) throw error;
      if (count === 1) {
        results[start] = { refused: error instanceof Error ? error.message : String(error) };
        return;
      }
      const mid = start + Math.floor(count / 2);
      await isolate(start, mid);
      await isolate(mid, end);
    }
  };

  const mid = Math.floor(inputs.length / 2);
  await isolate(0, mid);
  await isolate(mid, inputs.length);

  // Nothing worked, so the engine failed rather than an outline.
  if (results.every(result => 'refused' in result)) {
    return { results, allRefusedError: rootReason };
  }
  return { results };
}

/**
 * Extrude every outline under explicit aggregate UTF-8 serialization and retry budgets.
 * Each item is serialized and measured once; if a batch fails, bounded divide-and-conquer
 * isolation separates bad outlines without O(N) re-serialization or unbounded retries.
 */
export async function extrudeEach(
  inputs: Record<string, unknown>[],
  extrude: (inputJson: string) => Promise<string> | string,
  limits: { maxInputBytes?: number; maxFallbackCalls?: number; maxFallbackBytes?: number } = {},
): Promise<Array<{ mesh: RustMassingMesh } | { refused: string }>> {
  const batch = await extrudeBatch(inputs, extrude, limits);
  if (batch.allRefusedError !== undefined) throw batch.allRefusedError;
  return batch.results;
}
