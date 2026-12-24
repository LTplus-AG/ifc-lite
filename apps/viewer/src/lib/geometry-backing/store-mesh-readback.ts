/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Store meshes, resident or read back (#10264). Tools that take a list of store
 * meshes (caps, plan cuts, exports, quantities) pass the subset they selected;
 * each released member is answered by ITS OWN backed record: the tap writes a
 * model's store list in order, so mesh index i is record i of the current
 * generation. An optional slab limits the read to chunks meeting it, for
 * consumers that only use geometry there (a cut, a projection band).
 *
 * The answer stands at the storey lift that is applied now, not at the one it was stored with (#14942).
 *
 * Fail closed: a released mesh whose model has no current, complete backing,
 * or whose backing no longer holds exactly the store list, is an error, never
 * a silently shorter result.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { MeshLease, ReadOptions } from './backing-reader';
import type { Vec3 } from './backing-directory';
import { translatedMesh } from '@/lib/model-placement/placed-geometry';
import { peekViewerStore } from '@/store/viewerStoreHandle';
import { liftSinceStored, type AppliedLifts } from './moved-shapes';
import { releasedAncestry } from '@/lib/released-mesh-provenance';
import { type BackingSource, GeometryUnavailableError, meshIsResident } from './geometry-readback';

/** Points with `min <= dot(p, normal) <= max`, in the mesh frame (`origin + positions`). */
export interface Slab { normal: Vec3; min: number; max: number }

export function boxMeetsSlab(min: Vec3, max: Vec3, slab: Slab): boolean {
  let centre = 0, extent = 0;
  for (let axis = 0; axis < 3; axis++) {
    centre += slab.normal[axis] * (min[axis] + max[axis]) / 2;
    extent += Math.abs(slab.normal[axis]) * (max[axis] - min[axis]) / 2;
  }
  return centre + extent >= slab.min && centre - extent <= slab.max;
}

export interface StoreModelMeshes { modelId: string; meshes: readonly MeshData[] }

/**
 * A released mesh (or a copy of one: a recolour, a federation `modelIndex`
 * re-home, a placement) answered by its backed record: the record's arrays
 * under the copy's own current scalars, so placement and model identity are
 * reapplied exactly as on the resident copy.
 */
export function mergeReleased(copy: MeshData, record: MeshData): MeshData {
  const merged: MeshData = {
    ...copy,
    positions: record.positions,
    normals: record.normals,
    indices: record.indices,
  };
  if (Object.hasOwn(record, 'appearanceSource')) merged.appearanceSource = record.appearanceSource;
  else delete merged.appearanceSource;
  if (Object.hasOwn(record, 'texture')) merged.texture = record.texture;
  else delete merged.texture;
  return merged;
}

/** The canonical store mesh a released mesh or copy descends from. */
export function canonicalStoreMesh<T>(mesh: MeshData, known: ReadonlyMap<MeshData, T>): { source: MeshData; at: T } | undefined {
  const own = known.get(mesh);
  if (own !== undefined) return { source: mesh, at: own };
  for (const source of releasedAncestry(mesh)) {
    const at = known.get(source);
    if (at !== undefined) return { source, at };
  }
  return undefined;
}

/** The read-back answer for a released store mesh or any copy of one, under the copy's scalars. */
export function releasedCopyFrom(readBack: ReadonlyMap<MeshData, MeshData>, mesh: MeshData): MeshData | undefined {
  const found = canonicalStoreMesh(mesh, readBack);
  if (!found) return undefined;
  // The copy's own origin knows nothing of the lift since the release, which the answer for its source carries (#14942).
  const lift = (found.at.origin?.[1] ?? 0) - (found.source.origin?.[1] ?? 0);
  return translatedMesh(mergeReleased(mesh, found.at), [0, lift, 0]);
}

export const DEFAULT_STORE_READBACK_BYTES = 256 * 1024 * 1024;

/**
 * `wanted`, with every released member (store mesh or copy) replaced by its
 * backed record under its own scalars, dropped when `slab` is given and its
 * chunk does not meet it, in `wanted` order. Bounded by `budgetBytes` of
 * leased chunks; above it this fails rather than pin the model.
 */
export async function leaseStoreMeshes(
  source: BackingSource | undefined, models: Iterable<StoreModelMeshes>, wanted: readonly MeshData[],
  options: ReadOptions & { slab?: Slab; budgetBytes?: number; lifts?: AppliedLifts } = {},
): Promise<MeshLease> {
  if (wanted.every(meshIsResident)) return { meshes: wanted, release: () => undefined };
  // Taken once: every shape of one answer has the lift of the same moment.
  const applied = options.lifts ?? peekViewerStore()?.getState();
  const liftOf = (mesh: MeshData) => (applied ? liftSinceStored(mesh, applied) : 0);
  const owner = new Map<MeshData, { modelId: string; index: number }>();
  const lists = new Map<string, readonly MeshData[]>();
  for (const model of models) {
    lists.set(model.modelId, model.meshes);
    model.meshes.forEach((mesh, index) => owner.set(mesh, { modelId: model.modelId, index }));
  }
  const leases: MeshLease[] = [];
  const release = () => { for (const lease of leases.splice(0)) lease.release(); };
  try {
    // Released members by model: store index -> the wanted meshes it answers.
    const needed = new Map<string, Map<number, MeshData[]>>();
    const offsets = new Map<MeshData, number[]>();
    for (const mesh of wanted) {
      if (meshIsResident(mesh)) continue;
      const found = canonicalStoreMesh(mesh, owner);
      if (!found) throw new GeometryUnavailableError(`Released mesh of entity ${mesh.expressId} belongs to no model`);
      const { modelId, index } = found.at;
      const byIndex = needed.get(modelId) ?? new Map<number, MeshData[]>();
      byIndex.set(index, [...(byIndex.get(index) ?? []), mesh]);
      needed.set(modelId, byIndex);
      // A placed copy's frame differs from the backed (store) frame by its origin shift, and by its lift since.
      const o = mesh.origin ?? [0, 0, 0], so = found.source.origin ?? [0, 0, 0];
      offsets.set(mesh, [o[0] - so[0], o[1] - so[1] + liftOf(mesh), o[2] - so[2]]);
    }
    const budget = options.budgetBytes ?? DEFAULT_STORE_READBACK_BYTES;
    let leasedBytes = 0;
    const answered = new Map<MeshData, MeshData>();
    // Every generation is captured before the first read, and each must still be current and complete after the last
    // one: a model replaced while another model reads never answers from its superseded bytes (r4653239417, r4653239422).
    const backings = new Map([...needed.keys()].map((modelId) => [modelId, source?.backing(modelId)]));
    const usable = (modelId: string) => {
      const backing = backings.get(modelId);
      if (!backing?.isCurrent || !backing.isComplete) throw new GeometryUnavailableError(`Model ${modelId} has no complete current backing`);
      return backing;
    };
    for (const [modelId, byIndex] of needed) {
      const backing = usable(modelId);
      const chunks = backing.directory.chunks;
      const total = chunks.reduce((sum, chunk) => sum + chunk.meshCount, 0);
      if (total !== lists.get(modelId)!.length) {
        throw new GeometryUnavailableError(`Model ${modelId}'s backing holds ${total} meshes, its store list ${lists.get(modelId)!.length}`);
      }
      let start = 0;
      for (const chunk of chunks) {
        const end = start + chunk.meshCount;
        let hit = false;
        for (const [index, copies] of byIndex) {
          if (index < start || index >= end) continue;
          hit = copies.some((copy) => {
            if (!options.slab) return true;
            const { normal, min, max } = options.slab, delta = offsets.get(copy)!;
            const shift = normal[0] * delta[0] + normal[1] * delta[1] + normal[2] * delta[2];
            return boxMeetsSlab(chunk.min, chunk.max, { normal, min: min - shift, max: max - shift });
          });
          if (hit) break;
        }
        if (hit) {
          leasedBytes += chunk.bytes;
          if (leasedBytes > budget) throw new GeometryUnavailableError(`Released geometry readback exceeds its ${budget}-byte bound`);
          const lease = await backing.reader.leaseChunks([chunk.index], options);
          leases.push(lease);
          lease.meshes.forEach((record, offset) => {
            for (const copy of byIndex.get(start + offset) ?? []) answered.set(copy, translatedMesh(mergeReleased(copy, record), [0, liftOf(copy), 0]));
          });
        }
        start = end;
      }
    }
    for (const modelId of backings.keys()) usable(modelId);
    const meshes: MeshData[] = [];
    for (const mesh of wanted) {
      if (meshIsResident(mesh)) meshes.push(mesh);
      else {
        const copy = answered.get(mesh);
        if (copy) meshes.push(copy);
        else if (!options.slab) throw new GeometryUnavailableError(`Mesh of entity ${mesh.expressId} was not read back`);
      }
    }
    let done = false;
    return { meshes, release: () => { if (done) return; done = true; release(); } };
  } catch (error) {
    release();
    throw error;
  }
}
