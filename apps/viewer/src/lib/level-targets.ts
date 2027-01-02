/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The lifts a model should have in Exploded, worked out again only when something they depend on changed (#14953).
 * Every step of a drag is an edit, and asks for them for every open model.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { getOpfsAnalysisBacking, type OpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { gpuParametricRevision, getGpuParametricEntityIds } from '@/store/gpuParametricQueue';
import { toGlobalIdFromModels } from '@/store/globalId';
import type { AppliedEntityLevelOffsets } from '@/store/slices/levelDisplaySlice';
import { isMutationRuntimeBridgeLoaded } from '@/store/slices/mutationRuntimeBridge.entry';
import type { FederatedModel } from '@/store/types';
import { effectiveLevelElevations } from './effective-level-elevations';
import { effectiveScheduleGroups } from './effective-spatial-groups';
import { placedStoreyHeights, storeyRtcZ } from './geo/storey-heights';
import { modelGeometryRefs } from './level-state';
import { buildEntityLevelOffsets, computeStoreyOffsets, type StoreyOffsets } from './level-offsets';

type Entry = AppliedEntityLevelOffsets extends Map<string, infer E> ? E : never;
export interface LevelTarget {
  storeys: StoreyOffsets;
  entry: Entry | undefined;
  /** A lifted element has ordinary shapes that are only in the model's stored copy: nothing can lift those there (#14770). */
  liftsStored: boolean;
}

const sameInputs = (a: readonly unknown[] | undefined, b: readonly unknown[]) => a !== undefined && a.every((value, i) => value === b[i]);

/** A replaced or removed shape makes a new list, so the list and its length say whether the shapes are the same. */
const keptRefs = new WeakMap<FederatedModel, { inputs: readonly unknown[]; refs: Map<number, object> }>();

/** `modelGeometryRefs`, without a walk through the shapes if they are the same. */
function geometryRefsOf(model: FederatedModel): Map<number, object> {
  const meshes = model.geometryResult?.meshes, repeated = model.geometryResult?.instancedGeometryHashes, gpu = getGpuParametricEntityIds(model.id);
  const inputs = [model.idOffset, meshes, meshes?.length, repeated, repeated?.size, gpu, gpu?.size, gpuParametricRevision(model.id)];
  const last = keptRefs.get(model);
  if (last && sameInputs(last.inputs, inputs)) return last.refs;
  const refs = modelGeometryRefs(model);
  keptRefs.set(model, { inputs, refs });
  return refs;
}

export function sameLevelEntry(a: Entry, b: Entry): boolean {
  if (a === b) return true;
  if (a.store !== b.store || a.offsets.size !== b.offsets.size) return false;
  for (const [id, offset] of a.offsets) {
    if (b.offsets.get(id) !== offset || b.geometryRefs.get(id) !== a.geometryRefs.get(id)) return false;
  }
  return true;
}

/** Stops at the first one. */
function liftsStoredShape(backing: OpfsAnalysisBacking | undefined, offsets: ReadonlyMap<number, number>, toGlobalId: (id: number) => number): boolean {
  if (offsets.size === 0) return false;
  for (const { expressId } of backing?.flatEvidence ?? []) if (offsets.has(toGlobalId(expressId))) return true;
  return false;
}

const keptTargets = new WeakMap<FederatedModel, { inputs: readonly unknown[]; target: LevelTarget }>();

/** `applied`: what the model has now. It is returned itself if nothing changes, so that comparing the two is free. */
export function levelTargetOf(
  modelId: string, models: ReadonlyMap<string, FederatedModel>, gap: number, view: MutablePropertyView | undefined, applied: Entry | undefined,
  previewed?: readonly number[],
): LevelTarget | undefined {
  const model = models.get(modelId), store = model?.ifcDataStore;
  if (!model || !store) return undefined;
  const refs = geometryRefsOf(model), hierarchy = store.spatialHierarchy, rtcZ = storeyRtcZ(model), backing = getOpfsAnalysisBacking(store);
  const inputs = [
    model.idOffset, store, hierarchy, hierarchy?.elementToStorey.size,
    gap, rtcZ, view, view?.getMutationRevision(), isMutationRuntimeBridgeLoaded(), refs, backing, previewed,
  ];
  const last = keptTargets.get(model);
  if (last && sameInputs(last.inputs, inputs)) return last.target;

  const members = view?.hasPendingChanges() ? effectiveScheduleGroups(store, view, 'IfcBuildingStorey', { includeSpatialNodes: true }) : undefined;
  const elevations = members && view ? effectiveLevelElevations(store, view, members.keys()) : hierarchy?.storeyElevations ?? new Map<number, number>();
  // The lifts move drawn elements, so they start from where the storeys are placed (#15348).
  const heights = placedStoreyHeights(store, view, elevations, rtcZ);
  const storeys = computeStoreyOffsets(store, gap, new Map([...elevations].map(([id, elevation]) => [id, heights.get(id) ?? elevation])));
  const toGlobalId = (id: number) => toGlobalIdFromModels(models, modelId, id);
  const offsets = buildEntityLevelOffsets(store, storeys, toGlobalId, members);
  const liftsStored = liftsStoredShape(backing, offsets, toGlobalId); // before the elements without a mesh in memory go
  // A relationship may be authored before its mesh has arrived. The
  // renderer drops translations for absent IDs when it drains the map,
  // so only record a lift once the model publishes that entity's mesh.
  for (const id of offsets.keys()) if (!refs.has(id) && !previewed?.includes(id)) offsets.delete(id);
  const next = offsets.size > 0 ? { store, offsets, geometryRefs: refs } : undefined;
  const target = { storeys, entry: next && applied && sameLevelEntry(next, applied) ? applied : next, liftsStored };
  keptTargets.set(model, { inputs, target });
  return target;
}
