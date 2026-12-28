/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The flat meshes of a model reopened from the browser's stored copy (#14760).
 *
 * Such a model is drawn straight from its stored graphics data, so
 * `geometryResult.meshes` is empty ON PURPOSE: it does not mean "no geometry".
 * The meshes stay in the stored copy until a tool asks for them. A tool that
 * reads only `geometryResult.meshes` sees the GPU-instanced shapes alone (or
 * nothing) and reports a wrong result, so read and merge them here, and check
 * the outcome with {@link assertModelShapesComplete} before trusting it.
 */

import type { CoordinateInfo, GeometryResult, MeshData } from '@ifc-lite/geometry';
import { copyMeshShell } from '@ifc-lite/geometry/compact';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import { resolve as t } from '@/i18n/registry';
import { isSeededSnapshot, sharedMeshedIds } from '@/lib/object-count';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { placementSnapshot, placementSnapshotIsCurrent } from '@/lib/model-placement/placement-snapshot';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { getOpfsAnalysisBacking, type OpfsAnalysisBacking, type StoredReadOptions } from '@/services/opfs-cache/opfs-analysis-backing';
import type { FederatedModel, ViewerState } from '@/store';
import { instancedPartMissing, storedOccurrenceOwners } from '@/store/instancedShardQueue';
import { getViewerState } from '@/store/viewerStoreHandle';
import { partitionResidentSharedMesh, remapStoredEntityIds, splitLiveSharedMesh, type SharedMeshState } from './shared-mesh-partition';
import { storedShapesDisplaced } from './stored-shapes-frame';

export { liveFlatMeshesForCpu, remapStoredEntityIds } from './shared-mesh-partition';

type Model = Pick<FederatedModel, 'id' | 'name' | 'ifcDataStore' | 'geometryResult'>;

type Refusal = 'modelLoad.shapesUnreadable' | 'modelLoad.shapesDisplaced' | 'modelLoad.shapesChanged';

/** Shapes the model has could not be read. The message is for the user and names the model: never send it to telemetry. */
export class ModelShapesUnreadableError extends Error {
  readonly modelId: string;
  readonly modelName: string;
  constructor(model: Pick<Model, 'id' | 'name'>, cause?: unknown, reason: Refusal = 'modelLoad.shapesUnreadable') {
    super(t(reason, { model: model.name }), { cause });
    this.name = 'ModelShapesUnreadableError';
    this.modelId = model.id;
    this.modelName = model.name;
  }
}

/** The model is not the one the shapes were asked for any more: closed, loaded again, or some of it meshed again. */
export class ModelShapesChangedError extends ModelShapesUnreadableError {
  constructor(model: Pick<Model, 'id' | 'name'>) {
    super(model, undefined, 'modelLoad.shapesChanged');
    this.name = 'ModelShapesChangedError';
  }
}

/**
 * The edits that can change what the model draws, counted when a file of it is started and compared when it is done.
 * Needed beside the meshes: deleting an element that is only in the stored copy changes nothing but the edits, and a new
 * shape can still be on its way from the mesher when the edit is already there. Property edits do not count: other
 * people's arrive all the time in a shared session.
 */
export interface ShapeEdits { view: MutablePropertyView | null; count: number }
export function shapeEdits(state: Pick<ViewerState, 'getMutationView'>, modelId: string): ShapeEdits {
  const view = state.getMutationView(modelId);
  return { view, count: view?.getShapeRevision() ?? 0 };
}
/** A model gets its view of edits with the first one, so only a view that is replaced or gone took its edits with it. */
export function shapesEditedSince(then: ShapeEdits, state: Pick<ViewerState, 'getMutationView'>, modelId: string): boolean {
  const now = shapeEdits(state, modelId);
  return now.count !== then.count || (then.view !== null && now.view !== then.view);
}

/** Whether the model's flat meshes stay in its stored copy, so a reader has to wait for {@link readStoredFlatMeshes}. */
export function keepsFlatMeshesStored({ ifcDataStore: store, geometryResult }: Model): boolean {
  return Boolean(geometryResult && ((store && getOpfsAnalysisBacking(store)) || isSeededSnapshot(geometryResult)));
}

function meshOwnerIds(meshes: readonly Pick<MeshData, 'expressId' | 'entityIds'>[], count = meshes.length): Set<number> {
  const ids = new Set<number>();
  for (let i = 0; i < count; i++) {
    const mesh = meshes[i];
    if (!mesh) continue;
    ids.add(mesh.expressId);
    if (mesh.entityIds) for (let j = 0; j < mesh.entityIds.length; j++) ids.add(mesh.entityIds[j]);
  }
  return ids;
}

/** The model's stored flat meshes, in its local ids; null when it keeps its meshes in memory. Throws rather than return a part of them. */
export async function readStoredFlatMeshes(model: Model, options?: StoredReadOptions): Promise<MeshData[] | null> {
  const { ifcDataStore: store, geometryResult } = model;
  const backing = store ? getOpfsAnalysisBacking(store) : undefined;
  if (!backing) {
    if (geometryResult && isSeededSnapshot(geometryResult)) throw new ModelShapesUnreadableError(model);
    return null;
  }
  let meshes: MeshData[];
  try {
    meshes = await backing.readMeshes(options);
  } catch (error) {
    if (options?.signal?.aborted && error === options.signal.reason) throw error; // any other error stands: a run that ends names the model
    throw new ModelShapesUnreadableError(model, error);
  }
  const read = meshOwnerIds(meshes);
  for (const { expressId } of backing.flatEvidence) {
    if (!read.has(expressId)) throw new ModelShapesUnreadableError(model, new Error(`Stored element ${expressId} has no mesh`));
  }
  return meshes;
}

/**
 * `stored` and the meshes in memory as one list in global ids, with the model's index of now: a stored one has the
 * index the model had when it was saved, which may be another model's by now (#14811). A re-mesh publishes all pieces
 * of an entity at once, so resident meshes replace that entity's stored ones as a group.
 * Every reader comes through here, so here a model whose stored meshes are out of place is refused.
 *
 * When `preserveSharedForRenderer` is `true` (hydration into live store geometry), colour-merged meshes remain intact
 * so the renderer hides deleted owners via `hiddenEntities` and can restore them on undo. Otherwise (CPU analysis
 * consumers), colour-merged meshes (both stored and already-resident) are partitioned by live vertex ownership so
 * deleted triangles cannot leak into footprints/bounds and surviving siblings keep their own entity id when the
 * primary host is deleted.
 */
export function mergeStoredFlatMeshes(
  state: SharedMeshState & Pick<ViewerState, 'modelPlacement'> & Partial<Pick<ViewerState, 'ifcDataStore' | 'geometryResult'>>,
  modelId: string,
  stored: readonly MeshData[], resident: readonly MeshData[],
  preserveSharedForRenderer = false,
): MeshData[] {
  const model = state.models.get(modelId)
    ?? (state.models.size === 0 && modelId === '__legacy__' && state.geometryResult
      ? { id: '__legacy__', name: '', ifcDataStore: state.ifcDataStore ?? null, geometryResult: state.geometryResult }
      : undefined);
  if (model && storedShapesDisplaced(state, model)) throw new ModelShapesUnreadableError(model, undefined, 'modelLoad.shapesDisplaced');
  const edited = new Set(resident.map((mesh) => mesh.expressId));
  const edits = state.getMutationView(modelId), modelIndex = modelIndices(state.models).get(modelId);
  const merged: MeshData[] = [];
  for (const mesh of stored) {
    const shared = hostsOtherEntities(mesh);
    if (shared && !preserveSharedForRenderer) {
      for (const part of splitLiveSharedMesh(state, modelId, mesh, { idsAreGlobal: false, edited, modelIndex })) {
        merged.push(part);
      }
      continue;
    }
    const globalId = state.toGlobalId(modelId, mesh.expressId);
    if (edited.has(globalId) || (edits?.isDeleted(mesh.expressId) && !shared)) continue;
    const mappedEntityIds = remapStoredEntityIds(state, modelId, mesh.entityIds);
    const idsChanged = mappedEntityIds !== mesh.entityIds;
    if (mesh.expressId === globalId && !idsChanged && (modelIndex === undefined || mesh.modelIndex === modelIndex)) {
      merged.push(mesh);
      continue;
    }
    const shell = copyMeshShell(mesh); // compact meshes decode on access: a spread would decode them all
    shell.expressId = globalId;
    if (idsChanged) shell.entityIds = mappedEntityIds;
    if (modelIndex !== undefined) shell.modelIndex = modelIndex;
    merged.push(shell);
  }
  for (const mesh of resident) {
    if (!preserveSharedForRenderer && hostsOtherEntities(mesh)) {
      for (const part of partitionResidentSharedMesh(state, modelId, mesh)) merged.push(part);
    } else {
      merged.push(mesh);
    }
  }
  return merged;
}

/**
 * Whether the scene has a readable instanced occurrence of a global id that belongs to `modelId`. A suppressed one
 * (an appearance preview draws its replacement) does not count: no reader takes it.
 */
function sceneInstancesOf(state: Pick<ViewerState, 'models'>, modelId: string): (globalId: number) => boolean {
  const scene = getGlobalRenderer()?.getScene();
  const snapshot = typeof scene?.getInstancedClashSnapshot === 'function' ? scene.getInstancedClashSnapshot() : null;
  if (!snapshot) return () => false;
  const owner = modelIndices(state.models).get(modelId);
  return (id) => !snapshot.isSuppressed(id) && (snapshot.entityMap.get(id)?.some(({ templateIndex }) => {
    const template = snapshot.templates[templateIndex];
    return template && (owner === undefined || (template.modelIndex ?? (state.models.size <= 1 ? 0 : undefined)) === owner);
  }) ?? false);
}

/**
 * Refuse a model of which the caller holds only some shapes. `meshes` are the ones it read: the first `flatCount`
 * are flat, any after them materialized occurrences. `fromScene`: the caller reads other occurrences from the scene itself.
 * An export does not: the scene may have released what the export read back, and what is only in the scene is not in the file.
 *
 * A lost instanced part is known for any load. A reopened model is checked against its stored copy, flat and
 * instanced shapes each on their own: an element can have both, and one kind must not stand in for the other.
 * (Its stored flat elements are checked where they are read.) An element meshed again since is whole in memory.
 */
export function assertModelShapesComplete(
  state: Pick<ViewerState, 'models' | 'getMutationView' | 'resolveGlobalIdInModel' | 'toGlobalId'>, model: Model,
  meshes: readonly Pick<MeshData, 'expressId' | 'entityIds'>[], flatCount: number, fromScene = true,
): void {
  if (instancedPartMissing(model.id)) throw new ModelShapesUnreadableError(model);
  const { ifcDataStore: store, geometryResult } = model;
  if (!store || !geometryResult || !getOpfsAnalysisBacking(store)) return;
  const idOf = (mesh: Pick<MeshData, 'expressId'>) => mesh.expressId;
  const flat = meshOwnerIds(meshes, flatCount);
  const materialized = new Set(meshes.slice(flatCount).map(idOf));
  const inScene = fromScene ? sceneInstancesOf(state, model.id) : () => false, remeshed = new Set(geometryResult.meshes.map(idOf));
  const instanced = (id: number) => materialized.has(id) || inScene(id);
  const edits = state.getMutationView(model.id);
  const missing = (id: number, what: string) => {
    if (edits?.isDeleted(state.resolveGlobalIdInModel(model.id, id)?.expressId ?? id)) return;
    throw new ModelShapesUnreadableError(model, new Error(`Element ${id} is drawn but has no readable ${what}`));
  };
  for (const id of sharedMeshedIds(geometryResult)) if (!flat.has(id) && !instanced(id)) missing(id, 'shape');
  for (const stored of storedOccurrenceOwners(model.id)) {
    const id = state.toGlobalId(model.id, stored);
    if (!instanced(id) && !remeshed.has(id)) missing(id, 'instanced shape');
  }
}

/** Whether the model draws, and keeps flat meshes in a stored copy. */
export const drawsStoredMeshes = (model: FederatedModel): boolean => model.visible !== false && keepsFlatMeshesStored(model);

type StoredOwner = Model & { visible?: boolean };

function storedOwners(state: ViewerState): StoredOwner[] {
  if (state.models.size > 0) return [...state.models.values()];
  return state.geometryResult
    ? [{ id: '__legacy__', name: '', ifcDataStore: state.ifcDataStore, geometryResult: state.geometryResult, visible: true }]
    : [];
}

function findStoredOwner(state: ViewerState, modelId: string): StoredOwner | undefined {
  if (state.models.size > 0) return state.models.get(modelId);
  return modelId === '__legacy__' && state.geometryResult
    ? { id: '__legacy__', name: '', ifcDataStore: state.ifcDataStore, geometryResult: state.geometryResult, visible: true }
    : undefined;
}

interface BoundModel {
  model: StoredOwner; backing: OpfsAnalysisBacking | undefined; meshes: readonly MeshData[]; count: number; frame: CoordinateInfo | undefined; place: ReturnType<typeof placementSnapshot>;
  /** Undefined when edits do not matter. */
  edits: ShapeEdits | undefined;
}
/** The reopened models of one export or analysis as they were when it was asked for, by model id. */
export type StoredBinding = ReadonlyMap<string, BoundModel>;
/** The flat meshes read for a {@link StoredBinding}, in local ids. */
export interface StoredMeshes { readonly bound: StoredBinding; readonly flat: ReadonlyMap<string, readonly MeshData[]> }

/**
 * Fix which reopened models (of `modelIds`) an operation reads, before it waits for anything; undefined when there is none.
 * `ignoreEdits`: for a view that is built again by itself when an edit changes what it shows.
 */
export function bindStoredModels(modelIds?: Iterable<string>, ignoreEdits = false): StoredBinding | undefined {
  const scope = modelIds && new Set(modelIds);
  const bound = new Map<string, BoundModel>(), state = getViewerState();
  for (const model of storedOwners(state)) {
    if ((scope && !scope.has(model.id)) || !keepsFlatMeshesStored(model)) continue;
    const meshes = model.geometryResult?.meshes ?? [];
    const backing = model.ifcDataStore ? getOpfsAnalysisBacking(model.ifcDataStore) : undefined;
    bound.set(model.id, { model, backing, meshes, count: meshes.length, frame: model.geometryResult?.coordinateInfo,
      place: placementSnapshot(state, state.models.has(model.id) ? [model.id] : [], false),
      edits: ignoreEdits ? undefined : shapeEdits(state, model.id) });
  }
  return bound.size ? bound : undefined;
}

function sameBoundMeshes(a: readonly MeshData[], b: readonly MeshData[] | undefined, count: number): boolean {
  if (!b || a.length !== count || b.length !== count) return false;
  if (a === b) return true;
  for (let i = 0; i < count; i++) {
    const ma = a[i], mb = b[i];
    if (ma === mb) continue;
    if (ma.expressId !== mb.expressId || ma.positions !== mb.positions || ma.indices !== mb.indices
      || ma.normals !== mb.normals || ma.origin !== mb.origin || ma.ifcType !== mb.ifcType
      || ma.modelIndex !== mb.modelIndex || ma.geometryClass !== mb.geometryClass
      || ma.geometryVolume !== mb.geometryVolume || ma.entityIds !== mb.entityIds
      || ma.compact !== mb.compact) return false;
  }
  return true;
}

/** Refuse when a bound model was closed, loaded again, partly meshed again or edited in a way that can change a shape: the operation holds shapes of both states. */
function assertStillBound({ model, backing, meshes, count, edits }: BoundModel): void {
  const state = getViewerState(), now = findStoredOwner(state, model.id);
  const liveBacking = now?.ifcDataStore ? getOpfsAnalysisBacking(now.ifcDataStore) : undefined;
  if (now?.ifcDataStore !== model.ifcDataStore || liveBacking !== backing || !sameBoundMeshes(meshes, now.geometryResult?.meshes, count)
    || (edits && shapesEditedSince(edits, state, model.id))) throw new ModelShapesChangedError(model);
}

/**
 * Refuse when a bound model changed, or is not where it was when it was bound. Ask whenever shapes get their position:
 * a drag that is cancelled ends where it began, and shapes placed in between would lie elsewhere than the rest.
 * A turn that is undone does too, but it replaces the model's `coordinateInfo`. `only`: ask for that model alone.
 */
export function assertBoundInPlace(bound: StoredBinding | undefined, only?: string): void {
  const state = getViewerState();
  for (const entry of bound?.values() ?? []) {
    if (only !== undefined && entry.model.id !== only) continue;
    assertStillBound(entry);
    if (storedShapesDisplaced(state, entry.model)) throw new ModelShapesUnreadableError(entry.model, undefined, 'modelLoad.shapesDisplaced');
    if (findStoredOwner(state, entry.model.id)?.geometryResult?.coordinateInfo !== entry.frame
      || !placementSnapshotIsCurrent(entry.place, state)) throw new ModelShapesChangedError(entry.model);
  }
}

/**
 * The outcome of `work`, unless a bound model changed, or was turned or moved since it was bound. A turn rewrites the
 * meshes in memory in place, so a file written after it would hold them at the new heading and the stored ones at the old.
 */
export async function whileBound<T>(bound: StoredBinding | undefined, work: () => T | Promise<T>): Promise<T> {
  assertBoundInPlace(bound);
  const result = await work();
  assertBoundInPlace(bound);
  return result;
}

/** Read the flat meshes of the bound models. {@link withStoredFlatMeshes} checks them where they are used (#14770). */
export async function readStoredModels(bound: StoredBinding, shouldStop?: () => boolean): Promise<StoredMeshes> {
  const flat = new Map<string, readonly MeshData[]>();
  for (const entry of bound.values()) {
    if (shouldStop?.()) throw new ModelShapesChangedError(entry.model);
    assertStillBound(entry);
    const meshes = await readStoredFlatMeshes(entry.model);
    if (meshes) flat.set(entry.model.id, meshes);
  }
  return { bound, flat };
}

/** Whether an element of the stored copy that was not deleted is missing from `present`. */
function storedElementAbsent(model: Model, state: ViewerState, present: ReadonlySet<number>): boolean {
  const backing = model.ifcDataStore && getOpfsAnalysisBacking(model.ifcDataStore);
  if (!backing) return true; // its copy is gone
  const edits = state.getMutationView(model.id);
  for (const { expressId } of backing.flatEvidence) {
    if (!present.has(state.toGlobalId(model.id, expressId)) && !edits?.isDeleted(expressId)) return true;
  }
  return false;
}

/**
 * `geometry` (of `modelId`, or of every visible model) with the flat meshes that stayed in a stored copy: every flat shape
 * those models draw now, or an error; {@link assertStoredModelsWhole} checks the rest once the occurrences are there. A caller that did not read them first gets an error too, never the partial list;
 * one that already merged them itself gets it unchanged. Several models: `geometry` holds all their resident meshes.
 */
export function withStoredFlatMeshes(geometry: GeometryResult, stored: StoredMeshes | undefined, modelId?: string): GeometryResult {
  const state = getViewerState();
  for (const entry of stored?.bound.values() ?? []) assertStillBound(entry);
  if (modelId !== undefined && !findStoredOwner(state, modelId) && isSeededSnapshot(geometry)) throw new ModelShapesChangedError({ id: modelId, name: '' });
  let { meshes } = geometry;
  for (const model of storedOwners(state)) {
    if (modelId === undefined ? model.visible === false : model.id !== modelId) continue;
    if (!keepsFlatMeshesStored(model)) continue;
    const read = stored?.flat.get(model.id);
    if (read) {
      // The caller took its list earlier: a mesh the model has replaced since must not reach the file.
      if (modelId !== undefined && geometry.meshes !== model.geometryResult?.meshes) throw new ModelShapesChangedError(model);
      meshes = mergeStoredFlatMeshes(state, model.id, read, meshes);
      continue;
    }
    if (storedElementAbsent(model, state, meshOwnerIds(meshes))) {
      throw new ModelShapesUnreadableError(model, new Error('The stored meshes were not read before this export'));
    }
  }
  return meshes === geometry.meshes ? geometry : { ...geometry, meshes };
}

/** Refuse when `meshes` (the first `flatCount` of them flat) lack a shape of a reopened model that was read for them. */
export function assertStoredModelsWhole(stored: StoredMeshes | undefined, modelId: string | undefined, meshes: readonly MeshData[], flatCount: number): void {
  const state = getViewerState();
  for (const id of stored?.flat.keys() ?? []) {
    const model = findStoredOwner(state, id);
    if (model && (modelId === undefined ? model.visible !== false : id === modelId)) assertModelShapesComplete(state, model, meshes, flatCount, false);
  }
}
