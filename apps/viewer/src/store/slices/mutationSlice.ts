/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mutation slice - manages property/quantity mutations for IFC export
 */

import '@/lib/placement-edit.boot';
import { registerOverlayView } from './register-overlay-view.js';
import { moveWithGeneratedRooms, notifySkippedRoomRotation, rotateWithGeneratedRooms } from './mutation-placement-rooms.js';
import { createRoofIn } from './mutation-roof-create.js';
import { modelEditTarget, readModelEditTarget, removeProductWithHistory } from './mutation-modelling-records.js';
import { moveAttachedTargetIn } from './mutation-attached-target-move.js';
import { type StateCreator } from 'zustand';
import type { ViewerState } from '../index.js';
import { getLegacySourceMutationView, isLegacySourceRef, LEGACY_MUTATION_MODEL_IDS } from '@/sdk/adapters/model-compat';
import type { MutablePropertyView, NewEntity } from '@ifc-lite/mutations';
import { StoreEditor } from '@ifc-lite/mutations';
import type { Mutation, PropertyValue } from '@ifc-lite/mutations';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { validatePropertyDataType } from '@ifc-lite/export';
import {
  addDoorToStore,
  addOrdinaryElementInStore,
  addWindowToStore,
  resolveSpatialAnchor,
  generateSpacesFromWalls,
  type GenerateSpacesResult,
} from '@ifc-lite/create';
import type { MapConversion } from '@ifc-lite/parser';
import { positionCompletion } from '@/lib/geo/complete-position.js';
import type { MeshData } from '@ifc-lite/geometry';
import { unionEntityBounds } from '@/utils/viewportUtils';
import { toGlobalIdFromModels } from '../globalId.js';
import { geometryForOwningModel } from '../owningModelMeshes.js';
import { modelRotationBaker } from '../../lib/model-placement/rotation-bake.js';
import { opfsPlacementRefusal } from '@/lib/model-placement/opfs-edit-admission';
import type { AuthoredElement } from './authoredElement.js';
import { completeAuthoredGeometry, revealAddedGeometryInModelView } from './authoredGeometryCompletion.js';
import { authoredDataStore } from './authoredTreeEntry.js';
import { ensureStoreyPlacement } from './storeyPlacement.js';
import { effectiveStoreyId } from '@/lib/effective-storey';
import { copyElements, copySources, withHostedFillings } from '@/lib/commands/modeling/copy-elements';
import { remeshAfterCommit } from '@/lib/remesh/remesh-registry';
import { remeshGridPlacementAfterCommit } from './mutation-grid-remesh';
import { presentEntityRotation, rotateImplicitRefEntity } from './mutation-rotate-entity.js';

export type { AuthoredElement };
import { createCostUndoMutations } from './mutation-cost-undo.js';
import { completeEntityRemoval, pruneStashByModel } from './mutation-mesh-stash.js';
import { applyDuplicatePreAlignmentBaseline } from './mutation-duplicate-prealign.js';
import { mirroredSession, movedEntityOf, propertyBefore, rememberPublishedEdit, publishMove } from './mutation-room-history.js';
import { isGeorefMutation, pruneMutationHistory } from './mutation-history-prune.js';
import { invalidateHistoryPatch } from './mutation-redo-remote-guard.js';
import { hasPendingScheduleEdits } from './pending-outside-view.js';
import {
  resolvePlacementChain,
  resolveRotationState,
  verticalRefDirectionRefusal,
  resolveWallEditChain,
  projectOntoWallAxis,
} from '@/lib/placement-edit.js';
import {
  resolveLinearElementChain,
  projectOntoLinearAxis,
} from '@/lib/linear-element-edit.js';
import { resolveSlabEditChain } from '@/lib/slab-edit.js';
import { getModelLengthUnitScale, pointToMetres, pointToNative } from '@/lib/length-unit-scale.js';
import { readWallMetres, refreshWallMeshIn, resizeWallMetres } from './mutation-wall-resize.js';
import { resolveSplitTarget, splitUnavailableKey } from '@/lib/split-target.js';
import { splitLinear, splitWall } from './mutation-split.js';
import { splitSlab } from './mutation-split-slab.js';
import { registerAuthoredElement } from '@/utils/spatialHierarchy.js';
import { newMutationBatchId, withMutationBatchTags } from './mutation-batch-tags.js';
import { canMutateData, canMutate, mutationDenial, mutationDenialKey, mutationPermission } from '../mutation-permission.js';
import { clearViewAndTypeOverrides, syncTypeOverride } from './mutation-history-apply.js';
import { recordMutationBatch, replayHistory } from './mutation-history-replay.js';
import { dropFromChangeSets, newChangeSet, parseChangeSetFile, recordHistory } from './mutation-history-record.js';
import { positionalMutations } from './mutation-positional-batch.js';
import { addHostedFillIn } from './mutation-hosted-fill.js';
import { createMutationSliceState, type GeorefMutationData, type MutationSlice } from './mutationSlice.types.js';
import {
  DUPLICATE_DEFAULT_DIRECTION,
  DUPLICATE_FALLBACK_STEP,
  ifcOffsetForDirection,
  viewerDeltaFromIfc,
  type ViewerBox,
} from './mutationSlice.geometryTypes.js';

export type { GeorefMutationData, MutationSlice } from './mutationSlice.types.js';
export { DUPLICATE_DEFAULT_DIRECTION, type DuplicateDirection } from './mutationSlice.geometryTypes.js';

/**
 * Clone every mesh tagged with `sourceGlobalId` and translate its
 * vertex positions by `viewerOffset`. Normals are reused (translation
 * doesn't affect orientation). Returns an empty array when the source
 * isn't currently in the geometry result — caller falls back to
 * relying on the export-only overlay.
 */
function cloneMeshesWithOffset(
  meshes: MeshData[] | undefined,
  sourceGlobalId: number,
  newGlobalId: number,
  viewerOffset: { x: number; y: number; z: number },
): MeshData[] {
  if (!meshes || meshes.length === 0) return [];
  const out: MeshData[] = [];
  for (const m of meshes) {
    if (m.expressId !== sourceGlobalId) continue;
    // Positions are in the element's local frame (world = origin + position).
    // Keep the buffer verbatim-local (f32-precise) and fold the duplicate's
    // viewerOffset into the per-element origin instead, so the copy lands at
    // original-world + offset without re-quantizing vertices at world scale.
    const positions = new Float32Array(m.positions);
    const origin: [number, number, number] = [
      (m.origin?.[0] ?? 0) + viewerOffset.x,
      (m.origin?.[1] ?? 0) + viewerOffset.y,
      (m.origin?.[2] ?? 0) + viewerOffset.z,
    ];
    out.push({
      expressId: newGlobalId,
      positions,
      normals: m.normals,
      indices: m.indices,
      color: m.color,
      ifcType: m.ifcType,
      modelIndex: m.modelIndex,
      origin,
      // Per-vertex entity ids only matter for color-merged batches;
      // a single-mesh duplicate carries one expressId everywhere.
      entityIds: m.entityIds ? new Uint32Array(m.entityIds.length).fill(newGlobalId) : undefined,
    });
  }
  return out;
}

function getOrCreateStoreEditor(
  get: () => ViewerState,
  // Editors are cached in-place on the (non-reactive) `storeEditors`
  // Map below, so the Zustand setter is intentionally unused here.
  _set: (partial: Partial<ViewerState>) => void,
  modelId: string,
): StoreEditor | null {
  const state = get();
  const cached = state.storeEditors.get(modelId);
  if (cached) return cached;

  const view = state.mutationViews.get(modelId);
  if (!view) return null;

  const model = state.models.get(modelId);
  const dataStore = model?.ifcDataStore;
  if (!dataStore) return null;

  const editor = new StoreEditor(dataStore, view);
  // `storeEditors` is an internal, non-reactive cache (no component
  // subscribes to it). Mutate the existing Map in place rather than
  // `set({...})` — the read functions (readSlabFootprint, etc.) call
  // this during render via GeometryEditCard's `readSplitTarget` memo, and a
  // reactive `set()` there triggers React's "cannot update a component
  // while rendering a different component" warning. In-place caching
  // keeps the editor memoised without scheduling a render-phase update.
  state.storeEditors.set(modelId, editor);
  return editor;
}

/** `start + axis · t`. */
function alongAxis(start: readonly number[], axis: readonly number[], t: number): [number, number, number] {
  return [start[0] + axis[0] * t, start[1] + axis[1] * t, start[2] + axis[2] * t];
}

/**
 * The (view, editor, dataStore, metre scale) every read-only chain reader
 * needs, created lazily so handles surface on first selection. Null while
 * the model has no editable view.
 */
function resolveEditReadContext(
  get: () => ViewerState,
  set: (partial: Partial<ViewerState>) => void,
  modelId: string,
) {
  const view = get().mutationViews.get(modelId);
  const editor = view ? getOrCreateStoreEditor(get, set, modelId) : null;
  const dataStore = get().models.get(modelId)?.ifcDataStore;
  if (!view || !editor || !dataStore) return null;
  return { view, editor, dataStore, scale: getModelLengthUnitScale(dataStore) };
}

/**
 * The view a WRITE goes through: the registered one, else created and
 * registered now, as `modelEditTarget` does for every modelling command.
 * These actions used to find a view only because markup restore registered
 * one for every active model; since #9621 skips sources without markup, a
 * blank model's first wall found none and was reverted (#9848). Read paths
 * keep `mutationViews.get`: inspection must not register edit state (#8947).
 */
function writeView(get: () => ViewerState, modelId: string): MutablePropertyView | null {
  const state = get();
  return state.mutationViews.get(modelId) ?? modelEditTarget(state, modelId)?.view ?? null;
}

/**
 * Shared dispatcher for the wall/slab/beam in-store builders. Mirrors the
 * structure of `addColumn` (resolve store/view/editor/anchor → run the
 * builder → push a CREATE_ENTITY undo entry → mark dirty + bump version)
 * without copy-pasting that block per element type.
 */
function runInStoreElementBuilder(
  get: () => ViewerState,
  set: (partial: Partial<ViewerState> | ((s: ViewerState) => Partial<ViewerState>)) => void,
  modelId: string,
  storeyExpressId: number,
  element: AuthoredElement,
): { expressId: number } | { error: string } {
  const denial = mutationDenial(get(), modelId);
  if (denial) return { error: denial };
  const state = get();
  const model = state.models.get(modelId);
  const dataStore = model?.ifcDataStore;
  if (!dataStore) return { error: `No model loaded for id "${modelId}"` };

  const view = writeView(get, modelId);
  if (!view) return { error: 'Model has no editable mutation view yet' };

  const editor = getOrCreateStoreEditor(get, set, modelId);
  if (!editor) return { error: 'Failed to create store editor' };

  let entityId: number;
  try {
    const prepareAnchor = (draft: StoreEditor) => {
      // Preserve the UI's existing optional-placement policy, but include its
      // helper writes in the same transaction as the builder (#6232 D5).
      ensureStoreyPlacement(dataStore, draft, storeyExpressId);
      return resolveSpatialAnchor(dataStore, storeyExpressId, draft.getMutationView());
    };
    entityId = element.kind === 'door'
      ? editor.runAtomic(draft => addDoorToStore(draft, prepareAnchor(draft), element.params).doorId)
      : element.kind === 'window'
        ? editor.runAtomic(draft => addWindowToStore(draft, prepareAnchor(draft), element.params).windowId)
        : addOrdinaryElementInStore(editor, prepareAnchor, element);
  } catch (err) {
    return { error: err instanceof Error ? err.message : `Failed to add ${element.kind}` };
  }

  // Mirror the new entity to peers first; its mesh follows from the re-mesh
  // `recordAuthoredElementIn` asks for. No-op outside collab.
  get().mirrorEntityCreate(modelId, entityId, authoredIfcType(element), readNewEntityGuid(editor, entityId), null);
  recordAuthoredElementIn(get, set, modelId, dataStore, view, storeyExpressId, entityId, element);

  return { expressId: entityId };
}

const authoredIfcType = (element: AuthoredElement): string => `IFC${element.kind.toUpperCase()}`;

/**
 * Everything after an in-store builder ran, shared by the UI actions and by
 * the SDK `bim.store.add*` adapter. The adapter used to stop at the builder,
 * so a script's or flow's elements existed only in the export overlay: no
 * mesh, no tree entry, no undo, and no `mutationVersion` bump to tell anything
 * they were there. The mesh comes from the wasm re-mesh of the written IFC
 * (#6232), in the model's own frame and mirrored to the room when it lands,
 * or from the element's parameters where the re-mesh declines.
 */
function recordAuthoredElementIn(
  get: () => ViewerState,
  set: (partial: Partial<ViewerState> | ((s: ViewerState) => Partial<ViewerState>)) => void,
  modelId: string,
  dataStore: import('@ifc-lite/parser').IfcDataStore,
  view: MutablePropertyView,
  storeyExpressId: number,
  entityId: number,
  element: AuthoredElement,
  options: { historyRecorded?: boolean } = {},
): void {
  const ifcType = authoredIfcType(element);

  // Make the authored element a first-class citizen immediately: register it in
  // the spatial hierarchy so it appears in the spatial tree under its storey and
  // resolves its storey assignment. The hierarchy is built from the columnar
  // parse at load and otherwise never sees overlay-authored entities — so a
  // baked IfcSpace would be invisible in the tree, have no storey, and (since it
  // can't be picked from the tree) feel un-selectable / un-movable. (Aggregated
  // spaces become a child node; contained elements join the storey's list.)
  if (dataStore.spatialHierarchy) {
    // Name lives on the overlay record (attrs[2] = Name for every IfcRoot
    // subtype), not the columnar parse, so the tree label reads the authored
    // name ("Space 1") rather than falling back to the type.
    const rawName = view.getNewEntity(entityId)?.attributes?.[2];
    const name = typeof rawName === 'string' ? rawName : '';
    registerAuthoredElement(dataStore.spatialHierarchy, storeyExpressId, entityId, ifcType, name);
  }

  const mutation: Mutation = {
    id: `mut_${ifcType.toLowerCase()}_${entityId}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
    type: 'CREATE_ENTITY',
    timestamp: Date.now(),
    modelId,
    entityId,
    attributeName: ifcType,
  };
  if (!options.historyRecorded) set((s) => recordHistory(s, modelId, [mutation]));

  // Real geometry for the new element, from the IFC it was written as; drawn
  // from its parameters where the re-mesh can't mesh it (authoredFallbackMesh.ts).
  completeAuthoredGeometry(get, modelId, dataStore, storeyExpressId, entityId, element);
}

/**
 * Everything after an entity left the overlay: shared by `removeEntity` and
 * the SDK `bim.store.removeEntity` adapter, which removes through its own
 * editor and would otherwise leave the mesh on screen and nothing to undo.
 */
function recordEntityRemovalIn(
  get: () => ViewerState,
  set: (partial: Partial<ViewerState> | ((s: ViewerState) => Partial<ViewerState>)) => void,
  modelId: string,
  expressId: number,
  overlayRecord: NewEntity | null | undefined,
  historyRecorded = false,
): void {
  completeEntityRemoval(get, set, modelId, expressId, overlayRecord);
  // A product removal books its own compound history, the retired records included (#12372).
  if (historyRecorded) return;

  set((state) => {
    const newRemoved = new Map(state.removedNewEntities);
    if (overlayRecord) {
      newRemoved.set(`${modelId}:${expressId}`, overlayRecord);
    }

    const mutation: Mutation = {
      id: `mut_del_${expressId}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
      type: 'DELETE_ENTITY',
      timestamp: Date.now(),
      modelId,
      entityId: expressId,
    };
    return { removedNewEntities: newRemoved, ...recordHistory(state, modelId, [mutation]) };
  });
}

/** Read a freshly-created overlay entity's IFC GlobalId (attribute 0 on IfcRoot). */
function readNewEntityGuid(editor: StoreEditor, expressId: number): string | null {
  const raw = editor.getNewEntity(expressId)?.attributes?.[0];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}


export const createMutationSlice: StateCreator<
  ViewerState,
  [],
  [],
  MutationSlice
> = (set, get, api) => ({
  // Initial state
  ...createMutationSliceState(),

  ...createCostUndoMutations(set),
  // Georeferencing Mutations
  setGeorefField: (modelId, entity, field, value, oldValue) => {
    get().setGeorefFields(modelId, entity, [{ field, value, oldValue }]);
  },

  setGeorefFields: (modelId, entity, fields, batch) => {
    if (fields.length === 0) return;
    if (!canMutate(get(), modelId)) return;
    set((state) => {
      const newGeorefMuts = new Map(state.georefMutations);
      const modelMuts = { ...newGeorefMuts.get(modelId) };
      const entityMuts = { ...modelMuts[entity] } as Record<string, unknown>;
      for (const entry of fields) {
        entityMuts[entry.field] = entry.value;
      }
      // An edit that leaves the map position incomplete completes it here, in the same undo step (see complete-position.ts).
      type Written = { entity: 'projectedCRS' | 'mapConversion'; field: string; value: string | number; oldValue?: string | number };
      const written: Written[] = fields.map((f) => ({ entity, ...f }));
      const pending = { ...modelMuts, [entity]: entityMuts } as GeorefMutationData;
      const completion = positionCompletion(state.models.get(modelId)?.ifcDataStore, pending, state.mutationViews.get(modelId));
      const conversionMuts = { ...(entity === 'mapConversion' ? entityMuts : modelMuts.mapConversion) } as Record<string, unknown>;
      for (const done of completion) {
        conversionMuts[done.field] = done.value;
        written.push({ entity: 'mapConversion', field: done.field, value: done.value });
      }
      newGeorefMuts.set(modelId, { ...modelMuts, [entity]: entityMuts, ...(completion.length ? { mapConversion: conversionMuts as Partial<MapConversion> } : {}) });

      // Track undo
      const nextMutations: Mutation[] = written.map(entry => ({
        id: `mut_georef_${entry.entity}_${entry.field}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
        type: 'UPDATE_ATTRIBUTE',
        timestamp: Date.now(),
        modelId,
        entityId: 0, // georef entities don't map to a specific element
        attributeName: `georef.${entry.entity}.${entry.field}`,
        oldValue: entry.oldValue,
        newValue: entry.value,
        propName: entry.field,
        psetName: entry.entity,
      }));
      // An edit and its completion are one undo step (and one row in the Changes panel).
      const batchId = batch ?? (nextMutations.length > 1 ? newMutationBatchId() : null);
      return {
        georefMutations: newGeorefMuts, ...recordHistory(state, modelId, nextMutations),
        ...(batchId ? { mutationBatchTags: withMutationBatchTags(state.mutationBatchTags, nextMutations.map((m) => m.id), batchId) } : {}),
      };
    });
  },

  getGeorefMutations: (modelId) => {
    return get().georefMutations.get(modelId);
  },

  // Mutation View Management
  getMutationView: (modelId) => {
    const state = get();
    const view = isLegacySourceRef(state, modelId)
      ? getLegacySourceMutationView(state)
      : state.mutationViews.get(modelId);
    return view ?? null;
  },

  registerMutationView: (modelId, view) => set(state => registerOverlayView(state, modelId, view)),

  clearMutationView: (modelIds, options) => {
    set((initial) => {
      const mutationViews = new Map(initial.mutationViews), storeEditors = new Map(initial.storeEditors);
      const dirtyModels = new Set(initial.dirtyModels);
      const retainGeoref = options?.keepGeoref === true;
      const georefMutations = retainGeoref ? initial.georefMutations : new Map(initial.georefMutations);
      let removedNewEntities = initial.removedNewEntities, removedMeshes = initial.removedMeshes;
      let history = { undoStacks: initial.undoStacks, redoStacks: initial.redoStacks,
        mutationBatchTags: initial.mutationBatchTags, mutationMeshTranslations: initial.mutationMeshTranslations };
      const discarded: Mutation[] = [];
      const requestedIds = typeof modelIds === 'string' ? [modelIds] : modelIds;
      const clearedIds = new Set(requestedIds.flatMap(modelId =>
        isLegacySourceRef(initial, modelId)
          ? LEGACY_MUTATION_MODEL_IDS.filter(id => isLegacySourceRef(initial, id)) : [modelId]));
      for (const modelId of clearedIds) {
        const undo = history.undoStacks.get(modelId) ?? [], redo = history.redoStacks.get(modelId) ?? [];
        const keepGeoref = retainGeoref && [...undo, ...redo].some(isGeorefMutation);
        // What still makes the model unsaved without its view: a pending georeference
        // value, or the schedule it owns (generated tasks or edits).
        const stillUnsaved = hasPendingScheduleEdits(initial, modelId)
          || (retainGeoref && initial.georefMutations.has(modelId));
        mutationViews.delete(modelId);
        if (!retainGeoref) georefMutations.delete(modelId);
        storeEditors.delete(modelId);
        if (!stillUnsaved) dirtyModels.delete(modelId);
        removedNewEntities = pruneStashByModel(removedNewEntities, modelId);
        removedMeshes = pruneStashByModel(removedMeshes, modelId);
        for (const mutation of undo) if (!(keepGeoref && isGeorefMutation(mutation))) discarded.push(mutation);
        if (keepGeoref) {
          // Drops only the view's entries and their tags; georef entries keep theirs.
          const { collabGeometryNotice: _notice, ...kept } = invalidateHistoryPatch(history.undoStacks, history.redoStacks,
            history.mutationBatchTags, history.mutationMeshTranslations, modelId, (m) => !isGeorefMutation(m));
          history = { ...history, ...kept };
        } else {
          history = pruneMutationHistory(modelId, history.undoStacks, history.redoStacks,
            history.mutationBatchTags, history.mutationMeshTranslations);
        }
      }
      return { mutationViews, storeEditors, dirtyModels, georefMutations, removedNewEntities, removedMeshes, ...history,
        ...dropFromChangeSets(initial, discarded) };
    });
  },

  // Property Mutations
  setProperty: (modelId, entityId, psetName, propName, value, valueType = PropertyValueType.String, dataType) => {
    // Apply the shared edit-mode, role, and model gate before touching the
    // overlay, undo/redo, dirty state, or collaboration mirror (#5901).
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    if (dataType !== undefined) {
      if (value !== null && typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw new Error('Explicit property declarations require a scalar value');
      const declaration = validatePropertyDataType(value, dataType);
      dataType = declaration.dataType;
      valueType = declaration.valueType;
    }
    const session = mirroredSession(get(), modelId), previous = session ? propertyBefore(view, entityId, psetName, propName) : undefined;
    const mutation = view.setProperty(entityId, psetName, propName, value, valueType, undefined, false, dataType);

    set((state) => recordHistory(state, modelId, [mutation]));

    // Mirror into the collab CRDT (no-op without a session, and no-op unless
    // `modelId` is the ROOM's model — the mirror gates itself on the modelId it
    // is handed, so this call site cannot get the subject wrong. See
    // `@/lib/collab/room-model-target`.)
    get().mirrorPropertyEdit(modelId, entityId, psetName, propName, value, valueType, dataType);
    if (session) rememberPublishedEdit(mutation, session, { forward: { type: valueType, dataType }, inverse: previous });

    return mutation;
  },

  deleteProperty: (modelId, entityId, psetName, propName) => {
    // Shared mutation gate before the local commit — see setProperty.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.deleteProperty(entityId, psetName, propName);
    if (!mutation) return null;

    set((state) => recordHistory(state, modelId, [mutation]));

    // Mirror into the collab CRDT — room model only, gated in the callee. See
    // the note in `setProperty`.
    get().mirrorPropertyDelete(modelId, entityId, psetName, propName);
    // The delete recorded the row's types, which its undo restores here and in the room.
    const session = mirroredSession(get(), modelId);
    if (session) rememberPublishedEdit(mutation, session, mutation.valueType === undefined ? {} : { inverse: { type: mutation.valueType, dataType: mutation.dataType } });

    return mutation;
  },

  createPropertySet: (modelId, entityId, psetName, properties) => {
    // Shared mutation gate before the local commit — see setProperty. (Pset
    // creation isn't mirrored yet, which is all the more reason a read-only
    // role must not accumulate local-only psets in a shared session.)
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.createPropertySet(entityId, psetName, properties);

    set((state) => recordHistory(state, modelId, [mutation]));

    return mutation;
  },

  deletePropertySet: (modelId, entityId, psetName) => {
    // Shared mutation gate before the local commit — see setProperty. Removing a
    // pset is no less of a write than creating one, and this arm was the one
    // `createPropertySet` and `deleteProperty` were both given the gate and
    // this one was not.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.deletePropertySet(entityId, psetName);

    set((state) => recordHistory(state, modelId, [mutation]));

    return mutation;
  },

  // Quantity Mutations
  setQuantity: (modelId, entityId, qsetName, quantName, value, quantityType = QuantityType.Count, unit) => {
    // Same gate as setProperty/setAttribute/createPropertySet, for the reason
    // spelled out there: a viewer-role user must not accumulate local-only
    // edits that silently never reach the room. This was missing here, so a
    // read-only participant's quantity edits committed locally, marked the
    // model dirty and entered their undo stack.
    //
    // NOTE the sync half of that comment is NOT yet true for quantities even
    // for an editor: there is no `mirrorQuantityEdit`, and `attachRemoteApply`
    // has no `quantities` arm, so a quantity edit still reaches no peer. That
    // is a separate, larger gap — see the tests below and the PR discussion.
    // Gating here at least stops an unauthorised writer, and stops the local
    // state diverging further than it already does.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.setQuantity(entityId, qsetName, quantName, value, quantityType, unit);

    set((state) => recordHistory(state, modelId, [mutation]));

    return mutation;
  },

  createQuantitySet: (modelId, entityId, qsetName, quantities) => {
    // See setQuantity above — same omission, same reason.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    const mutation = view.createQuantitySet(entityId, qsetName, quantities);

    set((state) => recordHistory(state, modelId, [mutation]));

    return mutation;
  },

  // Attribute Mutations
  setAttribute: (modelId, entityId, attrName, value, oldValue) => {
    // Shared mutation gate before the local commit — see setProperty.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    // An unset prior has no value to restore locally: the undo drops the overlay.
    const mutation = view.setAttribute(entityId, attrName, value, oldValue ?? undefined);

    set((state) => recordHistory(state, modelId, [mutation]));

    // Mirror into the collab CRDT — room model only, gated in the callee. See
    // the note in `setProperty`.
    get().mirrorAttributeEdit(modelId, entityId, attrName, value);
    const session = mirroredSession(get(), modelId);
    if (session) rememberPublishedEdit(mutation, session, oldValue === undefined ? {} : { attributePrior: oldValue });

    return mutation;
  },

  // Entity retype (reassign class)
  setEntityType: (modelId, entityId, newType, predefinedType) => {
    // Shared mutation gate before the local commit — see setProperty. Reclassing an
    // entity is an attribute write like any other, and `setAttribute` is gated.
    if (!canMutateData(get(), modelId)) return null;
    const view = get().getMutationView(modelId);
    if (!view) return null;

    let mutation: Mutation | null = null;
    try {
      mutation = view.setEntityType(entityId, newType, predefinedType ?? null);
    } catch (err) {
      // Invalid class keyword — surface nothing rather than crash the store.
      // The dialog validates before calling, so this only guards stray callers;
      // log it so a programmatic bad value isn't swallowed silently.
      console.warn(`setEntityType(#${entityId} → "${newType}") rejected:`, err);
      return null;
    }

    // Reflect the new class live (inspector, hover, tree on rebuild).
    syncTypeOverride(get, modelId, entityId);

    set((state) => recordHistory(state, modelId, [mutation!]));

    return mutation;
  },

  // Store-Level Mutations
  setPositionalAttribute: (modelId, entityId, index, value) => {
    // Shared mutation gate before the local commit — see setProperty. This is the
    // rawest write in the slice (a direct STEP slot overwrite); every named
    // mutation above it is gated, so leaving this one open gated nothing.
    if (!canMutate(get(), modelId)) return null;
    const view = writeView(get, modelId);
    if (!view) return null;

    const editor = getOrCreateStoreEditor(get, set, modelId);
    if (!editor) return null;

    // Capture prior overlay value (if any) for undo. We can't recover the
    // base STEP value from here without parsing the source — that's the
    // RawStepRow's job — so undo of "first override" simply removes the
    // override, falling back to the original buffer value.
    const prior = view.getPositionalMutationsForEntity(entityId)?.get(index);
    editor.setPositionalAttribute(entityId, index, value);

    const mutation: Mutation = {
      id: `mut_pos_${entityId}_${index}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
      type: 'UPDATE_POSITIONAL_ATTRIBUTE',
      timestamp: Date.now(),
      modelId,
      entityId,
      attributeName: `@${index}`,
      oldValue: (prior ?? null) as PropertyValue,
      newValue: value as PropertyValue,
    };
    set((state) => recordHistory(state, modelId, [mutation]));
    return mutation;
  },

  setPositionalAttributesBatch: (modelId, updates, continuing) => {
    // Same gate as setPositionalAttribute; one store update for the whole batch.
    if (updates.length === 0 || !canMutate(get(), modelId) || !writeView(get, modelId)) return null;
    const editor = getOrCreateStoreEditor(get, set, modelId);
    return editor ? recordMutationBatch(set, modelId, positionalMutations(editor, modelId, updates), continuing) : null;
  },

  recordMutationBatch: (modelId, mutations, batchId) => recordMutationBatch(set, modelId, mutations, batchId),

  tagMutationBatch: (mutationIds, batchId) => {
    if (mutationIds.length === 0) return;
    set((s) => ({ mutationBatchTags: withMutationBatchTags(s.mutationBatchTags, mutationIds, batchId) }));
  },

  translateEntity: (modelId, expressId, delta, batchId) => {
    // Shared mutation gate also protects geometry writes.
    const denial = mutationDenial(get(), modelId) ?? opfsPlacementRefusal(get().models, modelId, expressId);
    if (denial) return { ok: false, reason: denial };
    // Read the existing placement chain WITHOUT committing the edit
    // yet — we'll route the actual write through `setPositionalAttribute`
    // below so undo/redo + dirty-tracking come for free.
    const view = writeView(get, modelId);
    if (!view) return { ok: false, reason: 'Model has no editable mutation view yet' };
    const editor = getOrCreateStoreEditor(get, set, modelId);
    if (!editor) return { ok: false, reason: 'Failed to resolve store editor' };
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (!dataStore) return { ok: false, reason: `No model loaded for id "${modelId}"` };

    const chain = resolvePlacementChain(dataStore, view, editor, expressId);
    if (!chain) {
      // No STEP placement chain — e.g. a recipient's IFCX-reconstructed store.
      // Route the move through the collab doc (`usd::xformop`) instead, which
      // syncs to peers and moves the local mesh. Returns false outside a room.
      if (get().collabTranslateEntity(modelId, expressId, delta)) {
        return { ok: true, newCoordinates: delta };
      }
      return {
        ok: false,
        reason:
          'Entity placement is not a simple IfcLocalPlacement → IfcAxis2Placement3D → IfcCartesianPoint chain',
      };
    }
    // `delta` is metres; the point holds the file's native unit (#6233).
    const [x, y, z] = chain.coordinates;
    const [nx, ny, nz] = pointToNative(dataStore, delta);
    const nativeNext: [number, number, number] = [x + nx, y + ny, z + nz];
    const attached = moveAttachedTargetIn(api, modelId, expressId, nativeNext, batchId);
    if (attached) {
      if (!attached.ok) return attached;
      // Same canonical placement as the plain move below; the remesh publishes the refit geometry.
      publishMove(get(), modelId, attached.mutation, expressId, delta);
      return { ok: true, newCoordinates: pointToMetres(dataStore, attached.newCoordinates) };
    }
    // Go through the slice's own `setPositionalAttribute` action so
    // the mutation lands on the undo stack with the standard envelope.
    const updated = moveWithGeneratedRooms(api, modelId, expressId, chain.cartesianPointId, nativeNext, batchId);
    const mutation = updated?.mutation
      ?? get().setPositionalAttribute(modelId, chain.cartesianPointId, 0, nativeNext);
    const moveBatch = updated?.batch ?? batchId;

    if (!remeshGridPlacementAfterCommit(get, modelId, expressId, mutation, moveBatch)) {

      // Push the renderer-frame delta so the visible mesh follows
      // the IFC mutation. IFC is Z-up; renderer is Y-up. Conversion:
      //   renderer.x =  ifc.x
      //   renderer.y =  ifc.z
      //   renderer.z = -ifc.y
      const globalId = toGlobalIdFromModels(get().models, modelId, expressId);
      const rendererDelta: [number, number, number] = [delta[0], delta[2], -delta[1]];
      get().setPendingMeshTranslations(new Map([[globalId, rendererDelta]]));

      // Record the mesh translation against the mutation id so undo /
      // redo can move the rendered mesh back / forward — the mutation
      // alone only carries the IfcCartesianPoint coordinate change.
      // When a `batchId` is supplied (gizmo drag), tag the mutation so
      // all the drag's per-frame translates collapse to one undo step.
      if (mutation) {
        const meshTags = new Map(get().mutationMeshTranslations);
        meshTags.set(mutation.id, { globalId, rendererDelta });
        if (moveBatch) {
          const batchTags = new Map(get().mutationBatchTags);
          batchTags.set(mutation.id, moveBatch);
          set({ mutationMeshTranslations: meshTags, mutationBatchTags: batchTags });
        } else {
          set({ mutationMeshTranslations: meshTags });
        }
      }

    }
    // Mirror the move to peers as the entity's canonical placement
    // (`usd::xformop`). No-op outside a collab session.
    publishMove(get(), modelId, mutation, expressId, delta);

    return { ok: true, newCoordinates: pointToMetres(dataStore, nativeNext) };
  },

  setEntityPosition: (modelId, expressId, position) => {
    const denial = mutationDenial(get(), modelId) ?? opfsPlacementRefusal(get().models, modelId, expressId);
    if (denial) return { ok: false, reason: denial };
    const view = writeView(get, modelId);
    if (!view) return { ok: false, reason: 'Model has no editable mutation view yet' };
    const editor = getOrCreateStoreEditor(get, set, modelId);
    if (!editor) return { ok: false, reason: 'Failed to resolve store editor' };
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (!dataStore) return { ok: false, reason: `No model loaded for id "${modelId}"` };

    const chain = resolvePlacementChain(dataStore, view, editor, expressId);
    if (!chain) {
      // No STEP chain (recipient/IFCX store): translate by the delta from the
      // current collab placement to the requested absolute position.
      const current = get().readCollabPlacement(modelId, expressId);
      if (current) {
        const delta: [number, number, number] = [
          position[0] - current.location[0],
          position[1] - current.location[1],
          position[2] - current.location[2],
        ];
        if (get().collabTranslateEntity(modelId, expressId, delta)) {
          return { ok: true, newCoordinates: position };
        }
      }
      return {
        ok: false,
        reason:
          'Entity placement is not a simple IfcLocalPlacement → IfcAxis2Placement3D → IfcCartesianPoint chain',
      };
    }
    // Push the IFC → renderer delta for the rendered mesh. Same
    // Z-up → Y-up conversion as `translateEntity` above. `position` is
    // metres; the point holds the file's native unit (#6233).
    const [oldX, oldY, oldZ] = pointToMetres(dataStore, chain.coordinates);
    const dx = position[0] - oldX;
    const dy = position[1] - oldY;
    const dz = position[2] - oldZ;
    const attached = moveAttachedTargetIn(api, modelId, expressId, pointToNative(dataStore, position));
    if (attached) {
      if (!attached.ok) return attached;
      if (dx !== 0 || dy !== 0 || dz !== 0) publishMove(get(), modelId, attached.mutation, expressId, [dx, dy, dz]);
      return { ok: true, newCoordinates: position };
    }
    const updated = moveWithGeneratedRooms(api, modelId, expressId, chain.cartesianPointId, pointToNative(dataStore, position));
    const mutation = updated?.mutation
      ?? get().setPositionalAttribute(modelId, chain.cartesianPointId, 0, pointToNative(dataStore, position));
    if (dx !== 0 || dy !== 0 || dz !== 0) {
      if (!remeshGridPlacementAfterCommit(get, modelId, expressId, mutation, updated?.batch)) {
        const globalId = toGlobalIdFromModels(get().models, modelId, expressId);
        const rendererDelta: [number, number, number] = [dx, dz, -dy];
        get().setPendingMeshTranslations(new Map([[globalId, rendererDelta]]));
        // Record so undo / redo can move the rendered mesh — see the
        // matching note in `translateEntity`.
        if (mutation) {
          const tags = new Map(get().mutationMeshTranslations);
          tags.set(mutation.id, { globalId, rendererDelta });
          set({ mutationMeshTranslations: tags });
        }
      }
      // Mirror the move to peers as the entity's placement (`usd::xformop`).
      publishMove(get(), modelId, mutation, expressId, [dx, dy, dz]);
    }
    return { ok: true, newCoordinates: position };
  },

  rotateEntity: (modelId, expressId, deltaYaw) => {
    const denial = mutationDenial(get(), modelId) ?? opfsPlacementRefusal(get().models, modelId, expressId);
    if (denial) return { ok: false, reason: denial };
    const updated = rotateWithGeneratedRooms(api, modelId, expressId, deltaYaw);
    if (updated) {
      if (updated.result.ok) presentEntityRotation(get, modelId, expressId, deltaYaw, updated.mutation, updated.batch);
      return updated.result;
    }
    const view = writeView(get, modelId);
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (view && dataStore) {
      const editor = getOrCreateStoreEditor(get, set, modelId);
      // An implicit RefDirection (`$`) is materialised from the frame the
      // renderer draws, then turned, as one undo step (#8446).
      const state = editor ? resolveRotationState(dataStore, view, editor, expressId) : null;
      if (state && state.refDirectionId === null) {
        return rotateImplicitRefEntity(api, get, modelId, expressId, deltaYaw);
      }
      if (state && state.refDirectionId !== null) {
        const vertical = verticalRefDirectionRefusal(state);
        if (vertical) return { ok: false, reason: vertical };
        const newYaw = state.yawZ + deltaYaw;
        const inPlane = Math.hypot(state.refDirection[0], state.refDirection[1]);
        const newRatios: [number, number, number] = [
          inPlane * Math.cos(newYaw),
          inPlane * Math.sin(newYaw),
          state.refDirection[2],
        ];
        const mutation = get().setPositionalAttribute(modelId, state.refDirectionId, 0, newRatios);
        presentEntityRotation(get, modelId, expressId, deltaYaw, mutation);
        return { ok: true, newYawZ: newYaw };
      }
    }
    // No STEP rotation chain (recipient's IFCX-reconstructed store): rotate via
    // the collab doc, which syncs + live-rotates the local mesh.
    if (get().collabRotateEntity(modelId, expressId, deltaYaw)) {
      notifySkippedRoomRotation(api, modelId, expressId);
      return { ok: true, newYawZ: deltaYaw };
    }
    return {
      ok: false,
      reason: 'Entity placement is not a simple IfcLocalPlacement → IfcAxis2Placement3D chain',
    };
  },

  readEntityRotation: (modelId, expressId) => {
    // Try the STEP chain only when the view+editor exist; otherwise fall back
    // to the collab placement (recipient's IFCX store) so the rotate card lights
    // up there too — mirrors `readEntityPosition`'s view-independent fallback.
    const view = get().mutationViews.get(modelId);
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (view && dataStore) {
      const editor = getOrCreateStoreEditor(get, set, modelId);
      if (editor) {
        const state = resolveRotationState(dataStore, view, editor, expressId);
        if (state) return { yawZ: state.yawZ, refDirection: state.refDirection };
      }
    }
    const placement = get().readCollabPlacement(modelId, expressId);
    if (placement) {
      const ref = (placement.refDirection ?? [1, 0, 0]) as [number, number, number];
      return { yawZ: Math.atan2(ref[1], ref[0]), refDirection: ref };
    }
    return null;
  },

  readEntityPosition: (modelId, expressId) => {
    // Mirror of `readEntityRotation`'s lazy-create pattern. Used by
    // `GeometryEditCard` to seed its inputs AND by `GizmoOverlay`
    // as its "is this entity movable?" gate — one code path means
    // the controls and the visual gizmo agree on availability.
    //
    // The STEP chain needs the mutation view + editor; but the collab
    // fallback (recipient's IFCX-reconstructed store) reads placement
    // straight from the doc, so it must NOT be gated on the view. A
    // freshly-joined recipient creates its MutablePropertyView lazily
    // *after* first selection, so gating the whole read on the view would
    // hide the gizmo on the first selection. Try the STEP chain when we
    // can, then always offer the collab fallback.
    const view = get().mutationViews.get(modelId);
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (view && dataStore) {
      const editor = getOrCreateStoreEditor(get, set, modelId);
      if (editor) {
        const chain = resolvePlacementChain(dataStore, view, editor, expressId);
        if (chain) return pointToMetres(dataStore, chain.coordinates);
      }
    }
    // No STEP chain (recipient's IFCX-reconstructed store): fall back to the
    // collab placement so the move gizmo + geometry card still surface. The
    // gizmo's origin comes from the mesh bbox, so a [0,0,0] here is fine — this
    // is purely the "is this entity movable?" gate.
    return get().readCollabPlacement(modelId, expressId)?.location ?? null;
  },

  resizeWall: (modelId, expressId, newStart, newEnd, batchId) => {
    const denial = mutationDenial(get(), modelId);
    if (denial) return { ok: false, reason: denial };
    const view = writeView(get, modelId);
    if (!view) return { ok: false, reason: 'Model has no editable mutation view yet' };
    const editor = getOrCreateStoreEditor(get, set, modelId);
    if (!editor) return { ok: false, reason: 'Failed to resolve store editor' };
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (!dataStore) return { ok: false, reason: `No model loaded for id "${modelId}"` };
    const result = resizeWallMetres(api, { dataStore, view, editor }, modelId, expressId, newStart, newEnd, batchId);
    // A drag rebuilds the mesh once, on release; a one-off resize right away.
    if (result.ok && batchId === undefined) get().refreshWallMesh(modelId, expressId);
    return result;
  },

  refreshWallMesh: (modelId, expressId) => refreshWallMeshIn(get, modelId, expressId),

  readSplitTarget: (modelId, expressId) => {
    const permission = mutationPermission(get(), modelId);
    if (!permission.allowed) return { ok: false, reasonKey: mutationDenialKey(permission.reason) };
    const ctx = resolveEditReadContext(get, set, modelId);
    if (!ctx) return { ok: false, reasonKey: mutationDenialKey('model-unavailable') };
    const target = resolveSplitTarget(ctx.dataStore, ctx.view, ctx.editor, expressId, ctx.scale);
    return target.ok ? { ok: true, kind: target.kind } : { ok: false, reasonKey: splitUnavailableKey(target.code) };
  },

  readWallEndpoints: (modelId, expressId) => {
    // Same lazy-create pattern as `readEntityRotation` /
    // `readEntityPosition` — handles need to surface on first
    // selection, not after an unrelated mutation has primed the
    // editor cache.
    const view = get().mutationViews.get(modelId);
    const editor = view ? getOrCreateStoreEditor(get, set, modelId) : null;
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    const wall = view && editor && dataStore ? readWallMetres({ dataStore, view, editor }, expressId) : null;
    return wall ? { start: wall.start, end: wall.end, thickness: wall.thickness, height: wall.height } : null;
  },

  readWallSplitProjection: (modelId, expressId, cursorStoreyLocal) => {
    const ctx = resolveEditReadContext(get, set, modelId);
    const chain = ctx && resolveWallEditChain(ctx.dataStore, ctx.view, ctx.editor, expressId, ctx.scale);
    if (!chain) return null;
    const distance = projectOntoWallAxis(chain, cursorStoreyLocal);
    // Walls lie on a storey plane (refDirection.z === 0 by the builder's
    // contract), but whatever the IFC says is surfaced as-is.
    const [dx, dy, dz] = chain.refDirection;
    const cutPoint = alongAxis(chain.startCoordinates, chain.refDirection, distance);
    return { distance, length: chain.wallLength, cutPoint, axis: [dx, dy, dz] };
  },

  splitWallAtDistance: (modelId, expressId, distanceFromStart) =>
    splitWall(get, (id) => getOrCreateStoreEditor(get, set, id), modelId, expressId, distanceFromStart, api),

  readLinearElementSplitProjection: (modelId, expressId, cursorStoreyLocal) => {
    const ctx = resolveEditReadContext(get, set, modelId);
    const chain = ctx && resolveLinearElementChain(ctx.dataStore, ctx.view, ctx.editor, expressId, ctx.scale);
    if (!chain) return null;
    const distance = projectOntoLinearAxis(chain, cursorStoreyLocal);
    const cutPoint = alongAxis(chain.startCoordinates, chain.axisDirection, distance);
    return { distance, length: chain.depth, cutPoint, axis: chain.axisDirection, elementType: chain.elementType };
  },

  splitLinearElementAtDistance: (modelId, expressId, distanceFromStart) =>
    splitLinear(get, (id) => getOrCreateStoreEditor(get, set, id), modelId, expressId, distanceFromStart, api),

  readSlabFootprint: (modelId, expressId) => {
    const ctx = resolveEditReadContext(get, set, modelId);
    const chain = ctx && resolveSlabEditChain(ctx.dataStore, ctx.view, ctx.editor, expressId, ctx.scale);
    if (!ctx || !chain) return null;
    const { dataStore, view } = ctx;
    const storeyId = effectiveStoreyId(dataStore, view, expressId);
    const storeyElevation = (storeyId !== undefined ? dataStore.spatialHierarchy?.storeyElevations?.get(storeyId) : undefined) ?? 0;
    return { footprint: chain.footprint, elementType: chain.elementType, storeyElevation, thickness: chain.thickness };
  },

  splitSlabByLine: (modelId, expressId, cutA, cutB) =>
    splitSlab(get, (id) => getOrCreateStoreEditor(get, set, id), modelId, expressId, cutA, cutB, api),

  removeEntity: (modelId, expressId, opts) => {
    if (!canMutate(get(), modelId)) return false;
    const view = writeView(get, modelId);
    if (!view) return false;
    const editor = getOrCreateStoreEditor(get, set, modelId);
    if (!editor) return false;

    // Stash the overlay record (if any) BEFORE the editor forgets it, so
    // undo can re-add the exact same NewEntity. For source-buffer entities
    // there's nothing to stash — undo just removes the tombstone.
    const overlayRecord = view.getNewEntity(expressId);
    const target = modelEditTarget(get(), modelId);
    if (!target) return false;
    const removed = removeProductWithHistory({ getState: get, setState: set, subscribe: api.subscribe }, target, expressId, opts?.mirror !== false);
    if (!removed) return false;

    recordEntityRemovalIn(get, set, modelId, expressId, overlayRecord, true);

    // Mirror the tombstone to peers (no-op outside a collab session). Callers
    // whose create+delete pair isn't synced yet pass `{ mirror: false }` so
    // only fully-synced deletions propagate.
    if (opts?.mirror !== false) get().mirrorEntityRemove(modelId, expressId);

    return true;
  },

  recordEntityRemoval: (modelId, expressId, overlayRecord, historyRecorded) => {
    recordEntityRemovalIn(get, set, modelId, expressId, overlayRecord, historyRecorded);
  },

  addColumn: (modelId, storeyExpressId, params) => runInStoreElementBuilder(
    get, set, modelId, storeyExpressId, { kind: 'column', params },
  ),

  addWall: (modelId, storeyExpressId, params) => runInStoreElementBuilder(
    get, set, modelId, storeyExpressId, { kind: 'wall', params },
  ),

  addSlab: (modelId, storeyExpressId, params) => runInStoreElementBuilder(
    get, set, modelId, storeyExpressId, { kind: 'slab', params },
  ),

  addBeam: (modelId, storeyExpressId, params) => runInStoreElementBuilder(
    get, set, modelId, storeyExpressId, { kind: 'beam', params },
  ),

  addDoor: (modelId, storeyExpressId, params) => runInStoreElementBuilder(
    get, set, modelId, storeyExpressId, { kind: 'door', params },
  ),

  addWindow: (modelId, storeyExpressId, params) => runInStoreElementBuilder(
    get, set, modelId, storeyExpressId, { kind: 'window', params },
  ),

  addHostedFill: (modelId, hostExpressId, spec, batchId) => addHostedFillIn(api, modelId, hostExpressId, spec, { batchId }),

  addSpace: (modelId, storeyExpressId, params) => runInStoreElementBuilder(
    get, set, modelId, storeyExpressId, { kind: 'space', params },
  ),

  addRoof: (modelId, storeyExpressId, params) => createRoofIn(api, modelId, storeyExpressId, params),

  addPlate: (modelId, storeyExpressId, params) => runInStoreElementBuilder(
    get, set, modelId, storeyExpressId, { kind: 'plate', params },
  ),

  addMember: (modelId, storeyExpressId, params) => runInStoreElementBuilder(
    get, set, modelId, storeyExpressId, { kind: 'member', params },
  ),

  recordAuthoredElement: (modelId, storeyExpressId, entityId, element, options) => {
    const dataStore = authoredDataStore(get(), modelId);
    const view = get().mutationViews.get(modelId);
    if (!dataStore || !view) return;
    recordAuthoredElementIn(get, set, modelId, dataStore, view, storeyExpressId, entityId, element, options);
  },

  generateSpacesFromWalls: (modelId, storeyExpressId, options) => {
    if (!options?.dryRun) {
      const denial = mutationDenial(get(), modelId);
      if (denial) return { error: denial };
    }
    const state = get();
    const model = state.models.get(modelId);
    const dataStore = model?.ifcDataStore;
    if (!dataStore) return { error: `No model loaded for id "${modelId}"` };
    // A dry run is inspection: it reads through an unregistered view (#8947).
    const target = options?.dryRun ? readModelEditTarget(state, modelId) : modelEditTarget(state, modelId);
    if (!target) return { error: 'Model has no editable mutation view yet' };
    const { view, editor } = target;

    let result: GenerateSpacesResult;
    try {
      result = generateSpacesFromWalls(
        editor,
        dataStore,
        storeyExpressId,
        options,
        // The view exposes getNewEntities — pass it in so overlay-only
        // walls (placed via the Add Element tool) participate in the
        // detection without needing a flush to STEP first.
        {
          getNewEntities: () => view.getNewEntities(),
          isDeleted: (id) => view.isDeleted(id),
          getTypeMutations: () => view.getTypeMutations(),
          getPositionalMutationsForEntity: (id) => view.getPositionalMutationsForEntity(id),
        },
      );
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Failed to generate spaces' };
    }

    // dryRun → nothing emitted; skip undo / dirty bookkeeping.
    if (!result.emitted.length) return result;

    const ts = Date.now();
    const spaces: Mutation[] = result.emitted.map((e) => ({
      id: `mut_ifcspace_${e.result.spaceId}_${ts}_${Math.random().toString(36).substring(2, 9)}`,
      type: 'CREATE_ENTITY',
      timestamp: ts,
      modelId,
      entityId: e.result.spaceId,
      attributeName: 'IFCSPACE',
    }));
    set((s) => recordHistory(s, modelId, spaces));

    return result;
  },

  duplicateEntity: (modelId, sourceExpressId, direction = DUPLICATE_DEFAULT_DIRECTION, options) => {
    // Gate before the local commit, as addElementViaBuilder does for creates.
    const denial = mutationDenial(get(), modelId);
    if (denial) return { error: denial };
    const state = get();
    const model = state.models.get(modelId);
    const dataStore = model?.ifcDataStore;
    if (!dataStore) return { error: `No model loaded for id "${modelId}"` };

    const view = writeView(get, modelId);
    if (!view) return { error: 'Model has no editable mutation view yet' };

    const sources = copySources(state, modelId, [sourceExpressId]);
    if ('refusal' in sources) return { error: sources.refusal };

    // Source's bounding box drives the offset magnitude; meshes are keyed by globalId, so they must
    // come from the EDITED model, not the active model's top-level mirror (#4929).
    // Read in the MODEL frame, not the live baked bytes: the rotation bake turns the appended copy once (#4873).
    const shown = withHostedFillings(state, modelId, [sourceExpressId]);
    const shownGlobalIds = shown.map((id) => toGlobalIdFromModels(state.models, modelId, id));
    const shownSet = new Set(shownGlobalIds);
    const owningGeometry = geometryForOwningModel(state, modelId);
    const owningMeshes = owningGeometry?.meshes.filter((m) => shownSet.has(m.expressId)).map((m) => modelRotationBaker.inModelFrame(m));
    const sourceBounds = unionEntityBounds(owningMeshes ?? null, shownGlobalIds, (id) => {
      const box = owningGeometry && modelRotationBaker.instancedBoundsInModelFrame(owningGeometry, id);
      if (!box || ![...box.min, ...box.max].every(Number.isFinite)) return null;
      return { min: { x: box.min[0], y: box.min[1], z: box.min[2] }, max: { x: box.max[0], y: box.max[1], z: box.max[2] } };
    });
    const bbox: ViewerBox = sourceBounds
      ? { size: {
          x: Math.max(sourceBounds.max.x - sourceBounds.min.x, 0),
          y: Math.max(sourceBounds.max.y - sourceBounds.min.y, 0),
          z: Math.max(sourceBounds.max.z - sourceBounds.min.z, 0),
        } }
      : { size: { x: DUPLICATE_FALLBACK_STEP, y: DUPLICATE_FALLBACK_STEP, z: DUPLICATE_FALLBACK_STEP } };

    const ifcDelta = ifcOffsetForDirection(direction, bbox);
    const viewerDelta = viewerDeltaFromIfc(ifcDelta);

    const batchId = newMutationBatchId();
    let copied: ReturnType<typeof copyElements>;
    try {
      copied = copyElements(api, modelId, [sourceExpressId], [{ offset: ifcDelta }], { batchId, duplicate: options ?? {} });
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Failed to duplicate' };
    }
    const newId = copied.copies[0];
    const newGlobalId = toGlobalIdFromModels(state.models, modelId, newId);

    revealAddedGeometryInModelView(get);

    // Immediate translated source geometry; the canonical wasm re-mesh below
    // replaces it from the copied IFC, including all parts and hosted fillings.
    for (const id of copied.meshed) {
      const source = copied.copiedFrom.get(id);
      if (source === undefined) continue;
      const sourceGlobalId = toGlobalIdFromModels(state.models, modelId, source);
      const clonedMeshes = cloneMeshesWithOffset(owningMeshes, sourceGlobalId, toGlobalIdFromModels(state.models, modelId, id), viewerDelta);
      if (clonedMeshes.length === 0) continue;
      get().appendGeometryBatch(modelId, clonedMeshes);
      applyDuplicatePreAlignmentBaseline(set, modelId, sourceGlobalId, clonedMeshes.length, viewerDelta);
    }
    remeshAfterCommit(get, modelId, batchId, copied.meshed, 'created');

    return { expressId: newId, globalId: newGlobalId };
  },

  // Undo/Redo
  undo: (modelId) => replayHistory(get, set, api, modelId, 'undo'),

  redo: (modelId) => replayHistory(get, set, api, modelId, 'redo'),

  canUndo: (modelId) => {
    const stack = get().undoStacks.get(modelId);
    return stack ? stack.length > 0 : false;
  },

  canRedo: (modelId) => {
    const stack = get().redoStacks.get(modelId);
    return stack ? stack.length > 0 : false;
  },

  invalidateHistoryForEntity: (modelId, entityId) => set((s) => {
    // A move's mutation is its placement point's, so a recorded move of this entity goes too, with the rest of its
    // batch: an undo of half a move would revert its regenerated rooms or refits and leave the element moved (#10810).
    // A peer edit of any member of a move's batch clears all of it; any other batch keeps the members the peer did not touch.
    const hit = (m: Mutation) => m.entityId === entityId || movedEntityOf(m) === entityId;
    const stacks = [...(s.undoStacks.get(modelId) ?? []), ...(s.redoStacks.get(modelId) ?? [])];
    const moves = new Set(stacks.filter((m) => movedEntityOf(m) !== undefined).map((m) => s.mutationBatchTags.get(m.id)));
    const batches = new Set(stacks.filter(hit).map((m) => s.mutationBatchTags.get(m.id)).filter((tag) => tag !== undefined && moves.has(tag)));
    const patch = invalidateHistoryPatch(s.undoStacks, s.redoStacks, s.mutationBatchTags, s.mutationMeshTranslations, modelId,
      (m) => hit(m) || batches.has(s.mutationBatchTags.get(m.id) ?? ''));
    // Whatever the patch removed from this model's undo stack also leaves its change sets.
    if (!patch.undoStacks) return patch;
    const kept = new Set((patch.undoStacks.get(modelId) ?? []).map((m) => m.id));
    return { ...patch, ...dropFromChangeSets(s, (s.undoStacks.get(modelId) ?? []).filter((m) => !kept.has(m.id))) };
  }),
  // Change Sets (#6232 D4). Edits are filed by `recordHistory`.
  createChangeSet: (name) => {
    const changeSet = newChangeSet(name);
    set((state) => ({ changeSets: new Map(state.changeSets).set(changeSet.id, changeSet), activeChangeSetId: changeSet.id }));
    return changeSet.id;
  },

  getActiveChangeSet: () => {
    const state = get();
    if (!state.activeChangeSetId) return null;
    return state.changeSets.get(state.activeChangeSetId) || null;
  },

  setActiveChangeSet: (id) => {
    if (id !== null && !get().changeSets.has(id)) return;
    set({ activeChangeSetId: id });
  },

  renameChangeSet: (id, name) => set((state) => {
    const changeSet = state.changeSets.get(id);
    return changeSet ? { changeSets: new Map(state.changeSets).set(id, { ...changeSet, name }) } : {};
  }),

  deleteChangeSet: (id) => set((state) => {
    if (!state.changeSets.has(id)) return {};
    const changeSets = new Map(state.changeSets);
    changeSets.delete(id);
    return { changeSets, activeChangeSetId: state.activeChangeSetId === id ? null : state.activeChangeSetId };
  }),

  exportChangeSet: (id) => {
    const changeSet = get().changeSets.get(id);
    if (!changeSet) return null;

    return JSON.stringify({
      version: 1,
      changeSet,
      exportedAt: Date.now(),
    }, null, 2);
  },

  importChangeSet: (json) => {
    const changeSet = parseChangeSetFile(json);
    if (!changeSet) return null;
    set((state) => ({ changeSets: new Map(state.changeSets).set(changeSet.id, changeSet) }));
    return changeSet.id;
  },

  // Query
  hasChanges: (modelId) => {
    if (get().dirtyModels.has(modelId)) return true;
    // Schedule-only case: a generated schedule OR an edited parsed
    // schedule counts as a pending edit even if the user hasn't touched
    // any properties.
    const cross = get() as unknown as {
      scheduleSourceModelId?: string | null;
      scheduleIsEdited?: boolean;
      scheduleData?: { tasks: Array<{ expressId?: number }> } | null;
    };
    if (cross.scheduleSourceModelId !== modelId) return false;
    if (cross.scheduleIsEdited) return true;
    const tasks = cross.scheduleData?.tasks;
    if (!tasks) return false;
    for (const t of tasks) if (!t.expressId || t.expressId <= 0) return true;
    return false;
  },

  getMutationsForModel: (modelId) => {
    const view = get().getMutationView(modelId);
    return view ? view.getMutations() : [];
  },

  getModifiedEntityCount: () => {
    let count = 0;
    for (const view of get().mutationViews.values()) {
      count += view.getModifiedEntityCount();
    }
    // Include models with georef-only edits
    for (const [modelId, gm] of get().georefMutations) {
      const hasGeoref = (gm.projectedCRS && Object.keys(gm.projectedCRS).length > 0)
        || (gm.mapConversion && Object.keys(gm.mapConversion).length > 0);
      if (hasGeoref && !get().mutationViews.has(modelId)) {
        count += 1; // count the model as having modifications
      }
    }
    // Include generated schedule tasks — these are spliced into the STEP
    // export just like property mutations are, so they belong in the same
    // "pending changes" count the export badge reads.
    //
    // Edited parsed schedules: if the schedule has been edited (any task
    // renamed / rescheduled / deleted / etc.) count +1 to surface the
    // badge, even when no generated tasks exist. Users need some signal
    // that "edits are pending export"; a single +1 keeps the count
    // honest without inflating for every individual field change.
    const cross = get() as unknown as {
      scheduleData?: { tasks: Array<{ expressId?: number }> } | null;
      scheduleIsEdited?: boolean;
    };
    const tasks = cross.scheduleData?.tasks;
    let hasGenerated = false;
    if (tasks) {
      for (const t of tasks) {
        if (!t.expressId || t.expressId <= 0) {
          count++;
          hasGenerated = true;
        }
      }
    }
    if (cross.scheduleIsEdited && !hasGenerated) count++;
    return count;
  },

  // Reset
  clearMutations: (modelId) => {
    clearViewAndTypeOverrides(get, modelId);

    // Also discard pending schedule edits owned by this model. Done via
    // the schedule slice's own action so its invariants (range, playback,
    // expanded rows) stay consistent.
    const cross = get() as unknown as {
      scheduleSourceModelId?: string | null;
      clearGeneratedSchedule?: () => number;
    };
    if (cross.scheduleSourceModelId === modelId && cross.clearGeneratedSchedule) {
      cross.clearGeneratedSchedule();
    }

    set((state) => {
      const newUndoStacks = new Map(state.undoStacks);
      newUndoStacks.delete(modelId);

      const newRedoStacks = new Map(state.redoStacks);
      newRedoStacks.delete(modelId);

      const newDirty = new Set(state.dirtyModels);
      newDirty.delete(modelId);

      const newGeorefMuts = new Map(state.georefMutations);
      newGeorefMuts.delete(modelId);

      const newRemoved = pruneStashByModel(state.removedNewEntities, modelId);
      const newRemovedMeshes = pruneStashByModel(state.removedMeshes, modelId);

      const newEditors = new Map(state.storeEditors);
      newEditors.delete(modelId);

      return {
        undoStacks: newUndoStacks,
        redoStacks: newRedoStacks,
        dirtyModels: newDirty,
        georefMutations: newGeorefMuts,
        removedNewEntities: newRemoved,
        removedMeshes: newRemovedMeshes,
        storeEditors: newEditors,
        mutationVersion: state.mutationVersion + 1,
        ...dropFromChangeSets(state, state.undoStacks.get(modelId) ?? []),
      };
    });
  },

  clearAllMutations: () => {
    for (const modelId of get().mutationViews.keys()) clearViewAndTypeOverrides(get, modelId);

    // Schedule slice handles its own state transitions.
    const cross = get() as unknown as { clearGeneratedSchedule?: () => number };
    cross.clearGeneratedSchedule?.();

    set((state) => ({
      ...dropFromChangeSets(state, [...state.undoStacks.values()].flat()),
      undoStacks: new Map(),
      redoStacks: new Map(),
      dirtyModels: new Set(),
      georefMutations: new Map(),
      removedNewEntities: new Map(),
      removedMeshes: new Map(),
      storeEditors: new Map(),
      mutationVersion: state.mutationVersion + 1,
    }));
  },

  bumpMutationVersion: () => {
    set((state) => ({
      mutationVersion: state.mutationVersion + 1,
    }));
  },

  markModelsDirty: (modelIds) => {
    if (modelIds.length === 0) return;
    set((state) => {
      const newDirty = new Set(state.dirtyModels);
      // A bulk edit invalidates the redo branch just like a single edit.
      const newRedo = new Map(state.redoStacks);
      for (const id of modelIds) {
        newDirty.add(id);
        newRedo.set(id, []);
      }
      return {
        dirtyModels: newDirty,
        redoStacks: newRedo,
        mutationVersion: state.mutationVersion + 1,
      };
    });
  },
});
