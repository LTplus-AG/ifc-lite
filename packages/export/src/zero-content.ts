/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Did this export actually carry any content?" for the Rust-backed formats:
 * the JSON-LD and STEP twins of `countObjVertices` (OBJ) and `countGlbMeshes`
 * (GLB), plus `countUsdMeshes` (USD).
 *
 * Since #7695 the render-geometry exporters (GLB, OBJ, USD) refuse an empty
 * model at the Rust boundary with `NO_RENDER_GEOMETRY`, so for them these
 * counters are defense-in-depth. The data formats (JSON-LD, STEP) never
 * refuse: an empty graph or `DATA;` section is a valid document, and the
 * count is how a caller that wants content tells. The shared vectors are
 * `rust/export/tests/fixtures/empty_export_vectors.json`.
 */

import { isValidUtf8Range } from './utf8-validate.js';

const BYTE_LF = 0x0a;
const BYTE_HASH = 0x23;
const BYTE_EQ = 0x3d;
const BYTE_0 = 0x30;
const BYTE_9 = 0x39;
const DEF_MESH_QUOTE = [0x64, 0x65, 0x66, 0x20, 0x4d, 0x65, 0x73, 0x68, 0x20, 0x22] as const; // 'def Mesh "'

function isAsciiWs(b: number): boolean {
  return b === 0x20 || b === 0x09 || b === 0x0d || b === 0x0b || b === 0x0c;
}

/**
 * Count the `@graph` nodes in an IFC-Lite-generated JSON-LD export. Zero means
 * the document describes no entities.
 */
export function countJsonldNodes(jsonld: Uint8Array): number {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(jsonld));
  } catch {
    // A malformed / non-UTF-8 / non-JSON buffer describes no entities. Return
    // 0 so callers treat it as an empty export (and fail loud) rather than
    // crashing on the decode with an opaque stack trace.
    return 0;
  }
  if (typeof parsed !== 'object' || parsed === null) return 0;
  const graph = (parsed as { '@graph'?: unknown })['@graph'];
  return Array.isArray(graph) ? graph.length : 0;
}

function scanStepEntities(step: Uint8Array, stopAtFirst: boolean): number {
  const len = step.byteLength;
  let count = 0;
  let lineStart = 0;

  while (lineStart < len) {
    let lineEnd = lineStart;
    while (lineEnd < len && step[lineEnd] !== BYTE_LF) lineEnd++;

    if (!isValidUtf8Range(step, lineStart, lineEnd)) return 0;
    if (lineStart < lineEnd && step[lineStart] === BYTE_HASH) {
      let p = lineStart + 1;
      const digitsStart = p;
      while (p < lineEnd && step[p] >= BYTE_0 && step[p] <= BYTE_9) p++;
      if (p > digitsStart) {
        while (p < lineEnd && isAsciiWs(step[p])) p++;
        let matched = p < lineEnd && step[p] === BYTE_EQ;
        if (!matched && p < lineEnd && step[p] >= 0x80) {
          const tail = new TextDecoder('utf-8').decode(step.subarray(p, lineEnd));
          matched = /^\s*=/.test(tail);
        }
        if (matched) {
          if (stopAtFirst) return 1;
          count++;
        }
      }
    }
    lineStart = lineEnd + 1;
  }
  return count;
}

/**
 * Count the entity instances (`#123=...`) in a STEP/IFC export directly from
 * UTF-8 bytes without decoding the whole buffer into a JS string. Zero means
 * the `DATA;` section is empty — a header-only file that round-trips to nothing.
 */
export function countStepEntities(step: Uint8Array): number {
  return scanStepEntities(step, false);
}

/** Fast O(1) presence check for at least one STEP entity instance line. */
export function hasStepEntity(step: Uint8Array): boolean {
  return scanStepEntities(step, true) > 0;
}

function matchesDefMeshAt(bytes: Uint8Array, at: number, lineEnd: number): boolean {
  if (at + DEF_MESH_QUOTE.length > lineEnd) return false;
  for (let k = 0; k < DEF_MESH_QUOTE.length; k++) {
    if (bytes[at + k] !== DEF_MESH_QUOTE[k]) return false;
  }
  return true;
}

function scanUsdMeshes(usda: Uint8Array, stopAtFirst: boolean): number {
  const len = usda.byteLength;
  let count = 0;
  let lineStart = 0;

  while (lineStart < len) {
    let lineEnd = lineStart;
    while (lineEnd < len && usda[lineEnd] !== BYTE_LF) lineEnd++;

    if (!isValidUtf8Range(usda, lineStart, lineEnd)) return 0;
    let p = lineStart;
    while (p < lineEnd && isAsciiWs(usda[p])) p++;
    let matched = matchesDefMeshAt(usda, p, lineEnd);
    if (!matched && p < lineEnd && usda[p] >= 0x80) {
      const line = new TextDecoder('utf-8').decode(usda.subarray(p, lineEnd));
      matched = /^\s*def Mesh "/.test(line);
    }
    if (matched) {
      if (stopAtFirst) return 1;
      count++;
    }
    lineStart = lineEnd + 1;
  }
  return count;
}

/**
 * Count the meshes a viewer draws in an IFC-Lite-generated USDA stage: the
 * `def Mesh` prims, baked or instance occurrences. Scans UTF-8 bytes directly
 * without decoding the whole buffer into a JS string.
 */
export function countUsdMeshes(usda: Uint8Array): number {
  return scanUsdMeshes(usda, false);
}

/** Fast O(1) presence check for at least one `def Mesh "` prim in a USDA stage. */
export function hasUsdMesh(usda: Uint8Array): boolean {
  return scanUsdMeshes(usda, true) > 0;
}
