/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { Ifc5Exporter, type Ifc5ExportOptions } from '@ifc-lite/export';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { materializeCompactMesh } from '@ifc-lite/geometry/compact';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import type { FederatedModel } from '@/store/types';
import { getViewerState } from '@/store/viewerStoreHandle';
import { rotateMesh, translateMesh } from '@/components/viewer/undrawn-moves';
import { askedModel } from '@/lib/geometry-backing/asked-model';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { withInstancedMeshes, withReleasedExportGeometry } from '@/utils/instancedExport'; // not awaited: the model is bound when the export is asked for
import { createAllLayersDisabledError, hasAllFederatedLayersDisabled } from './step-records-reason.js';
type IfcxModelInput = {
  modelId: string; geometryResult: GeometryResult | null | undefined; idOffset: number; maxExpressId?: number;
  models: ReadonlyMap<string, FederatedModel>;
};

/**
 * Apply queued, not-yet-drained element moves and turns to a transient export
 * copy of `geometry` (#14949). Reads `pendingElementMoves` (excluding temporary
 * Exploded-view storey lifts) and `pendingMeshRotations` without mutating store
 * arrays or clearing either queue: exports before renderer drain carry the
 * exact authoritative placement once, a later GPU drain still runs once on the
 * live meshes, and exports after drain see empty queues and are no-ops.
 */
function withPendingExportPlacements(geometry: GeometryResult, modelId: string): GeometryResult {
  const state = getViewerState();
  const moves = state.pendingElementMoves, rotations = state.pendingMeshRotations;
  if (!moves?.size && !rotations?.size) return geometry;
  let changed = false;
  const meshes = geometry.meshes.map((mesh): MeshData => {
    if (hostsOtherEntities(mesh)) return mesh;
    const moveEntry = moves?.get(mesh.expressId);
    const delta = moveEntry?.modelId === modelId && moveEntry.delta.some((v) => v !== 0) ? moveEntry.delta : null;
    const rotEntry = rotations?.get(mesh.expressId);
    const rot = rotEntry && rotEntry.angle !== 0 ? rotEntry : null;
    if (!delta && !rot) return mesh;
    const source: MeshData = { ...mesh };
    if (source.positions.length === 0) materializeCompactMesh(source);
    if (source.positions.length === 0) return mesh;
    changed = true;
    const { geometryAabb: _, ...rest } = source;
    const copy: MeshData = {
      ...rest,
      positions: new Float32Array(source.positions),
      normals: source.normals.length > 0 ? new Float32Array(source.normals) : source.normals,
    };
    if (delta) translateMesh(copy, delta);
    if (rot) rotateMesh(copy, rot.angle, rot.pivot);
    return copy;
  });
  return changed ? { ...geometry, meshes } : geometry;
}

/**
 * The geometry an IFCX export of one model writes, read back first where released (#10264). It runs inside
 * the scoped `withReleasedExportGeometry` for exactly this model, so the collector sees the same model and
 * its preparation. Without a `maxExpressId`, a model the store knows still gets its own range (its bracket
 * and renderer index), never the unscoped null range the scoped preparation did not prepare.
 */
export async function withIfcxModelGeometry<T>(input: IfcxModelInput,
  produce: (geometry: GeometryResult | null | undefined) => T | Promise<T>): Promise<T> {
  const rendererModelIndex = modelIndices.assignedIndex(input.modelId);
  const assertAsked = askedModel(input.modelId);
  return withReleasedExportGeometry((context) => {
    const geometryResult = assertAsked(input.geometryResult);
    // A model the store knows always gets its own range; only the legacy single model (not in the map) keeps the
    // unscoped one, as before.
    const known = input.maxExpressId !== undefined || input.models.has(input.modelId);
    const range = known ? { modelId: input.modelId, idOffset: input.idOffset,
      maxExpressId: input.maxExpressId ?? input.models.get(input.modelId)?.maxExpressId ?? Number.MAX_SAFE_INTEGER - input.idOffset,
      rendererModelIndex } : null;
    const collected = geometryResult ? withPendingExportPlacements(withInstancedMeshes(geometryResult, range, context), input.modelId) : geometryResult;
    return produce(collected);
  }, [input.modelId]);
}

/** Shared IFCX producer for the Export dialog, changed-model export and operations.
 * Every instanced occurrence is scoped to this model's renderer-ID bracket. */
export async function exportModelIfcx(input: IfcxModelInput & {
  dataStore: IfcDataStore; mutationView?: MutablePropertyView;
  /** Loaded models, to resolve this model's renderer index: it separates a collab-joined model from one with an overlapping id range. */
  options: Ifc5ExportOptions;
}) {
  const write = (geometry: GeometryResult | null | undefined) => {
    const result = new Ifc5Exporter(input.dataStore, geometry, input.mutationView, input.idOffset).export(input.options);
    if (result.stats.nodeCount === 0 && hasAllFederatedLayersDisabled(input.dataStore)) {
      throw createAllLayersDisabledError();
    }
    return result;
  };
  // A file without geometry needs no shape, so none is read, and one that cannot be read is no reason to refuse it (#14770).
  if (input.options.includeGeometry === false) return write(null);
  // Released CPU geometry (#10264) is read back first; resident geometry exports as before.
  return withIfcxModelGeometry(input, write);
}
