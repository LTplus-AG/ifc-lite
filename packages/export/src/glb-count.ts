/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Zero-dependency GLB mesh-count helper, split out of `glb.ts` so CLI/MCP
 * exporters can verify GLB output without loading `@ifc-lite/data` or the
 * full `@ifc-lite/export` barrel.
 */

export function countGlbMeshes(glb: Uint8Array): number {
  if (glb.byteLength < 12) return 0;
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) return 0; // 'glTF'
  if (dv.getUint32(4, true) !== 2) return 0;
  const totalLen = dv.getUint32(8, true);
  if (totalLen > glb.byteLength) return 0;

  let offset = 12;
  let json: { meshes?: unknown } | null = null;
  let hasBin = false;
  while (offset + 8 <= totalLen) {
    const chunkLen = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    offset += 8;
    if (offset + chunkLen > totalLen) return 0;
    if (chunkType === 0x4e4f534a) {
      try {
        json = JSON.parse(new TextDecoder().decode(glb.subarray(offset, offset + chunkLen))) as { meshes?: unknown };
      } catch {
        // A malformed JSON chunk has no countable meshes.
        return 0;
      }
    } else if (chunkType === 0x004e4942) {
      hasBin = true;
    }
    offset += chunkLen;
  }
  if (!json || !hasBin) return 0;
  return Array.isArray(json.meshes) ? json.meshes.length : 0;
}
