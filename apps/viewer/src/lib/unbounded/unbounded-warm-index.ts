/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { deserializeBlocksFromBuffer, type SerializedEntityBlocks } from './entity-block-index.js';
import type { WarmCheckResult } from './opfs-storage-host.js';
import { restoreUnitClasses } from './project-unit-classes.js';
import { readStepPreamble } from './step-record-decode.js';
import { deserializeTilesMeta } from './tile-codec.js';
import { MAX_BLOCKS, MAX_MAPS, MAX_TILES, type ScanCompletePayload } from './unbounded-scan-protocol.js';
import type { TileFrame } from './unbounded-sparse-tile.js';
import { deserializeSpatialTree } from './unbounded-spatial-tree.js';
import { expectedStripeCount, STRIPE_SAMPLE_BYTES, verifyFileStripeHashes } from './unbounded-stripe-hash.js';

// The streamed index only samples bytes. Two downloads can share every
// sample and still need independent scans and folder locks (#15259).
// Keep the same folder when this immutable File is admitted again.
const undatedFiles = new WeakMap<File, string>();
function fileRevision(file: File): number | string {
  if (file.lastModified) return file.lastModified; // zero or absent: unknown
  let id = undatedFiles.get(file);
  if (!id) {
    id = crypto.randomUUID();
    undatedFiles.set(file, id);
  }
  return id;
}

/** The key names the storage directory. Keep `local-ifc-v1`: another key would leave the old directory behind until
 * `opfs-folder-cleanup.ts` needs its space. An entry is retired in place by its manifest: raise `GEOMETRY_OUTPUT_REVISION`
 * when meshes change, `UNBOUNDED_MANIFEST_VERSION` when a stored layout or the inverse-edge semantics change.
 * Background stripe verification also samples the interior of large files. */
export async function streamingFileKey(file: File): Promise<string> {
  const size = file.size;
  if (!Number.isSafeInteger(size) || size <= 0) throw new RangeError('Invalid IFC file size');
  const parts = new Blob([
    JSON.stringify(['local-ifc-v1', file.name, fileRevision(file), size]),
    file.slice(0, STRIPE_SAMPLE_BYTES),
    file.slice(Math.max(STRIPE_SAMPLE_BYTES, size - STRIPE_SAMPLE_BYTES)),
  ]);
  const digest = await crypto.subtle.digest('SHA-256', await parts.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function validBlocks(blocks: SerializedEntityBlocks, fileBytes: number): boolean {
  let max = 0;
  for (let i = 0; i < blocks.count; i++) {
    const lo = blocks.minIds[i]!, hi = blocks.maxIds[i]!;
    const start = blocks.startHi[i]! * 2 ** 32 + blocks.startLo[i]!;
    const size = blocks.byteLens[i]!;
    if (size === 0 || start + size > fileBytes || lo > hi || (i > 0 &&
      (lo < blocks.minIds[i - 1]! || (blocks.disjoint && lo <= max)))) return false;
    max = Math.max(max, hi);
    if (blocks.prefixMaxIds[i] !== max) return false;
  }
  return true;
}

function finitePoint(p: readonly number[]): boolean {
  return Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
}

function validBounds(min: readonly number[], max: readonly number[]): boolean {
  return finitePoint(min) && finitePoint(max) && min.every((value, i) => value <= max[i]!);
}

interface WarmIndex {
  frame: TileFrame;
  schema: string;
  result: ScanCompletePayload;
}

/** Storage checks the file stat and the lookup tables. Validate the spatial
 * sidecars and the coordinate frame before any cached tile reaches the GPU. */
export function decodeWarmIndex(warm: WarmCheckResult, key: string): WarmIndex | null {
  const { manifest: m, blocksBuf, tilesMetaBuf, spatialTreeBuf } = warm;
  if (!warm.hit || !m || !blocksBuf || !tilesMetaBuf || !spatialTreeBuf || m.fingerprint !== key) return null;
  if (blocksBuf.byteLength > 12 + MAX_BLOCKS * 24 || tilesMetaBuf.byteLength > 8 + MAX_TILES * 44 ||
    m.tileCount > MAX_TILES || !Array.isArray(m.knownRepMapIds) || m.knownRepMapIds.length > MAX_MAPS ||
    !m.knownRepMapIds.every(id => id > 0 && id === (id >>> 0)) ||
    typeof m.schema !== 'string' || !finitePoint(m.rtcZup) || typeof m.needsShift !== 'boolean' ||
    (m.unitReports !== undefined && !(Array.isArray(m.unitReports) && m.unitReports.every(report => typeof report === 'string'))) ||
    ![m.lengthScale, m.planeAngleToRadians].every(x => x > 0 && Number.isFinite(x)) ||
    !validBounds(m.boundsMinYup, m.boundsMaxYup) || m.stripeHashes.length !== expectedStripeCount(m.fileSize) ||
    typeof m.preambleBase64 !== 'string' || m.preambleBase64.length > 4 * Math.ceil((16 * 1024 * 1024) / 3)) return null;
  const projectUnits = m.projectUnits === undefined ? undefined : restoreUnitClasses(m.projectUnits, m);
  const { projectIds } = m;
  if (projectUnits === null || (projectIds !== undefined && !(Array.isArray(projectIds) && projectIds.every(id => id === (id >>> 0))))) return null;
  const blocks = deserializeBlocksFromBuffer(blocksBuf);
  const tiles = deserializeTilesMeta(tilesMetaBuf);
  const spatialTree = deserializeSpatialTree(spatialTreeBuf);
  if (!blocks || !validBlocks(blocks, m.fileSize) || !tiles || !spatialTree || tiles.length !== m.tileCount) return null;
  let count = 0;
  for (const [i, tile] of tiles.entries()) {
    if (tile.tileId !== i + 1 || !validBounds(tile.min, tile.max) || !tile.productCount || tile.productCount > 2048) return null;
    count += tile.productCount;
  }
  if (count !== m.totalProducts) return null;
  let preamble: Uint8Array;
  try {
    const bytes = Uint8Array.from(atob(m.preambleBase64), c => c.charCodeAt(0));
    preamble = readStepPreamble(bytes);
    if (preamble.length !== bytes.length) return null;
  } catch {
    // swallow-ok: an invalid cached preamble requires a cold scan.
    return null;
  }
  const { lengthScale, planeAngleToRadians, rtcZup, needsShift, schema, totalEntities,
    oversizedIdCount, truncatedRecordCount, totalProducts, stripeHashes, boundsMinYup, boundsMaxYup } = m;
  const knownRepMapIds = Uint32Array.from(m.knownRepMapIds);
  for (const report of m.unitReports ?? []) console.warn(report);
  return {
    schema,
    frame: { preamble, lengthScale, planeAngleToRadians, rtcZup, needsShift, repMapIds: knownRepMapIds, ...(projectUnits && { projectUnits }) },
    result: { totalEntities, oversizedIdCount, truncatedRecordCount, totalProducts, stripeHashes, knownRepMapIds,
      shadowedRecords: warm.shadowedRecords, ...(projectIds && { projectIds }), ...(m.unresolvedDuplicates && { unresolvedDuplicates: true as const }),
      blocks, tiles, boundsMinYup, boundsMaxYup, spatialTree },
  };
}

export async function revalidateWarmIndex(
  file: File, hashes: string[], signal: AbortSignal, rebuild: () => Promise<void>,
  onVerified?: () => void,
): Promise<void> {
  const result = await verifyFileStripeHashes(file, hashes, () => signal.aborted);
  if (signal.aborted) return;
  if (result.ok) onVerified?.();
  else if (result.reason !== 'cancelled') await rebuild();
}
