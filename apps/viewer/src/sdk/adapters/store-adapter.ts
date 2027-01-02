/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `bim.store.*` adapter — implements StoreBackendMethods on top of the
 * viewer's per-model MutablePropertyView. Routes through the same overlay
 * that bim.mutate.* uses, so document-level edits and property edits stack
 * coherently into a single export.
 */

import { StoreEditor, storeHasSourceEntity } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import {
  addDoorToStore,
  addWindowToStore,
  resolveSpatialAnchor,
  withWallAutojoinIndex,
  withWallAutojoinAppend,
  type WallAutojoinIndex,
  type DoorInStoreParams,
  type WindowInStoreParams,
} from '@ifc-lite/create';
import type {
  AddDoorInStoreParams,
  AddPlateInStoreParams,
  AddRoofInStoreParams,
  AddSlabInStoreParams,
  AddSpaceInStoreParams,
  AddWallInStoreParams,
  AddWindowInStoreParams,
  EntityRef,
  StoreBackendMethods,
} from '@ifc-lite/sdk';
import { createCostStoreBackend, createModellingStoreBackendWithoutStoreys, createOrdinaryStoreBackend, resolveLiveOwnerHistoryId } from '@ifc-lite/sdk';
import type { StoreApi } from './types.js';
import { getModelForRef, LEGACY_MODEL_ID } from './model-compat.js';
import { createCostAdapter } from './cost-adapter.js';
import { withCostMutationTracking } from './store-adapter-cost.js';
import { structuralMutationTracking } from './store-adapter-structural.js';
import { withModellingMutationTracking } from './store-adapter-modelling.js';
import { roofMutationTracking } from './store-adapter-roof.js';
import { createTrackedGroupBackend } from './store-adapter-group.js';
import { getMutationViewForModel, getOrCreateMutationView, isLegacyMutationRef, normalizeMutationModelId } from './mutation-view.js';
import { attributeNamesForStore, referenceAttributeSlotsForStore } from '@/lib/collab/schema-attribute-names.js';
import type { AuthoredElement } from '../../store/slices/mutationSlice.js';
import { referencedExpressIds } from '@/lib/collab/entity-reference-wire.js';
import { entityForPath, pathForEntity, pathForGuid, unregisterEntityPath } from '@/lib/collab/entity-paths.js';
import { ensureSourceRoomEntities, initialRoomAttributes, setSharedPositionalAttribute } from './store-adapter-collab.js';
import { roomSlotFor } from '@/lib/collab/room-model-target.js';
import { collectRoomTreeMoves, mirrorTreeMoves, type RoomTreeEdgeMove } from '@/lib/collab/room-tree-moves.js';
import { treeBefore } from '@/lib/collab/tree-relations.js';
import { mutationDenialMessage, mutationPermission } from '../../store/mutation-permission.js';
import { recordResolvedModellingCommit, removeProductWithHistory } from '@/store/slices/mutation-modelling-records';
import { rememberTreeMoves } from '@/store/slices/mutation-room-history.js';
import { mirrorNewRoofDefinition } from '@/store/slices/mutation-roof';
import { toast } from '@/components/ui/toast';
import { trackImplicitWallJoins } from './store-adapter-wall-autojoin.js';
import { removeWithPartsInViewer } from './store-adapter-remove-parts.js';

export function createStoreAdapter(store: StoreApi): StoreBackendMethods {
  // One StoreEditor per (modelId, MutablePropertyView) pair. Editors are
  // cheap, but caching avoids re-scanning the entity index on every call.
  const editors = new WeakMap<object, StoreEditor>();
  const costAdapter = createCostAdapter(store);
  function resolveDataStore(modelId: string) {
    const state = store.getState();
    // The refs this adapter hands out carry the mutation-view alias
    // (`__legacy__`) in single-model mode; they must resolve back here.
    const refModelId = isLegacyMutationRef(state, modelId) ? LEGACY_MODEL_ID : modelId;
    const model = getModelForRef(state, refModelId);
    return model?.ifcDataStore ?? null;
  }

  function getEditor(modelId: string): StoreEditor | null {
    const view = getOrCreateMutationView(store, modelId);
    if (!view) return null;
    let editor = editors.get(view);
    if (editor) return editor;

    const dataStore = resolveDataStore(modelId);
    if (!dataStore) return null;
    editor = new StoreEditor(dataStore, view);
    editors.set(view, editor);
    return editor;
  }

  function assertCanEdit(operation: string, modelId: string): void {
    const permission = mutationPermission(store.getState(), modelId);
    if (permission.allowed) return;
    const detail = permission.reason === 'collab-role'
      ? 'collaboration is read-only for this participant'
      : mutationDenialMessage(permission.reason);
    throw new Error(`bim.store.${operation}: ${detail}`);
  }

  function isSharedRoomModel(modelId: string): boolean {
    const state = store.getState();
    return roomSlotFor(state, normalizeMutationModelId(state, modelId)) !== null;
  }

  function mirrorCreatedEntity(
    modelId: string,
    editor: StoreEditor,
    expressId: number,
    dataStore: IfcDataStore,
  ): void {
    if (!isSharedRoomModel(modelId)) return;
    const entity = editor.getNewEntity(expressId);
    if (!entity) return;
    const names = attributeNamesForStore(dataStore, entity.type);
    const guid = names[0] === 'GlobalId' && typeof entity.attributes[0] === 'string'
      ? entity.attributes[0]
      : `ifc-lite-store-${crypto.randomUUID()}`;
    const state = store.getState();
    state.mirrorEntityCreate(
      modelId,
      expressId,
      entity.type,
      guid,
      null,
      initialRoomAttributes(dataStore, entity.type, names, entity.attributes),
    );
  }

  function assertAvailableGlobalId(
    operation: string, modelId: string, editor: StoreEditor, dataStore: IfcDataStore, expressId: number, globalId: string,
  ): void {
    const sourceOwner = dataStore.entities.getExpressIdByGlobalId(globalId);
    const roomOwner = entityForPath(dataStore, pathForGuid(dataStore, globalId));
    const view = getMutationViewForModel(store, modelId);
    // Reconstructed IFCX stores intentionally have an empty STEP entity index;
    // their real membership lives behind getEntity(). StoreEditor.hasEntity()
    // therefore cannot be the sole liveness oracle for a room-path owner.
    const isLive = (owner: number): boolean => !view?.isDeleted(owner)
      && (editor.hasEntity(owner) || dataStore.getEntity?.(owner) != null);
    const localOwner = editor.getNewEntities().find((entity) => {
      const names = attributeNamesForStore(dataStore, entity.type);
      return names[0] === 'GlobalId' && entity.attributes[0] === globalId;
    })?.expressId;
    if ((sourceOwner >= 0 && sourceOwner !== expressId && isLive(sourceOwner))
      || (roomOwner !== null && roomOwner !== expressId && isLive(roomOwner))
      || (localOwner !== undefined && localOwner !== expressId)) {
      throw new Error(`bim.store.${operation}: GlobalId "${globalId}" already exists in model "${modelId}"`);
    }
  }

  /**
   * Run one `@ifc-lite/create` in-store builder. In a shared room every entity
   * the builder created (element, placement, profile, representation, and its
   * containment rel) is published exactly like `addEntity` publishes a single
   * record; the next recipient reconstruct replaces the local overlay with the
   * room document, so anything left unmirrored would be lost (#5008).
   */
  function buildElement(
    operation: string,
    modelId: string,
    storeyExpressId: number,
    element: AuthoredElement,
    build: (editor: StoreEditor, dataStore: IfcDataStore, ordinary: ReturnType<typeof createOrdinaryStoreBackend>) => number | ReturnType<StoreBackendMethods['addWall']>,
  ): ReturnType<StoreBackendMethods['addWall']> {
    assertCanEdit(operation, modelId);
    const editor = getEditor(modelId);
    const dataStore = resolveDataStore(modelId);
    if (!editor || !dataStore) {
      throw new Error(`bim.store.${operation}: no model loaded for id "${modelId}"`);
    }
    const normalizedModelId = normalizeMutationModelId(store.getState(), modelId);
    const setState = store.setState;
    if (!setState) throw new Error(`bim.store.${operation}: creation requires a writable viewer store`);
    const commit = (wallIndex?: WallAutojoinIndex): ReturnType<StoreBackendMethods['addWall']> => {
      const joins = wallIndex ? trackImplicitWallJoins(editor, wallIndex) : null;
      const created = recordResolvedModellingCommit({ ...store, setState }, {
        modelId: normalizedModelId, editor, dataStore, view: editor.getMutationView(),
      }, (draft, data) => build(draft, data, createOrdinaryStoreBackend(() => ({
        ...resolveModel(modelId), store: data, editor: draft, mutationView: draft.getMutationView(),
      }), joins?.index)), undefined, true, element.kind === 'roof'
        ? (id, view) => mirrorNewRoofDefinition({ ...store, setState }, normalizedModelId, typeof id === 'number' ? id : id.expressId, view)
        : undefined, joins?.prepareHistory);
      const ref = typeof created === 'number' ? { modelId: normalizedModelId, expressId: created }
        : { ...created, modelId: normalizedModelId };
      // The builder only wrote the overlay. Book it the way the UI's add actions
      // do — mesh, spatial tree, undo entry, `mutationVersion` — or the element
      // is in the export and nowhere else: a flow or script "adds" columns the
      // user never sees.
      if (joins) joins.complete(store, normalizedModelId, dataStore, storeyExpressId, ref.expressId, element);
      else store.getState().recordAuthoredElement?.(normalizedModelId, storeyExpressId, ref.expressId, element, { historyRecorded: true });
      if ('notices' in ref && ref.notices?.length) toast.info(ref.notices.join('\n'));
      return ref;
    };
    return element.kind === 'wall' ? withWallAutojoinIndex(dataStore, editor.getMutationView(), commit) : commit();
  }

  /**
   * One per-call resolution shared by the store factories (#5167 S.1, #6232).
   * Extracted rather than duplicated: two copies would drift on
   * the mutation-view lookup, and both surfaces must resolve the same editor
   * for entities authored in one to be visible to the other.
   */
  const resolveModel = (modelId: string | undefined) => {
    const requested = modelId ?? '';
    const editor = getEditor(requested);
    const dataStore = resolveDataStore(requested);
    if (!editor || !dataStore) throw new Error(`bim.store: no model loaded for id "${modelId}"`);
    const normalized = normalizeMutationModelId(store.getState(), requested);
    const mutationView = store.getState().getMutationView(normalized);
    if (!mutationView) throw new Error(`bim.store: no mutation view for model id "${modelId}"`);
    // #5234: the NORMALIZED id, matching what `addEntity`/`buildElement`
    // return. `entityRefToString` serializes `modelId` verbatim, so handing
    // back the caller's raw spelling meant the same entity could serialize
    // under two different keys depending on which store method minted its ref.
    return { modelId: normalized, store: dataStore, editor, mutationView };
  };
  const resolveStoreModel = (modelId: string | undefined) => {
    const model = resolveModel(modelId);
    return { ...model, ownerHistoryId: resolveLiveOwnerHistoryId(model.store, model.editor, model.mutationView) };
  };

  const resolveEditorAndStore = (modelId: string) => {
    const editor = getEditor(modelId);
    const dataStore = resolveDataStore(modelId);
    return editor && dataStore ? { editor, dataStore } : null;
  };
  const inRoom = (shared: boolean, fn: () => void) => {
    const session = shared ? store.getState().collabSession : null;
    if (session) session.transact(fn);
    else fn();
  };

  return {
    addEntity(modelId: string, def: { type: string; attributes: unknown[] }): EntityRef {
      assertCanEdit('addEntity', modelId);
      const normalizedId = normalizeMutationModelId(store.getState(), modelId);
      const editor = getEditor(modelId), dataStore = resolveDataStore(modelId);
      if (!editor || !dataStore) throw new Error(`bim.store.addEntity: no model loaded for id "${modelId}"`);
      const names = attributeNamesForStore(dataStore, def.type);
      const globalId = names[0] === 'GlobalId' && typeof def.attributes[0] === 'string' ? def.attributes[0] : null;
      if (globalId) assertAvailableGlobalId('addEntity', modelId, editor, dataStore, -1, globalId);
      if (isSharedRoomModel(modelId)) {
        const referenceSlots = referenceAttributeSlotsForStore(dataStore, def.type), referenced = new Set<number>();
        def.attributes.forEach((value, index) => referencedExpressIds(value, referenceSlots[index] ?? false, referenced));
        ensureSourceRoomEntities(store, modelId, editor, referenced, dataStore);
      }
      return withWallAutojoinAppend(dataStore, editor.getMutationView(), def.type, () => {
        const view = editor.getMutationView(), shared = isSharedRoomModel(modelId);
        const attrs = def.attributes as Parameters<StoreEditor['addEntity']>[1];
        const prepared = shared ? view.prepareAtomic((draft) => new StoreEditor(dataStore, draft).addEntity(def.type, attrs), 'edit') : null;
        const ref = prepared ? (prepared.commit(), prepared.result) : editor.addEntity(def.type, attrs);
        if (!shared) return { modelId: normalizedId, expressId: ref.expressId };
        const publish = () => {
          try {
            mirrorCreatedEntity(modelId, editor, ref.expressId, dataStore);
            if (!pathForEntity(dataStore, ref.expressId)) return;
            mirrorTreeMoves(store.getState(), normalizedId, dataStore, view, { relations: new Map([[ref.expressId, null]]), deleted: [] });
          } catch (error) {
            if (pathForEntity(dataStore, ref.expressId)) {
              try { store.getState().mirrorEntityRemove(modelId, ref.expressId); }
              catch (restoreError) { console.error(`could not remove #${ref.expressId} after create failure`, restoreError); }
              unregisterEntityPath(dataStore, ref.expressId);
            }
            throw error;
          }
        };
        try { inRoom(true, publish); }
        catch (error) { prepared!.rollback(); throw error; }
        return { modelId: normalizedId, expressId: ref.expressId };
      });
    },
    removeEntity(ref: EntityRef): boolean {
      assertCanEdit('removeEntity', ref.modelId);
      const editor = getEditor(ref.modelId), dataStore = resolveDataStore(ref.modelId);
      if (!editor || !dataStore) return false;
      const shared = isSharedRoomModel(ref.modelId);
      const roomEntityReady = !shared || ensureSourceRoomEntities(store, ref.modelId, editor, [ref.expressId], dataStore);
      // StoreEditor deliberately validates STEP membership through
      // entityIndex.byId, which is empty for reconstructed IFCX stores.
      // Those base entities are real and deletable through getEntity().
      const view = getMutationViewForModel(store, ref.modelId);
      // Captured before the removal forgets it, so undo can re-add it.
      const overlayRecord = view?.getNewEntity(ref.expressId);
      const normalizedModelId = normalizeMutationModelId(store.getState(), ref.modelId);
      const setState = store.setState;
      if (!setState) throw new Error('bim.store.removeEntity: removal requires a writable viewer store');
      const base = view !== null
        && !view.isDeleted(ref.expressId)
        && editor.getNewEntity(ref.expressId) === null
        && dataStore.getEntity?.(ref.expressId) != null
        // A parsed STEP record is a product removal like any other; only a reconstructed IFCX base entity, which the
        // STEP entity index does not hold, takes the single-entity tombstone.
        && !storeHasSourceEntity(dataStore, ref.expressId);
      const tree = base && shared ? treeBefore(dataStore, view!, [ref.expressId]) : null;
      const prepared = base ? view!.prepareAtomic((draft) => draft.deleteEntity(ref.expressId), 'edit') : null;
      const removed = prepared
        ? (prepared.commit(), prepared.result)
        : removeProductWithHistory({ ...store, setState }, { modelId: normalizedModelId, editor, dataStore, view: editor.getMutationView() }, ref.expressId);
      if (removed && roomEntityReady) {
        if (base) {
          let treeMoves: RoomTreeEdgeMove[] = [];
          const publish = () => {
            let takeBack = () => {}, triedRemove = false;
            try {
              if (tree) ({ result: takeBack, moves: treeMoves } = collectRoomTreeMoves(() => mirrorTreeMoves(store.getState(), normalizedModelId, dataStore, view!, tree)));
              triedRemove = true;
              store.getState().mirrorEntityRemove(ref.modelId, ref.expressId);
            } catch (error) {
              if (triedRemove) {
                try { store.getState().mirrorEntityRestore?.(ref.modelId, ref.expressId); }
                catch (restoreError) { console.error(`could not bring back #${ref.expressId}`, restoreError); }
              }
              try { takeBack(); } catch (restoreError) { console.error('could not take back where the moved elements belong', restoreError); }
              throw error;
            }
          };
          try { inRoom(shared, publish); }
          catch (error) { prepared!.rollback(); throw error; }
          const deletion = view!.getMutations().at(-1), session = store.getState().collabSession;
          if (deletion && session && treeMoves.length > 0) rememberTreeMoves([deletion], session, treeMoves);
        } else {
          store.getState().mirrorEntityRemove(ref.modelId, ref.expressId);
        }
      }
      if (removed) store.getState().recordEntityRemoval?.(normalizedModelId, ref.expressId, overlayRecord, !base);
      return removed;
    },
    removeWithParts: (ref, options) => removeWithPartsInViewer(store, ref, options, { assertCanEdit, resolveDataStore, getEditor, isSharedRoomModel }),
    setPositionalAttribute(ref: EntityRef, index: number, value: unknown): void {
      assertCanEdit('setPositionalAttribute', ref.modelId);
      const editor = getEditor(ref.modelId);
      if (!editor) throw new Error(`bim.store.setPositionalAttribute: no model loaded for id "${ref.modelId}"`);
      const dataStore = resolveDataStore(ref.modelId);
      const type = editor.getNewEntity(ref.expressId)?.type
        ?? dataStore?.getEntity?.(ref.expressId)?.type
        ?? dataStore?.entities.getTypeName(ref.expressId);
      const name = type && dataStore ? attributeNamesForStore(dataStore, type)[index] : undefined;
      const shared = isSharedRoomModel(ref.modelId);
      if (name === 'GlobalId' && shared) throw new Error('bim.store.setPositionalAttribute: GlobalId is immutable in a shared room');
      const nextValue = value as Parameters<StoreEditor['setPositionalAttribute']>[2];
      if (!dataStore || !shared) {
        editor.setPositionalAttribute(ref.expressId, index, nextValue);
        return;
      }
      setSharedPositionalAttribute(store, ref, index, nextValue, editor, dataStore, type, name);
    },
    addColumn(modelId: string, storeyExpressId: number, params: Parameters<StoreBackendMethods['addColumn']>[2]): EntityRef {
      return buildElement('addColumn', modelId, storeyExpressId, { kind: 'column', params },
        (_editor, _dataStore, ordinary) => ordinary.addColumn(modelId, storeyExpressId, params).expressId);
    },
    addWall(modelId: string, storeyExpressId: number, params: AddWallInStoreParams): ReturnType<StoreBackendMethods['addWall']> {
      return buildElement('addWall', modelId, storeyExpressId, { kind: 'wall', params },
        (_editor, _dataStore, ordinary) => ordinary.addWall(modelId, storeyExpressId, params));
    },
    addSlab(modelId: string, storeyExpressId: number, params: AddSlabInStoreParams): EntityRef {
      return buildElement('addSlab', modelId, storeyExpressId, { kind: 'slab', params },
        (_editor, _dataStore, ordinary) => ordinary.addSlab(modelId, storeyExpressId, params).expressId);
    },
    addBeam(modelId: string, storeyExpressId: number, params: Parameters<StoreBackendMethods['addBeam']>[2]): EntityRef {
      return buildElement('addBeam', modelId, storeyExpressId, { kind: 'beam', params },
        (_editor, _dataStore, ordinary) => ordinary.addBeam(modelId, storeyExpressId, params).expressId);
    },
    addDoor(modelId: string, storeyExpressId: number, params: AddDoorInStoreParams): EntityRef {
      return buildElement('addDoor', modelId, storeyExpressId, { kind: 'door', params: params as DoorInStoreParams },
        (editor, dataStore) => addDoorToStore(editor, resolveSpatialAnchor(dataStore, storeyExpressId, editor.getMutationView()), params as DoorInStoreParams).doorId);
    },
    addWindow(modelId: string, storeyExpressId: number, params: AddWindowInStoreParams): EntityRef {
      return buildElement('addWindow', modelId, storeyExpressId, { kind: 'window', params: params as WindowInStoreParams },
        (editor, dataStore) => addWindowToStore(editor, resolveSpatialAnchor(dataStore, storeyExpressId, editor.getMutationView()), params as WindowInStoreParams).windowId);
    },
    addSpace(modelId: string, storeyExpressId: number, params: AddSpaceInStoreParams): EntityRef {
      return buildElement('addSpace', modelId, storeyExpressId, { kind: 'space', params },
        (_editor, _dataStore, ordinary) => ordinary.addSpace(modelId, storeyExpressId, params).expressId);
    },
    addRoof(modelId: string, storeyExpressId: number, params: AddRoofInStoreParams): EntityRef {
      return buildElement('addRoof', modelId, storeyExpressId, { kind: 'roof', params },
        (_editor, _dataStore, ordinary) => ordinary.addRoof(modelId, storeyExpressId, params).expressId);
    },
    addPlate(modelId: string, storeyExpressId: number, params: AddPlateInStoreParams): EntityRef {
      return buildElement('addPlate', modelId, storeyExpressId, { kind: 'plate', params },
        (_editor, _dataStore, ordinary) => ordinary.addPlate(modelId, storeyExpressId, params).expressId);
    },
    addMember(modelId: string, storeyExpressId: number, params: Parameters<StoreBackendMethods['addMember']>[2]): EntityRef {
      return buildElement('addMember', modelId, storeyExpressId, { kind: 'member', params },
        (_editor, _dataStore, ordinary) => ordinary.addMember(modelId, storeyExpressId, params).expressId);
    },
    ...withCostMutationTracking(createCostStoreBackend(resolveStoreModel, costAdapter, modelId => store.getState().markCostRelationshipMutation(modelId)), store, resolveEditorAndStore),
    // Structural authoring (#5167 S.1). Same shared resolver as cost, so an
    // entity authored through either surface is visible to the other, and the
    // same collab gate + room mirroring — spreading the factory raw would let
    // a read-only participant mutate the local overlay and would leave the
    // authored entities unpublished in a shared room. The builders load in
    // their own chunk, started here (#9668).
    ...structuralMutationTracking(store, resolveStoreModel, resolveEditorAndStore),
    // Openings and hosted doors/windows (#6232): same resolver, gate and room
    // mirroring; see `store-adapter-modelling.ts` for the undo policy.
    // Storey methods come from `storeyMutationTracking`, loaded on first use (#9200).
    ...withModellingMutationTracking(createModellingStoreBackendWithoutStoreys(resolveStoreModel), store, resolveEditorAndStore),
    ...roofMutationTracking(store),
    ...createTrackedGroupBackend(store, resolveStoreModel),
  };
}
