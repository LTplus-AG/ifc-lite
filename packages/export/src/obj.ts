/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Count or detect vertices ("v x y z" lines) in an IFC-Lite-generated
 * Wavefront OBJ export directly from UTF-8 bytes without decoding the whole
 * buffer into a JS string (avoids V8's 512 MiB max-string limit on large
 * exports). Zero means the export carries no render geometry — the OBJ twin of
 * `countGlbMeshes` for GLB.
 *
 * Since #7695 the Rust OBJ exporter (`ifc_lite_export::export_obj`) refuses
 * an export with zero written meshes with `NoRenderGeometry`, as `export_glb`
 * does, so the CLI and MCP keep this check as defense-in-depth.
 */

import { isValidUtf8Range } from './utf8-validate.js';

const BYTE_V = 0x76; // 'v'
const BYTE_SPACE = 0x20; // ' '
const BYTE_LF = 0x0a; // '\n'

function scanObjVertices(obj: Uint8Array, stopAtFirst: boolean): number {
  const len = obj.byteLength;
  let count = 0;
  let lineStart = 0;

  while (lineStart < len) {
    let lineEnd = lineStart;
    while (lineEnd < len && obj[lineEnd] !== BYTE_LF) lineEnd++;

    if (!isValidUtf8Range(obj, lineStart, lineEnd)) return 0;
    if (lineStart + 1 < lineEnd && obj[lineStart] === BYTE_V && obj[lineStart + 1] === BYTE_SPACE) {
      if (stopAtFirst) return 1;
      count++;
    }
    lineStart = lineEnd + 1;
  }
  return count;
}

/** Count `"v "` vertex lines in a UTF-8 Wavefront OBJ buffer; returns 0 on empty or invalid UTF-8. */
export function countObjVertices(obj: Uint8Array): number {
  return scanObjVertices(obj, false);
}

/**
 * Fast O(1) presence check for at least one `"v "` vertex line in an OBJ
 * buffer. Stops at the first valid vertex line without scanning the rest of a
 * multi-hundred-MB file; still returns false on empty or invalid-UTF-8 prefix.
 */
export function hasObjVertex(obj: Uint8Array): boolean {
  return scanObjVertices(obj, true) > 0;
}
