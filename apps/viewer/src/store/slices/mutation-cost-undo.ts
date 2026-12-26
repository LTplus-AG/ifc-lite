/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `pushCreateEntityUndo` — the undo/redo/dirty/version-bump tail every
 * `CREATE_ENTITY` mutation needs, extracted out of `mutationSlice.ts` (#4857
 * PR A review) so `bim.store.addCost*` (via `createCostStoreBackend`,
 * `store-adapter.ts`) can push the same undo entry `addColumn`/`addWall`/etc.
 * already do, without adding the whole block inline there too —
 * `mutationSlice.ts` is at its recorded module-size budget
 * (`scripts/module-size-allowlist.txt`), so new code for it lives here.
 *
 * Deliberately just the undo/redo/dirty/version slice of what
 * `runInStoreElementBuilder`/`addColumn` do: no spatial-hierarchy
 * registration or renderer-frame mesh — a cost entity has no geometry and no
 * storey, so neither applies. The adapter mirrors its overlay delta separately.
 */

import { stepString } from '@ifc-lite/data';
import type { Mutation, NewEntity } from '@ifc-lite/mutations';
import type { MeshData } from '@ifc-lite/geometry';
import { normalizeIfcTypeName } from '@ifc-lite/parser';
import type { ViewerState } from '../index.js';
import { attributeNamesForStore, ifcClassUri, referenceAttributeSlotsForStore } from '../../lib/collab/schema-attribute-names.js';
import { pathForEntity } from '../../lib/collab/entity-paths.js';
import { shareRecords } from './mutation-room-slots.js';
import { initialRoomAttributes } from '../../sdk/adapters/store-adapter-collab.js';
import { normalizeMutationModelId } from '../../sdk/adapters/mutation-view.js';
import { clearModelHistory, recordHistory } from './mutation-history-record.js';

type SetState = (partial: Partial<ViewerState> | ((state: ViewerState) => Partial<ViewerState>)) => void;
const costEntityRoomKeys = new WeakMap<NewEntity, string>();

/** Retain the collision-safe room identity on the exact entity object stashed for redo. */
export function rememberCostEntityRoomKey(entity: NewEntity, roomKey: string): void {
  costEntityRoomKeys.set(entity, roomKey);
}

/** Publish a re-created record as its add did: room attribute names, and room paths for what it refers to (#14700).
 * Throws, before anything of the record is sent, when it cannot be written for the room; the replay then takes the
 * whole step back. */
export function mirrorCreateEntityRedo(
  state: ViewerState,
  modelId: string,
  entity: NewEntity,
  meshes: readonly MeshData[] = [],
): void {
  const store = state.models.get(modelId)?.ifcDataStore ?? state.ifcDataStore;
  if (!store) throw new Error('the model is not loaded');
  if (state.mirrorEntityRestore(modelId, entity.expressId, meshes)) return;
  const view = state.mutationViews.get(modelId);
  if (view && !pathForEntity(store, entity.expressId) && !costEntityRoomKeys.has(entity)) {
    // Added before the model was shared: the room has no name for it yet, nor for all it refers to.
    shareRecords(state, modelId, store, view, [entity.expressId]);
    mirrorRestoredMeshes(state, modelId, entity.expressId, meshes);
    return;
  }
  const names = attributeNamesForStore(store, entity.type);
  const attributes = Object.entries(initialRoomAttributes(store, entity.type, names, entity.attributes));
  const guid = names[0] === 'GlobalId' && typeof entity.attributes[0] === 'string'
    ? entity.attributes[0]
    : costEntityRoomKeys.get(entity) ?? null;
  state.mirrorEntityCreate(modelId, entity.expressId, entity.type, guid, null);
  mirrorRestoredMeshes(state, modelId, entity.expressId, meshes);
  for (const [name, value] of attributes) {
    state.mirrorAttributeEdit(modelId, entity.expressId, name, value);
  }
}

/**
 * Every stashed mesh goes back to the room, not just the first: a re-meshed
 * element carries one per material layer or style (#6232). Replaces, so a
 * re-mesh of the same redo landing first or second leaves one copy.
 */
function mirrorRestoredMeshes(state: ViewerState, modelId: string, entityId: number, meshes: readonly MeshData[]): void {
  if (meshes.length > 0) state.mirrorEntityGeometry(modelId, entityId, meshes);
}

/** Re-publish a restored source record after its room tombstone is undone. */
export function mirrorSourceEntityRestore(
  state: ViewerState,
  modelId: string,
  entityId: number,
  meshes: readonly MeshData[],
): void {
  const store = state.models.get(modelId)?.ifcDataStore ?? state.ifcDataStore;
  if (!store) return;
  if (state.mirrorEntityRestore(modelId, entityId, meshes)) return;
  const entity = store.getEntity?.(entityId);
  if (!entity) return;
  // Deleted before the model was shared: the room gets what its seed would have. References are not among that.
  const names = attributeNamesForStore(store, entity.type), references = referenceAttributeSlotsForStore(store, entity.type);
  const guid = store.entities.getGlobalId(entityId)
    || (names[0] === 'GlobalId' && typeof entity.attributes[0] === 'string' ? entity.attributes[0] : null);
  const code = normalizeIfcTypeName(entity.type), edits = state.mutationViews.get(modelId)?.getAttributeMutationsForEntity(entityId) ?? [];
  state.mirrorEntityCreate(modelId, entityId, entity.type, guid, null, { 'bsi::ifc::class': { code, uri: ifcClassUri(code) } });
  mirrorRestoredMeshes(state, modelId, entityId, meshes);
  entity.attributes.forEach((value, index) => {
    const name = names[index];
    if (!name || name === 'GlobalId' || references[index] || value === null || value === undefined) return;
    state.mirrorAttributeEdit(modelId, entityId, `bsi::ifc::prop::${name}`, value === '$' ? stepString('$') : value);
  });
  for (const { name, value } of edits) state.mirrorAttributeEdit(modelId, entityId, name, value);
}

/**
 * `modelId` is normalised the same way `getOrCreateMutationView` normalises
 * it before REGISTERING the `MutablePropertyView` (`__legacy__` for a
 * single-model / no-real-id session) — both the push here and the undo/redo
 * apply path's `state.mutationViews.get(modelId)` lookup have to agree on
 * that key, or a legacy-session create pushes an undo entry the apply path
 * can never find the matching view for and silently no-ops.
 */
export function pushCreateEntityUndo(
  set: SetState,
  modelId: string,
  entityId: number,
  ifcType: string,
): void {
  set((s) => {
    const normalizedModelId = normalizeMutationModelId(s, modelId);
    const mutation: Mutation = {
      id: `mut_${ifcType.toLowerCase()}_${entityId}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
      type: 'CREATE_ENTITY',
      timestamp: Date.now(),
      modelId: normalizedModelId,
      entityId,
      attributeName: ifcType,
    };
    return recordHistory(s, normalizedModelId, [mutation]);
  });
}

/**
 * `nestCostItems` / `assignCostItemsToSchedule` / `assignToCostItem` /
 * `setCostItemValues` / `removeCostEntity` (#4857 PR A review) each rewrite
 * or remove one or more EXISTING relationships — not a single new entity —
 * so they cannot be represented as one `CREATE_ENTITY` undo entry the way
 * `pushCreateEntityUndo` does; recording a faithful COMPOUND inverse for
 * "detach these ids from these rels, tombstone this one if it emptied,
 * cascade-delete these values" is real future work, not done here.
 *
 * Until it is, marks the model dirty (so these are never invisible to the
 * unsaved-changes indicator, which was the concrete first-order bug) and
 * CLEARS the undo/redo stacks — the blunt but safe way to satisfy "undo must
 * never cross an untracked write": with nothing left to pop past this
 * operation, `Ctrl+Z` cannot delete an earlier CREATE_ENTITY while this
 * write's `IfcRel*` still references it. The cost is losing undo history for
 * whatever this session edited BEFORE the cost write, which is honest and
 * visible (the toolbar's undo button simply goes inactive) rather than a
 * silent dangling reference.
 */
export function markCostRelationshipMutation(set: SetState, modelId: string): void {
  set((s) => {
    const normalizedModelId = normalizeMutationModelId(s, modelId);
    return {
      ...clearModelHistory(s, normalizedModelId),
      dirtyModels: new Set(s.dirtyModels).add(normalizedModelId),
      mutationVersion: s.mutationVersion + 1,
    };
  });
}

/** The two methods above, as `MutationSlice`'s public surface for them — kept
 *  here (not declared inline in `mutationSlice.ts`) via `interface X extends
 *  CostUndoMethods`, so a module at its own recorded size budget never has to
 *  grow to expose this pair. */
export interface CostUndoMethods {
  pushCreateEntityUndo: (modelId: string, entityId: number, ifcType: string) => void;
  markCostRelationshipMutation: (modelId: string) => void;
}

/** Bind both methods to one `set`, for a single `...createCostUndoMutations(set)` spread. */
export function createCostUndoMutations(set: SetState): CostUndoMethods {
  return {
    pushCreateEntityUndo: (modelId, entityId, ifcType) => pushCreateEntityUndo(set, modelId, entityId, ifcType),
    markCostRelationshipMutation: (modelId) => markCostRelationshipMutation(set, modelId),
  };
}
