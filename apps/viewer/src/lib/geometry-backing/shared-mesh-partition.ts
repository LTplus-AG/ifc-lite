/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ownership helpers for colour-merged meshes carrying per-vertex `entityIds`
 * across OPFS hydration, federated global-ID remapping, and CPU analysis reads
 * (#14770).
 */

import type { MeshData } from '@ifc-lite/geometry';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import { isReleasedMesh } from '@/lib/released-mesh-provenance';
import type { ViewerState } from '@/store';
import { localIdInOverlay, localIdInParseRange } from '@/store/globalId';
import { modelIndices } from '@/lib/model-placement/model-indices';

export type SharedMeshState = Pick<ViewerState, 'toGlobalId' | 'getMutationView' | 'models'>
  & Partial<Pick<ViewerState, 'resolveGlobalIdInModel'>>;

/** Map stored local per-vertex `entityIds` to federated global ids, returning the original array when unchanged. */
export function remapStoredEntityIds(
  state: Pick<ViewerState, 'toGlobalId'>,
  modelId: string,
  entityIds: Uint32Array | undefined,
): Uint32Array | undefined {
  if (!entityIds || entityIds.length === 0) return entityIds;
  let changed = false;
  for (let i = 0; i < entityIds.length; i++) {
    if (state.toGlobalId(modelId, entityIds[i]) !== entityIds[i]) { changed = true; break; }
  }
  if (!changed) return entityIds;
  const mapped = new Uint32Array(entityIds.length);
  for (let i = 0; i < entityIds.length; i++) mapped[i] = state.toGlobalId(modelId, entityIds[i]);
  return mapped;
}

function resolveLocalOwner(
  state: SharedMeshState,
  modelId: string,
  globalId: number,
): number | null {
  if (state.resolveGlobalIdInModel) {
    const resolved = state.resolveGlobalIdInModel(modelId, globalId);
    if (resolved) return resolved.expressId;
  }
  const model = state.models.get(modelId);
  if (!model) return state.models.size === 0 ? globalId : null;
  const parsed = localIdInParseRange(model, globalId);
  if (parsed !== null) return parsed;
  const overlay = localIdInOverlay(model, globalId, state.getMutationView(modelId) ?? undefined);
  if (overlay !== null) return overlay;
  return state.models.size === 1 ? globalId : null;
}

/**
 * Partition a colour-merged mesh by live vertex owner for CPU consumers,
 * dropping triangles belonging to deleted (or replaced) owners and emitting one
 * dedicated mesh per surviving sibling under its own global `expressId`.
 */
export function splitLiveSharedMesh(
  state: SharedMeshState,
  modelId: string,
  mesh: MeshData,
  options: { idsAreGlobal: boolean; edited?: ReadonlySet<number>; modelIndex?: number },
): MeshData[] {
  const entityIds = mesh.entityIds;
  if (!entityIds || entityIds.length === 0) return [];
  const edits = state.getMutationView(modelId);
  const store = state.models.get(modelId)?.ifcDataStore;
  const byOwner = new Map<number, { localOwner: number | null; tris: number[] }>();
  const { indices, positions, normals } = mesh;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    const rawOwner = entityIds[a] ?? mesh.expressId;
    const localOwner = options.idsAreGlobal ? resolveLocalOwner(state, modelId, rawOwner) : rawOwner;
    const globalOwner = options.idsAreGlobal ? rawOwner : state.toGlobalId(modelId, rawOwner);
    if ((localOwner !== null && edits?.isDeleted(localOwner)) || options.edited?.has(globalOwner)) continue;
    const group = byOwner.get(globalOwner);
    if (group) group.tris.push(a, b, c);
    else byOwner.set(globalOwner, { localOwner, tris: [a, b, c] });
  }
  if (byOwner.size === 0) return [];
  const parts: MeshData[] = [];
  for (const [globalOwner, { localOwner, tris }] of byOwner) {
    const remap = new Map<number, number>();
    const outPositions: number[] = [];
    const outNormals: number[] = [];
    const outIndices = new Uint32Array(tris.length);
    for (let i = 0; i < tris.length; i++) {
      const src = tris[i];
      let dst = remap.get(src);
      if (dst === undefined) {
        dst = remap.size;
        remap.set(src, dst);
        const s = src * 3;
        outPositions.push(positions[s], positions[s + 1], positions[s + 2]);
        outNormals.push(normals[s], normals[s + 1], normals[s + 2]);
      }
      outIndices[i] = dst;
    }
    const ownerType = localOwner !== null ? store?.entities.getTypeName(localOwner) : undefined;
    const part: MeshData = {
      ...mesh,
      expressId: globalOwner,
      positions: new Float32Array(outPositions),
      normals: new Float32Array(outNormals),
      indices: outIndices,
      ...(ownerType ? { ifcType: ownerType } : {}),
      ...(options.modelIndex !== undefined ? { modelIndex: options.modelIndex } : {}),
    };
    delete part.entityIds;
    delete part.compact;
    delete part.localBounds;
    delete part.localToWorld;
    delete part.uvs;
    delete part.appearanceProvenance;
    parts.push(part);
  }
  return parts;
}

function ownerModelOfResidentMesh(
  state: SharedMeshState,
  fallbackModelId: string,
  mesh: MeshData,
): string | null {
  if (state.models.size <= 1) return fallbackModelId;
  if (mesh.modelIndex !== undefined) {
    const indices = modelIndices(state.models);
    for (const [id, idx] of indices) {
      if (idx === mesh.modelIndex) return id;
    }
  }
  for (const [id, model] of state.models) {
    if (localIdInParseRange(model, mesh.expressId) !== null) return id;
    if (localIdInOverlay(model, mesh.expressId, state.getMutationView(id) ?? undefined) !== null) return id;
  }
  return null;
}

/**
 * Partition one already-resident shared colour-merged mesh under its own owner
 * model (not a peer model's ID/index in combined federated merges). Released
 * meshes pass through untouched so `withInstancedMeshes` can restore their
 * buffers before partitioning.
 */
export function partitionResidentSharedMesh(
  state: SharedMeshState,
  fallbackModelId: string,
  mesh: MeshData,
): MeshData[] {
  if (!hostsOtherEntities(mesh) || isReleasedMesh(mesh)) return [mesh];
  const ownerId = ownerModelOfResidentMesh(state, fallbackModelId, mesh);
  if (ownerId === null) return [mesh];
  return splitLiveSharedMesh(state, ownerId, mesh, {
    idsAreGlobal: true,
    modelIndex: modelIndices(state.models).get(ownerId),
  });
}

/**
 * Prepare already-resident (or freshly hydrated) meshes for CPU analysis
 * consumers: dedicated meshes and CPU-released stubs pass through untouched,
 * while resident colour-merged meshes (`hostsOtherEntities`) are partitioned by
 * live vertex ownership under their own model so deleted owners' triangles
 * never leak into footprints or drop live siblings.
 */
export function liveFlatMeshesForCpu(
  state: SharedMeshState,
  modelId: string,
  resident: readonly MeshData[],
): MeshData[] {
  if (!resident.some((mesh) => hostsOtherEntities(mesh) && !isReleasedMesh(mesh))) return resident as MeshData[];
  const out: MeshData[] = [];
  for (const mesh of resident) {
    if (hostsOtherEntities(mesh) && !isReleasedMesh(mesh)) {
      for (const part of partitionResidentSharedMesh(state, modelId, mesh)) out.push(part);
    } else {
      out.push(mesh);
    }
  }
  return out;
}
