/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Export geometry over released CPU geometry (#10264). Export collectors are
 * synchronous (`withInstancedMeshes` and the functions built on it), so an
 * export entry point first runs `prepareReleasedExport`: every released store
 * mesh is read back by its own backed record, and every instanced occurrence
 * is materialized from the backed shards and placed in the scene frame, as
 * `Scene.getAllInstancedMeshData` would have given. The collectors then
 * substitute from that context.
 *
 * Export producers take whole mesh arrays today, so this materializes the
 * scope transiently. It is bounded: above `budgetBytes` of backed geometry it
 * fails with `GeometryUnavailableError` rather than recreating the allocation
 * the release avoided. A streaming producer interface removes that bound.
 *
 * All of it is one state, at the current height: a move while it is read starts the reading again (#14895).
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { SceneContents } from '@ifc-lite/renderer';
import type { ViewerState } from '@/store';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { turnOwnMesh } from '@/lib/model-placement/rotation-geometry';
import { activeGeometryBackingTap } from './backing-debug-hook';
import { GeometryNotBackedError } from './backing-reader';
import { type BackingSource, GeometryUnavailableError, meshIsResident } from './geometry-readback';
import { readInstancedOccurrences } from './instanced-readback';
import { readOnceInPlace, readWhileInPlace } from './shapes-moved';
import { leaseStoreMeshes } from './store-mesh-readback';
import { storeGeometryOwners, type StoreGeometryOwner } from './store-geometry-owners';
import { geometryOwnerNeedsReadback, type GeometryOwnerScene } from './geometry-owner-residency';

export const DEFAULT_EXPORT_READBACK_BYTES = 1024 * 1024 * 1024;

type ExportScene = Pick<SceneContents, 'placeAppearanceSource' | 'getModelRotation'> & GeometryOwnerScene;

export interface ReleasedExportGeometry {
  /** Released store mesh → its read-back copy (same fields, live arrays). */
  readonly flat: ReadonlyMap<MeshData, MeshData>;
  /** Every instanced occurrence of the scope, placed in the scene frame. */
  readonly instanced: readonly MeshData[];
  /** Renderer owner indices whose live instances were replaced from the backing. */
  readonly instancedModelIndices: ReadonlySet<number>;
  /** Renderer owner indices of every model that was read back, also of those without instances. */
  readonly readModelIndices: ReadonlySet<number>;
  /** All owners requested by this export, including owners that remain resident. */
  readonly scopeModelIndices: ReadonlySet<number>;
}

export async function prepareReleasedExport(
  state: ViewerState,
  scene: ExportScene | undefined,
  modelIds?: Iterable<string>, budgetBytes = DEFAULT_EXPORT_READBACK_BYTES,
  /** Called in the tick a model's occurrences were placed; throws when that is not where the export needs them (#14770). */
  assertInPlace: (modelId: string) => void = () => {},
  /** The caller starts again itself if the shapes move. */
  once = false,
): Promise<ReleasedExportGeometry> {
  const tap = activeGeometryBackingTap();
  await tap?.replacements.ready(); // stored again after a turn (#14908), or not completed yet (#15013)
  // A federation can publish its next model before that model has geometry.
  // Such an entry contributes nothing to the view and needs no backing yet.
  // Preserve shard-only geometry and reject explicitly missing model owners.
  const sources = new Map(storeGeometryOwners(state).map((owner) => [owner.modelId, owner]));
  const requested = [...(modelIds ?? sources.keys())];
  return (once ? readOnceInPlace : readWhileInPlace)(() => requested.map((modelId) => tap?.backing(modelId)?.placement), 'current',
    () => readScope(state, scene, tap, sources, requested, budgetBytes, assertInPlace));
}

async function readScope(
  state: ViewerState, scene: ExportScene | undefined, tap: BackingSource | undefined, sources: ReadonlyMap<string, StoreGeometryOwner>,
  requested: readonly string[], budgetBytes: number, assertInPlace: (modelId: string) => void,
): Promise<ReleasedExportGeometry> {
  const indices = modelIndices(state.models);
  const scopeModelIndices = new Set(requested.map((id) => indices.get(id) ?? 0));
  const needsReading = (modelId: string) => {
    const model = sources.get(modelId);
    if (!model) return true; // Explicitly missing owners must still fail.
    const hasShards = (tap?.backing(modelId)?.directory.shards.length ?? 0) > 0;
    // Skipped only while the renderer holds no released instances for it either; otherwise refuse (r4652872766).
    if (model.geometryResult == null && !hasShards && !geometryOwnerNeedsReadback([], scene, indices.get(modelId) ?? 0)) return false;
    return geometryOwnerNeedsReadback(model.geometryResult?.meshes ?? [], scene, indices.get(modelId) ?? 0);
  };
  let bytes = 0;
  const assertStored = (owners: readonly string[]) => {
    for (const modelId of owners) {
      const backing = tap?.backing(modelId);
      if (!backing?.isCurrent || !backing.isComplete) throw new GeometryUnavailableError(`Model ${modelId} has no complete current backing to export from`, modelId);
      bytes += backing.directory.storedBytes;
    }
    if (bytes > budgetBytes) {
      throw new GeometryUnavailableError(`Exporting ${bytes} bytes of released geometry exceeds the ${budgetBytes}-byte readback bound`);
    }
  };
  const flat = new Map<MeshData, MeshData>();
  const instanced: MeshData[] = [];
  const instancedModelIndices = new Set<number>();
  const readModel = async (modelId: string) => {
    const meshes = sources.get(modelId)?.geometryResult?.meshes ?? [];
    const released = meshes.filter((mesh) => !meshIsResident(mesh));
    if (released.length > 0) {
      const lease = await leaseStoreMeshes(tap, [{ modelId, meshes }], released, { budgetBytes, once: true });
      released.forEach((mesh, i) => flat.set(mesh, lease.meshes[i]));
      // The copies live on through the map; the lease only pinned the decode cache.
      lease.release();
    }
    const backing = tap!.backing(modelId)!;
    const ids = new Set<number>();
    for (const shard of backing.directory.shards) for (const id of shard.entities) ids.add(id);
    if (ids.size === 0) return;
    if (!scene?.placeAppearanceSource) throw new GeometryUnavailableError('No renderer to place instanced occurrences in the model frame');
    const modelIndex = indices.get(modelId) ?? 0;
    instancedModelIndices.add(modelIndex);
    for (const mesh of await readInstancedOccurrences(backing, ids, modelIndex, { budgetBytes: Math.max(0, budgetBytes - bytes) })) {
      // The copy has them as the file does: turn, then move, as the renderer draws them (#14908).
      instanced.push(scene.placeAppearanceSource(turnOwnMesh(mesh, scene.getModelRotation?.(modelIndex))));
    }
    assertInPlace(modelId);
  };
  // A model can be released while the others are read (#14902), so ask again until none is left. Each is read once.
  const read = new Set<string>();
  const unread = () => requested.filter((modelId) => !read.has(modelId) && needsReading(modelId));
  for (let owners = unread(); owners.length > 0; owners = unread()) {
    assertStored(owners);
    for (const modelId of owners) {
      read.add(modelId);
      try {
        await readModel(modelId);
      } catch (error) {
        // Records missing from the stored copy included: say which model it was.
        if (error instanceof GeometryUnavailableError || error instanceof GeometryNotBackedError) throw new GeometryUnavailableError(error.message, modelId, { cause: error });
        throw error;
      }
    }
  }
  return { flat, instanced, instancedModelIndices, readModelIndices: new Set([...read].map((id) => indices.get(id) ?? 0)), scopeModelIndices };
}
