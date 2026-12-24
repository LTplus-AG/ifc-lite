/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { parseGLBToMeshData as readMeshes } from '@ifc-lite/cache';

/**
 * GLB container and element mapping. Geometry is read by `@ifc-lite/cache`, the
 * one glTF reader of this repo.
 */

interface GlbNode {
  mesh?: number;
  extras?: { expressId?: number; [key: string]: unknown };
  [key: string]: unknown;
}
interface GlbJson {
  asset: { version?: string; generator?: string; [key: string]: unknown };
  nodes?: GlbNode[];
  meshes?: unknown[];
  [key: string]: unknown;
}

// Public return type keeps `json: any` to preserve v7.x backward compatibility
// for callers reading arbitrary glTF 2.0 fields (e.g. `json.scenes[0]`).
// Internal callers in this module use `parseGlbTyped` for structured access.
type ParsedGlb = {
  json: any;
  bin: Uint8Array;
};

type TypedParsedGlb = {
  json: GlbJson;
  bin: Uint8Array;
};

function parseGlbTyped(glb: Uint8Array): TypedParsedGlb {
  if (glb.byteLength < 12) throw new Error('GLB file too small for header');
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const magic = dv.getUint32(0, true);
  if (magic !== 0x46546c67) throw new Error('Invalid GLB magic');
  const version = dv.getUint32(4, true);
  if (version !== 2) throw new Error(`Unsupported GLB version: ${version}`);
  const totalLen = dv.getUint32(8, true);
  if (totalLen > glb.byteLength) throw new Error('Invalid GLB length');

  let offset = 12;
  let json: GlbJson | null = null;
  let bin: Uint8Array | null = null;
  // Bound the walk by the DECLARED (and above, validated <= glb.byteLength)
  // `totalLen`, not the raw buffer length. Using `glb.byteLength` here let a
  // buffer with bytes appended after a legitimate GLB's end (e.g. a phantom
  // chunk with the BIN magic) get parsed as additional real chunks — the
  // last BIN/JSON chunk found wins, so an attacker-appended trailing chunk
  // silently REPLACED the genuine bin/json. The walk now stops at `totalLen`,
  // so such a trailing chunk is ignored rather than adopted; the file itself
  // is not rejected. Each chunk is also checked against `totalLen` so a chunkLen
  // that overruns the declared length throws instead of `subarray` silently
  // clamping to a truncated view (mirrors the guard in the sibling GLB
  // reader, `@ifc-lite/cache`'s `glb.ts`).
  while (offset + 8 <= totalLen) {
    const chunkLen = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    offset += 8;
    if (offset + chunkLen > totalLen) {
      throw new Error(
        `GLB chunk extends beyond declared length: offset=${offset} chunkLen=${chunkLen} totalLen=${totalLen}`,
      );
    }
    const chunk = glb.subarray(offset, offset + chunkLen);
    offset += chunkLen;
    if (chunkType === 0x4e4f534a) {
      const txt = new TextDecoder().decode(chunk);
      json = JSON.parse(txt);
    } else if (chunkType === 0x004e4942) {
      bin = chunk;
    }
    // 4-byte alignment is already baked into chunkLen in GLB; offset is aligned.
  }

  if (!json || !bin) throw new Error('Invalid GLB: missing JSON or BIN chunk');
  return { json, bin };
}

export function parseGLB(glb: Uint8Array): ParsedGlb {
  return parseGlbTyped(glb);
}

/**
 * Count the meshes declared in an IFC-Lite-generated GLB. Zero means the export
 * carries no render geometry — a structurally valid but empty GLB. The
 * CLI / MCP exporters use this to fail loud instead of writing an empty file as
 * "success" (e.g. malformed-but-parseable input, or a filter whose matched
 * entities have no triangulated representation). Only the GLB JSON metadata chunk
 * is parsed; the multi-GB binary mesh buffer (the separate BIN chunk) is not, so
 * the cost is bounded by the metadata size and dwarfed by the meshing it follows.
 */
export function countGlbMeshes(glb: Uint8Array): number {
  let json: GlbJson;
  try {
    ({ json } = parseGlbTyped(glb));
  } catch {
    // A malformed / truncated / non-GLB buffer has no countable meshes. Return 0
    // so callers treat it as an empty export (and fail loud) rather than crashing
    // on the parse with an opaque stack trace.
    return 0;
  }
  return Array.isArray(json?.meshes) ? json.meshes.length : 0;
}

export function extractGlbMapping(glb: Uint8Array): Record<string, { node: number; mesh: number }> {
  const { json } = parseGlbTyped(glb);
  const out: Record<string, { node: number; mesh: number }> = {};
  const nodes: GlbNode[] = Array.isArray(json?.nodes) ? json.nodes : [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const meshIdx = typeof n?.mesh === 'number' ? n.mesh : null;
    const expressId = n?.extras?.expressId;
    if (meshIdx !== null && typeof expressId === 'number') {
      out[String(expressId)] = { node: i, mesh: meshIdx };
    }
  }
  return out;
}

/**
 * The meshes of a GLB, one per primitive, read by `@ifc-lite/cache`. A mesh
 * whose node names no element has `expressId` 0.
 */
export function parseGLBToMeshData(glb: Uint8Array): MeshData[] {
  const { json, bin } = parseGlbTyped(glb);
  // The reader would number such a mesh by its node.
  const nodes = json.nodes?.map((node) =>
    typeof node.extras?.expressId === 'number' ? node : { ...node, extras: { ...node.extras, expressId: 0 } });
  const document = { ...json, nodes } as Parameters<typeof readMeshes>[0];
  return readMeshes(document, bin).map((mesh) => ({ ...mesh, ifcType: 'IfcElement' }));
}
