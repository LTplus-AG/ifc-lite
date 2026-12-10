/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityWorldAabb, GeometryResult, MeshData } from '@ifc-lite/geometry';
import { AABBUtils } from '@ifc-lite/spatial';
import { type PayloadPacker, type PayloadRef, validPayloadRef } from './opfs-format.js';

type Evidence = Pick<MeshData, 'expressId' | 'geometryHash' | 'geometryAabb' | 'geometryVolume'>;

export type InstancedEvidence = Pick<GeometryResult,
  'instancedGeometryHashes' | 'instancedGeometryAabbs' | 'instancedGeometryVolumes'>;

interface Columns {
  ids: Uint32Array;
  hashes: BigUint64Array;
  hashPresent: Uint8Array;
  measurements: Float64Array;
}

interface SerializedColumns {
  ids: PayloadRef;
  hashes: PayloadRef;
  hashPresent: PayloadRef;
  measurements: PayloadRef;
}

export interface SerializedAnalysisEvidence {
  flat: SerializedColumns;
  instanced: SerializedColumns;
}

export function packAnalysisEvidence(meshes: readonly MeshData[], instanced: InstancedEvidence, packer: PayloadPacker): SerializedAnalysisEvidence {
  const flat = new Map<number, Evidence>();
  for (const mesh of meshes) {
    let row = flat.get(mesh.expressId);
    if (!row) {
      row = { expressId: mesh.expressId };
      flat.set(mesh.expressId, row);
    }
    // Preserve the first defined whole-entity hash, matching buildEntityFingerprints.
    row.geometryHash ??= mesh.geometryHash;
    if (mesh.geometryAabb && row.geometryAabb !== mesh.geometryAabb) {
      row.geometryAabb = row.geometryAabb ? AABBUtils.union(row.geometryAabb, mesh.geometryAabb) : mesh.geometryAabb;
    }
    if (mesh.geometryVolume !== undefined) row.geometryVolume = mesh.geometryVolume;
  }
  const ids = new Set([
    ...(instanced.instancedGeometryHashes?.keys() ?? []),
    ...(instanced.instancedGeometryAabbs?.keys() ?? []),
    ...(instanced.instancedGeometryVolumes?.keys() ?? []),
  ]);
  const occurrences = Array.from(ids, expressId => ({
    expressId,
    geometryHash: instanced.instancedGeometryHashes?.get(expressId),
    geometryAabb: instanced.instancedGeometryAabbs?.get(expressId),
    geometryVolume: instanced.instancedGeometryVolumes?.get(expressId),
  }));
  return { flat: packColumns(flat.values(), flat.size, packer), instanced: packColumns(occurrences, occurrences.length, packer) };
}

function packColumns(rows: Iterable<Evidence>, count: number, packer: PayloadPacker): SerializedColumns {
  const ids = new Uint32Array(count);
  const hashes = new BigUint64Array(count);
  const hashPresent = new Uint8Array(count);
  const measurements = new Float64Array(count * 7).fill(NaN);
  let i = 0;
  for (const row of rows) {
    ids[i] = row.expressId;
    if (row.geometryHash !== undefined) {
      hashPresent[i] = 1;
      hashes[i] = row.geometryHash;
    }
    if (row.geometryAabb) {
      measurements.set(row.geometryAabb.min, i * 7);
      measurements.set(row.geometryAabb.max, i * 7 + 3);
    }
    if (row.geometryVolume !== undefined) measurements[i * 7 + 6] = row.geometryVolume;
    i++;
  }
  return { ids: packer.place(ids), hashes: packer.place(hashes), hashPresent: packer.place(hashPresent), measurements: packer.place(measurements) };
}

export interface AnalysisEvidence {
  flat: Iterable<Evidence>;
  instanced: Iterable<Evidence>;
}

export function unpackAnalysisEvidence(buffer: ArrayBuffer, start: number, length: number, packed: SerializedAnalysisEvidence): AnalysisEvidence | null {
  const columns = (refs: SerializedColumns | undefined): Columns | null => {
    if (!refs || !validPayloadRef(refs.ids, length, 4) || !validPayloadRef(refs.hashes, length, 8)
      || !validPayloadRef(refs.hashPresent, length, 1) || !validPayloadRef(refs.measurements, length, 8)) return null;
    const n = refs.ids[1] / 4;
    if (refs.hashes[1] !== n * 8 || refs.hashPresent[1] !== n || refs.measurements[1] !== n * 7 * 8) return null;
    return {
      ids: new Uint32Array(buffer, start + refs.ids[0], n),
      hashes: new BigUint64Array(buffer, start + refs.hashes[0], n),
      hashPresent: new Uint8Array(buffer, start + refs.hashPresent[0], n),
      measurements: new Float64Array(buffer, start + refs.measurements[0], n * 7),
    };
  };
  if (!packed || typeof packed !== 'object') return null;
  const flat = columns(packed.flat);
  const instanced = columns(packed.instanced);
  return flat && instanced ? { flat: evidenceRows(flat), instanced: evidenceRows(instanced) } : null;
}

function evidenceRows(columns: Columns): Iterable<Evidence> {
  return {
    *[Symbol.iterator]() {
      const { ids, hashes, hashPresent, measurements } = columns;
      for (let i = 0; i < ids.length; i++) {
        const a = i * 7;
        let geometryAabb: EntityWorldAabb | undefined;
        if (Number.isFinite(measurements[a])) geometryAabb = {
          min: [measurements[a], measurements[a + 1], measurements[a + 2]],
          max: [measurements[a + 3], measurements[a + 4], measurements[a + 5]],
        };
        const geometryVolume = measurements[a + 6];
        yield {
          expressId: ids[i],
          geometryHash: hashPresent[i] === 1 ? hashes[i] : undefined,
          geometryAabb,
          geometryVolume: Number.isFinite(geometryVolume) ? geometryVolume : undefined,
        };
      }
    },
  };
}


/** Recover the normal per-instance maps for comparison and existing model queries. */
export function restoreInstancedEvidence(rows: AnalysisEvidence['instanced']): InstancedEvidence {
  const hashes = new Map<number, bigint>();
  const boxes = new Map<number, EntityWorldAabb>();
  const volumes = new Map<number, number>();
  for (const row of rows) {
    if (row.geometryHash !== undefined) hashes.set(row.expressId, row.geometryHash);
    if (row.geometryAabb) boxes.set(row.expressId, row.geometryAabb);
    if (row.geometryVolume !== undefined) volumes.set(row.expressId, row.geometryVolume);
  }
  return {
    ...(hashes.size ? { instancedGeometryHashes: hashes } : {}),
    ...(boxes.size ? { instancedGeometryAabbs: boxes } : {}),
    ...(volumes.size ? { instancedGeometryVolumes: volumes } : {}),
  };
}
