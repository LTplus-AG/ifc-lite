/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { Renderer } from '@ifc-lite/renderer';
import type { FederatedModel } from '@/store/types';

/** Store admission alone is not proof of an uploaded replacement. Match the
 * actual drawn batch entries, scoped by model, before removing baseline. */
export function residentTerrainModels(scene: ReturnType<Renderer['getScene']>, models: ReadonlyMap<string, FederatedModel>,
  ids: readonly string[], indices: ReadonlyMap<string, number>): Set<string> {
  const wanted = new Map<number, Map<number, string>>();
  const missing = new Map<string, Set<number>>();
  for (const id of ids) {
    const required = new Set((models.get(id)?.geometryResult?.meshes ?? []).filter(mesh => mesh.indices.length).map(mesh => mesh.expressId));
    if (!required.size) continue;
    missing.set(id, required);
    for (const entity of required) {
      let owners = wanted.get(entity);
      if (!owners) { owners = new Map(); wanted.set(entity, owners); }
      owners.set(indices.get(id) ?? 0, id);
    }
  }
  for (const batch of scene.getBatchedMeshes()) {
    if (!batch.indexCount) continue;
    for (let i = 0; i < batch.expressIds.length; i++) {
      const entity = batch.expressIds[i];
      const owner = wanted.get(entity)?.get(batch.modelIndices?.[i] ?? 0);
      if (owner) missing.get(owner)?.delete(entity);
    }
  }
  return new Set([...missing].filter(([, entities]) => entities.size === 0).map(([id]) => id));
}
