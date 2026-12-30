/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { expandTypeNamesToDescendants, getAggregatedChildren, yieldForPaint } from '@ifc-lite/data';
import { iterateEffectiveEntityIds, namedEditsAfterClassChange, type MutablePropertyView } from '@ifc-lite/mutations';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { copyMeshShell } from '@ifc-lite/geometry/compact';
import { storedModelChangesSettled } from '@/lib/geometry-backing/stored-model-residency';
import { decodeCompactPositionsIndices } from '@ifc-lite/geometry/compact-shell';
import { getInheritanceChainAcrossSchemas, isIfcTypeLikeEntity, type IfcDataStore } from '@ifc-lite/parser';
import { resolveEntityPredefinedType } from '@ifc-lite/rules';
import { meshIsResident } from '@/lib/geometry-backing/geometry-readback';
import { assertModelShapesComplete, liveFlatMeshesForCpu, mergeStoredFlatMeshes, readStoredFlatMeshes } from '@/lib/geometry-backing/stored-flat-meshes';
import { resolveEntityRef, toGlobalIdFromModels, useViewerStore } from '@/store';
import { instancedModelRangeOf, withInstancedMeshes, withReleasedExportGeometry } from '@/utils/instancedExport';
import type { Source } from './types.js';

const zero = { x: 0, y: 0, z: 0 };
const emptyBounds = { min: zero, max: zero };
const EMPTY_GEOMETRY: GeometryResult = {
  meshes: [], totalTriangles: 0, totalVertices: 0,
  coordinateInfo: { originShift: zero, originalBounds: emptyBounds, shiftedBounds: emptyBounds, hasLargeCoordinates: false },
};

function roofReceivers(
  store: IfcDataStore,
  edits: MutablePropertyView | null | undefined,
  model: string,
  models: ReturnType<typeof useViewerStore.getState>['models'],
): Set<number> {
  const types = expandTypeNamesToDescendants(
    ['IfcRoof', 'IfcSlab', 'IfcCovering', 'IfcElementAssembly'],
    store.schemaVersion,
  );
  const pending: number[] = [];
  for (const { expressId: id, type } of iterateEffectiveEntityIds(store, edits, types)) {
    if (type === 'IFCROOF') {
      pending.push(id);
      continue;
    }
    const edited = edits ? namedEditsAfterClassChange(edits.getAttributeMutationsForEntity(id), edits.getEntityTypeMutation?.(id), store.schemaVersion)
      .find(m => m.name === 'PredefinedType')?.value : undefined;
    const predefined = edited !== undefined
      ? edited.replace(/^\.|\.$/g, '')
      : (store.entities.getPredefinedType?.(id) || resolveEntityPredefinedType(store, id));
    if (predefined === (type === 'IFCCOVERING' ? 'ROOFING' : 'ROOF')) pending.push(id);
  }
  return expandReceivers(store, model, models, pending);
}

function expandReceivers(store: IfcDataStore, model: string, models: ReturnType<typeof useViewerStore.getState>['models'], pending: number[]) {
  const result = new Set<number>();
  while (pending.length) {
    const id = pending.pop()!;
    const globalId = toGlobalIdFromModels(models, model, id);
    if (result.has(globalId)) continue;
    result.add(globalId);
    for (const child of getAggregatedChildren(store.relationships, id)) pending.push(child);
  }
  return result;
}

function isBlocker(type: string): boolean {
  if (type === 'IfcVirtualElement' || type === 'IfcAnnotation' || type === 'IfcGrid' || type === 'IfcGridAxis') return false;
  const chain = getInheritanceChainAcrossSchemas(type);
  return !isIfcTypeLikeEntity(type.toUpperCase()) && !chain.includes('IfcFeatureElementSubtraction')
    && !chain.includes('IfcSpatialElement') && !chain.includes('IfcSpatialStructureElement');
}

function triangleData(mesh: MeshData) {
  const origin: readonly [number, number, number] = mesh.origin ?? [0, 0, 0];
  return mesh.compact
    ? { ...decodeCompactPositionsIndices(mesh.compact, mesh.compact.origin, origin), origin: [0, 0, 0] }
    : { positions: mesh.positions, indices: mesh.indices, origin };
}

function copyTriangles(parts: MeshData[], checkCurrent: () => void): Float32Array {
  const decoded = parts.map(triangleData);
  const triangles = new Float32Array(decoded.reduce((size, mesh) => size + Math.floor(mesh.indices.length / 3) * 9, 0));
  let offset = 0;
  for (const { indices, positions, origin } of decoded) {
    for (let i = 0; i + 2 < indices.length; i += 3) {
      if (i % 12288 === 0) checkCurrent();
      for (let vertex = 0; vertex < 3; vertex++) {
        const at = indices[i + vertex] * 3;
        for (let axis = 0; axis < 3; axis++) triangles[offset + vertex * 3 + axis] = positions[at + axis] + origin[axis];
      }
      let finite = true;
      for (let j = offset; j < offset + 9; j++) finite &&= Number.isFinite(triangles[j]);
      if (finite) offset += 9;
    }
  }
  return offset === triangles.length ? triangles : triangles.slice(0, offset);
}

/** Snapshot placed geometry independent of renderer visibility and section controls. */
export async function collectSources(selected: number[], signal: AbortSignal, modelIds?: string[]): Promise<Source[]> {
  const settling = storedModelChangesSettled(modelIds && new Set(modelIds), signal); // a turn or shift that waits for a reopened model's shapes comes first (#14787)
  if (settling) (await settling)();
  const state = useViewerStore.getState();
  const wanted = new Set(
    modelIds ?? [...state.models.keys()].filter(id => !state.siteContextModels.has(id)),
  );
  const selectedIds = new Set(selected);
  const byModel = new Map<string, number[]>();
  for (const id of selectedIds) {
    const { modelId, expressId } = resolveEntityRef(id);
    if (!modelId) continue;
    const ids = byModel.get(modelId) ?? [];
    ids.push(expressId);
    byModel.set(modelId, ids);
  }
  const participants = [...state.models].filter(([id]) => wanted.has(id));
  const checkCurrent = () => {
    signal.throwIfAborted();
    const current = useViewerStore.getState();
    if (current.models !== state.models || current.mutationVersion !== state.mutationVersion
      || current.modelPlacement.revision !== state.modelPlacement.revision
      || current.pendingMeshTranslations !== state.pendingMeshTranslations) {
      throw new DOMException('Model geometry or placement changed while collecting solar geometry.', 'AbortError');
    }
  };
  checkCurrent();
  if (!participants.length) return [];
  const sources = await withReleasedExportGeometry(async context => {
    checkCurrent();
    const output: Source[] = [];
    const blockerTypes = new Map<string, boolean>();
    const ids = { ...state, toGlobalId: (model: string, id: number) => toGlobalIdFromModels(state.models, model, id) };
    for (const [modelId, model] of participants) {
      const store = model.ifcDataStore;
      const resident = model.geometryResult ?? EMPTY_GEOMETRY;
      const edits = state.getMutationView(modelId);
      const stored = await readStoredFlatMeshes(model, { signal });
      checkCurrent();
      // A re-mesh publishes all replacement pieces of an entity; an emptied mesh in memory replaces nothing.
      const geometry = stored
        ? { ...resident, meshes: mergeStoredFlatMeshes(ids, modelId, stored,
          resident.meshes.filter((mesh) => !meshIsResident(mesh) || mesh.indices.length || mesh.compact)) }
        : resident;
      const rawFlatCount = geometry.meshes.length;
      const complete = withInstancedMeshes(geometry, instancedModelRangeOf(modelId, state.models), context);
      const rawFlat = complete.meshes.slice(0, rawFlatCount);
      const flatMeshes = liveFlatMeshesForCpu(ids, modelId, rawFlat);
      const flatCount = flatMeshes.length;
      const allMeshes = flatMeshes === rawFlat ? complete.meshes : [...flatMeshes, ...complete.meshes.slice(rawFlatCount)];
      assertModelShapesComplete(state, model, allMeshes, flatCount);
      const receivers = !store ? (selectedIds.size ? selectedIds : null) : selectedIds.size
        ? expandReceivers(store, modelId, state.models, byModel.get(modelId) ?? [])
        : roofReceivers(store, edits, modelId, state.models);
      const groups = new Map<number, MeshData[]>();
      for (let i = 0; i < allMeshes.length; i++) {
        const mesh = allMeshes[i];
        const pending = i < flatCount ? state.pendingMeshTranslations?.get(mesh.expressId) : undefined;
        const part = pending ? copyMeshShell(mesh) : mesh;
        if (pending) {
          const origin: readonly [number, number, number] = mesh.origin ?? [0, 0, 0];
          part.origin = [origin[0] + pending[0], origin[1] + pending[1], origin[2] + pending[2]];
        }
        const group = groups.get(mesh.expressId);
        if (group) group.push(part);
        else groups.set(mesh.expressId, [part]);
      }
      let batchStart = performance.now();
      for (const [id, parts] of groups) {
        if (performance.now() - batchStart >= 12) {
          await yieldForPaint();
          checkCurrent();
          batchStart = performance.now();
        }
        const localId = state.resolveGlobalIdInModel(modelId, id)?.expressId ?? (!store || state.models.size === 1 ? id : null);
        if (localId === null || edits?.isDeleted(localId)) continue;
        const type = store?.entities.getTypeName(localId) || parts[0].ifcType || 'IfcProduct';
        let blocker = blockerTypes.get(type);
        if (blocker === undefined) {
          blocker = isBlocker(type);
          blockerTypes.set(type, blocker);
        }
        if (!blocker) continue;
        const triangles = copyTriangles(parts, checkCurrent);
        if (!triangles.length) continue;
        output.push({
          id, model: modelId, triangles,
          receiver: receivers?.has(id) ?? parts.some(part => part.ifcType?.toUpperCase() === 'IFCROOF'),
          guid: store?.entities.getGlobalId(localId) || '',
          name: store?.entities.getName(localId) || type,
        });
      }
    }
    checkCurrent();
    return output;
  }, participants.map(([id]) => id), undefined, { isCurrent: () => !signal.aborted, stored: 'skip' });
  checkCurrent();
  return sources;
}
