/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { NORMAL_COORD_THRESHOLD_M, type EntityWorldAabb, type GeometryResult, type MeshData } from '@ifc-lite/geometry';
import { compactMeshBounds } from '@ifc-lite/geometry/compact';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';
import { meshFrameBounds } from '../../lib/geometry-backing/backing-directory.js';
import { getEntityBounds } from '../../utils/viewportUtils.js';
import { AABBUtils } from '@ifc-lite/spatial';
import { type PayloadPacker, type PayloadRef, validPayloadRef } from './opfs-format.js';

type Evidence = Pick<MeshData, 'expressId' | 'geometryHash' | 'geometryAabb' | 'geometryVolume'>;
type FlatEvidence = Evidence & { placementAabb?: EntityWorldAabb; pieces?: Float64Array };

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
  /** Sparse rows of flat column index followed by six world-AABB components. */
  placement?: PayloadRef;
}

export interface SerializedAnalysisEvidence {
  flat: SerializedColumns;
  /** Multipart flat owners only: flat row, then one render-frame box per piece (#14770). */
  pieces?: PayloadRef;
  instanced: SerializedColumns;
  /** Secondary owners carried in colour-merged flat meshes' `entityIds` (absent on older caches). */
  sharedFlatOwners?: PayloadRef;
}

const PLACEMENT_STRIDE = 7;

function meshPlacementAabb(mesh: MeshData, offset: ReturnType<typeof totalYupOffset>): EntityWorldAabb | undefined {
  const compact = compactMeshBounds(mesh);
  if (compact?.length === 6 && compact.every(value => Math.abs(value) < NORMAL_COORD_THRESHOLD_M)) {
    return { min: [compact[0] + offset.x, compact[1] + offset.y, compact[2] + offset.z],
      max: [compact[3] + offset.x, compact[4] + offset.y, compact[5] + offset.z] };
  }
  const bounds = getEntityBounds([mesh], mesh.expressId);
  if (bounds) return {
    min: [bounds.min.x + offset.x, bounds.min.y + offset.y, bounds.min.z + offset.z],
    max: [bounds.max.x + offset.x, bounds.max.y + offset.y, bounds.max.z + offset.z],
  };
}

export function packAnalysisEvidence(
  meshes: readonly MeshData[], instanced: InstancedEvidence, packer: PayloadPacker, coordinateInfo: GeometryResult['coordinateInfo'],
): SerializedAnalysisEvidence {
  const flat = new Map<number, FlatEvidence & { first: MeshData; parts?: MeshData[] }>();
  let pieceCount = 0;
  const offset = totalYupOffset(coordinateInfo);
  for (const mesh of meshes) {
    let row = flat.get(mesh.expressId);
    if (!row) {
      row = { expressId: mesh.expressId, first: mesh };
      flat.set(mesh.expressId, row);
    } else {
      pieceCount += row.parts ? 1 : 2;
      (row.parts ??= [row.first]).push(mesh);
    }
    // Preserve the first defined whole-entity hash, matching buildEntityFingerprints.
    row.geometryHash ??= mesh.geometryHash;
    if (mesh.geometryAabb) {
      if (row.geometryAabb !== mesh.geometryAabb) {
        row.geometryAabb = row.geometryAabb ? AABBUtils.union(row.geometryAabb, mesh.geometryAabb) : mesh.geometryAabb;
      }
    } else {
      // Keep derived render bounds out of the canonical comparison fingerprints.
      const bounds = meshPlacementAabb(mesh, offset);
      if (bounds) row.placementAabb = row.placementAabb ? AABBUtils.union(row.placementAabb, bounds) : bounds;
    }
    if (mesh.geometryVolume !== undefined) row.geometryVolume = mesh.geometryVolume;
  }
  // Entity unions are still right for reporting, but fill empty gaps in a BVH.
  const pieces = new Float64Array(pieceCount * PLACEMENT_STRIDE);
  let index = 0, cursor = 0;
  for (const row of flat.values()) {
    for (const part of row.parts ?? []) {
      pieces[cursor++] = index;
      const compact = compactMeshBounds(part);
      if (compact) pieces.set(compact, cursor);
      else {
        const box = meshFrameBounds(part);
        if (!box) throw new Error('Cannot index a stored mesh without bounds');
        pieces.set(box.min, cursor);
        pieces.set(box.max, cursor + 3);
      }
      cursor += 6;
    }
    index++;
  }
  const sharedOwners = new Set<number>();
  for (const mesh of meshes) {
    if (!mesh.entityIds) continue;
    for (let i = 0; i < mesh.entityIds.length; i++) {
      const owner = mesh.entityIds[i];
      if (!flat.has(owner)) sharedOwners.add(owner);
    }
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
  return {
    ...(pieces.length ? { pieces: packer.place(pieces) } : {}),
    flat: packColumns(flat.values(), flat.size, packer),
    instanced: packColumns(occurrences, occurrences.length, packer),
    sharedFlatOwners: packer.place(Uint32Array.from(sharedOwners)),
  };
}

function packColumns(rows: Iterable<FlatEvidence>, count: number, packer: PayloadPacker): SerializedColumns {
  const ids = new Uint32Array(count);
  const hashes = new BigUint64Array(count);
  const hashPresent = new Uint8Array(count);
  const measurements = new Float64Array(count * 7).fill(NaN);
  const placement: number[] = [];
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
    if (row.placementAabb) {
      const bounds = row.geometryAabb ? AABBUtils.union(row.geometryAabb, row.placementAabb) : row.placementAabb;
      placement.push(i, ...bounds.min, ...bounds.max);
    }
    i++;
  }
  return {
    ids: packer.place(ids), hashes: packer.place(hashes), hashPresent: packer.place(hashPresent), measurements: packer.place(measurements),
    ...(placement.length ? { placement: packer.place(Float64Array.from(placement)) } : {}),
  };
}

export interface AnalysisEvidence {
  flat: Iterable<FlatEvidence>;
  indexedMeshCount: number;
  /** Secondary owners carried in colour-merged flat meshes' `entityIds` (undefined on older caches). */
  sharedFlatOwners?: Uint32Array;
  /** The occurrences' rows, and one map per column built straight from the stored column. */
  instanced: Iterable<Evidence> & { maps: EvidenceMaps };
}

interface EvidenceMaps {
  instancedGeometryHashes(): Map<number, bigint>;
  instancedGeometryAabbs(): Map<number, EntityWorldAabb>;
  instancedGeometryVolumes(): Map<number, number>;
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
  if (!flat || !instanced || packed.instanced.placement !== undefined) return null;
  let placement: Float64Array | undefined;
  if (packed.flat.placement !== undefined) {
    const ref = packed.flat.placement;
    if (!validPayloadRef(ref, length, 8) || ref[1] % (PLACEMENT_STRIDE * 8) !== 0) return null;
    placement = new Float64Array(buffer, start + ref[0], ref[1] / 8);
    let previous = -1;
    for (let i = 0; i < placement.length; i += PLACEMENT_STRIDE) {
      const row = placement[i];
      if (!Number.isInteger(row) || row <= previous || row >= flat.ids.length) return null;
      for (let axis = 1; axis <= 3; axis++) {
        const min = placement[i + axis], max = placement[i + axis + 3];
        if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return null;
      }
      previous = row;
    }
  }
  let pieces: Float64Array | undefined;
  let indexedMeshCount = flat.ids.length;
  if (packed.pieces !== undefined) {
    const ref = packed.pieces;
    if (!validPayloadRef(ref, length, 8) || ref[1] % (PLACEMENT_STRIDE * 8)) return null;
    pieces = new Float64Array(buffer, start + ref[0], ref[1] / 8);
    let previous = -1;
    for (let i = 0; i < pieces.length; i += PLACEMENT_STRIDE) {
      const row = pieces[i];
      if (!Number.isInteger(row) || row < previous || row >= flat.ids.length || row < 0) return null;
      if (row === previous) indexedMeshCount++;
      else if (pieces[i + PLACEMENT_STRIDE] !== row) return null;
      for (let axis = 1; axis <= 3; axis++) {
        const lo = pieces[i + axis], hi = pieces[i + axis + 3];
        if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) return null;
      }
      previous = row;
    }
  }
  let sharedFlatOwners: Uint32Array | undefined;
  if (packed.sharedFlatOwners !== undefined) {
    if (!validPayloadRef(packed.sharedFlatOwners, length, 4)) return null;
    sharedFlatOwners = new Uint32Array(buffer, start + packed.sharedFlatOwners[0], packed.sharedFlatOwners[1] / 4);
  }
  return {
    flat: evidenceRows(flat, placement, pieces),
    indexedMeshCount,
    ...(sharedFlatOwners !== undefined ? { sharedFlatOwners } : {}),
    instanced: Object.assign(evidenceRows(instanced), { maps: evidenceMaps(instanced) }),
  };
}

function evidenceRows(columns: Columns, placement?: Float64Array, pieces?: Float64Array): Iterable<FlatEvidence> {
  return {
    *[Symbol.iterator]() {
      const { ids, hashes, hashPresent, measurements } = columns;
      let cursor = 0, piece = 0;
      for (let i = 0; i < ids.length; i++) {
        const geometryAabb = boxAt(measurements, i);
        const geometryVolume = measurements[i * 7 + 6];
        let placementAabb: EntityWorldAabb | undefined;
        if (placement && placement[cursor] === i) {
          placementAabb = {
            min: [placement[cursor + 1], placement[cursor + 2], placement[cursor + 3]],
            max: [placement[cursor + 4], placement[cursor + 5], placement[cursor + 6]],
          };
          cursor += PLACEMENT_STRIDE;
        }
        const begin = piece;
        while (pieces && pieces[piece] === i) piece += PLACEMENT_STRIDE;
        yield {
          ...(pieces && piece > begin ? { pieces: pieces.subarray(begin, piece) } : {}),
          expressId: ids[i],
          geometryHash: hashPresent[i] === 1 ? hashes[i] : undefined,
          geometryAabb,
          ...(placementAabb ? { placementAabb } : {}),
          geometryVolume: Number.isFinite(geometryVolume) ? geometryVolume : undefined,
        };
      }
    },
  };
}

/** The finite box of row `i`, or undefined for a row stored without one. */
function boxAt(measurements: Float64Array, i: number): EntityWorldAabb | undefined {
  const a = i * 7;
  return Number.isFinite(measurements[a]) ? {
    min: [measurements[a], measurements[a + 1], measurements[a + 2]],
    max: [measurements[a + 3], measurements[a + 4], measurements[a + 5]],
  } : undefined;
}

function evidenceMaps({ ids, hashes, hashPresent, measurements }: Columns): EvidenceMaps {
  const collect = <T>(at: (i: number) => T | undefined): Map<number, T> => {
    const map = new Map<number, T>();
    for (let i = 0; i < ids.length; i++) {
      const value = at(i);
      if (value !== undefined) map.set(ids[i], value);
    }
    return map;
  };
  return {
    instancedGeometryHashes: () => collect((i) => hashPresent[i] === 1 ? hashes[i] : undefined),
    instancedGeometryAabbs: () => collect((i) => boxAt(measurements, i)),
    instancedGeometryVolumes: () => collect((i) => Number.isFinite(measurements[i * 7 + 6]) ? measurements[i * 7 + 6] : undefined),
  };
}

/**
 * The normal per-instance maps for comparison and existing model queries, each
 * built when it is first read: a reopen publishes a model whose panels count
 * from the seeded meshed ids, so it need not allocate a box per occurrence
 * before it is interactive. The accessors are own and enumerable, so a copied
 * result carries the built maps; assigning one replaces it on that object only,
 * so an edit of the live result never reaches a snapshot that shares it.
 */
export function restoreInstancedEvidence({ maps }: AnalysisEvidence['instanced']): InstancedEvidence {
  const lazily = <T>(key: keyof InstancedEvidence, build: () => Map<number, T>): PropertyDescriptor => {
    let value: Map<number, T> | undefined;
    let built = false;
    return {
      enumerable: true, configurable: true,
      get: () => {
        if (!built) {
          const map = build();
          value = map.size ? map : undefined;
          built = true;
        }
        return value;
      },
      set(this: InstancedEvidence, next: Map<number, T> | undefined) {
        Object.defineProperty(this, key, { enumerable: true, configurable: true, writable: true, value: next });
      },
    };
  };
  return Object.defineProperties({}, {
    instancedGeometryHashes: lazily('instancedGeometryHashes', maps.instancedGeometryHashes),
    instancedGeometryAabbs: lazily('instancedGeometryAabbs', maps.instancedGeometryAabbs),
    instancedGeometryVolumes: lazily('instancedGeometryVolumes', maps.instancedGeometryVolumes),
  });
}
