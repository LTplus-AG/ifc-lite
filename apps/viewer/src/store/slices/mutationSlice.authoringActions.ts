/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The authoring actions of `mutationSlice`: the in-store element builders
 * (`add*`), entity removal, and the bookkeeping the SDK `bim.store.*`
 * adapter shares with them (tree entry, undo entry, mesh).
 */

import type { ViewerState } from '../index.js';
import type { MutablePropertyView, NewEntity, StoreEditor, Mutation } from '@ifc-lite/mutations';
import {
  addDoorToStore,
  addOrdinaryElementInStore,
  addWindowToStore,
  resolveSpatialAnchor,
  generateSpacesFromWalls,
  type GenerateSpacesResult,
} from '@ifc-lite/create';
import { registerAuthoredElement } from '@/utils/spatialHierarchy.js';
import type { AuthoredElement } from './authoredElement.js';
import { completeAuthoredGeometry } from './authoredGeometryCompletion.js';
import { authoredDataStore } from './authoredTreeEntry.js';
import { ensureStoreyPlacement } from './storeyPlacement.js';
import { createRoofIn } from './mutation-roof-create.js';
import { modelEditTarget, readModelEditTarget, removeProductWithHistory } from './mutation-modelling-records.js';
import { completeEntityRemoval } from './mutation-mesh-stash.js';
import { addHostedFillIn } from './mutation-hosted-fill.js';
import { recordHistory } from './mutation-history-record.js';
import { canMutate, mutationDenial } from '../mutation-permission.js';
import { getOrCreateStoreEditor, writeView, type MutationApi, type MutationGet, type MutationSet } from './mutationSlice.editor.js';
import type { MutationSlice } from './mutationSlice.types.js';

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

type AuthoringActions = Pick<MutationSlice,
  | 'removeEntity' | 'recordEntityRemoval' | 'addColumn' | 'addWall' | 'addSlab' | 'addBeam' | 'addDoor'
  | 'addWindow' | 'addHostedFill' | 'addSpace' | 'addRoof' | 'addPlate' | 'addMember'
  | 'recordAuthoredElement' | 'generateSpacesFromWalls'>;

export const createAuthoringActions = (set: MutationSet, get: MutationGet, api: MutationApi): AuthoringActions => ({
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
});
