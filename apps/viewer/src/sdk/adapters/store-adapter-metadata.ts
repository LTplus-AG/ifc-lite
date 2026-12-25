/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared-room mirroring and undo/redo replay for property-set and quantity-set
 * changes written inside modelling overlay commits (`syncLayoutEdit`,
 * `updateRoomOutline`, `addRooms`, `splitInViewer`, etc.) (#14971).
 */

import type { CollabSession } from '@ifc-lite/collab';
import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import { namedUnitsOf } from '@/lib/collab/quantity-declaration.js';
import { mirrorPropertySetInDoc, mirrorQuantitySetInDoc, type SavedRoomEntry } from '@/lib/collab/quantity-set-send.js';
import { roomSlotFor } from '@/lib/collab/room-model-target.js';
import { hasRoomPropertyApi } from '@/lib/collab/room-property-api.js';
import { roomUnitsOf } from '@/lib/collab/room-units.js';
import { noteSent } from '@/lib/collab/sent-edits.js';
import { getModelForRef } from './model-compat.js';
import type { StoreApi } from './types.js';
import type { ViewerState } from '../../store/index.js';

type Session = CollabSession;

const PROPERTY_MUTATION_TYPES = new Set<Mutation['type']>([
  'CREATE_PROPERTY',
  'UPDATE_PROPERTY',
  'DELETE_PROPERTY',
  'CREATE_PROPERTY_SET',
  'DELETE_PROPERTY_SET',
  'DETACH_PROPERTY_SET',
]);

const QUANTITY_MUTATION_TYPES = new Set<Mutation['type']>([
  'CREATE_QUANTITY',
  'UPDATE_QUANTITY',
  'DELETE_QUANTITY',
  'DELETE_QUANTITY_SET',
  'DETACH_QUANTITY_SET',
]);

export interface OverlayMetadataDelta {
  /** Entity IDs with at least one property-set or quantity-set change to publish. */
  entityIds: ReadonlySet<number>;
  propertySets: ReadonlyMap<number, ReadonlySet<string>>;
  quantitySets: ReadonlyMap<number, ReadonlySet<string>>;
  mutations: readonly Mutation[];
}

const publishedMetadata = new WeakMap<Mutation, symbol>();
const sessionTokens = new WeakMap<Session, symbol>();
function tokenOf(session: Session): symbol {
  let token = sessionTokens.get(session);
  if (!token) sessionTokens.set(session, token = Symbol('overlay-metadata-session'));
  return token;
}

/** Collect every property-set and quantity-set touched since `beforeSeen` on live entities. */
export function collectOverlayMetadataDelta(
  view: MutablePropertyView,
  beforeSeen: ReadonlySet<string>,
): OverlayMetadataDelta {
  const entityIds = new Set<number>();
  const propertySets = new Map<number, Set<string>>();
  const quantitySets = new Map<number, Set<string>>();
  const mutations: Mutation[] = [];

  for (const mutation of view.getMutations()) {
    if (beforeSeen.has(mutation.id)) continue;
    const { entityId, psetName, type } = mutation;
    if (!psetName || view.isDeleted(entityId)) continue;
    if (PROPERTY_MUTATION_TYPES.has(type)) {
      let sets = propertySets.get(entityId);
      if (!sets) propertySets.set(entityId, sets = new Set());
      sets.add(psetName);
      entityIds.add(entityId);
      mutations.push(mutation);
    } else if (QUANTITY_MUTATION_TYPES.has(type)) {
      let sets = quantitySets.get(entityId);
      if (!sets) quantitySets.set(entityId, sets = new Set());
      sets.add(psetName);
      entityIds.add(entityId);
      mutations.push(mutation);
    }
  }

  return { entityIds, propertySets, quantitySets, mutations };
}

/**
 * Publish property-set and quantity-set changes from an overlay delta inside
 * `ensureSourceRoomEntities`'s atomic room transaction, recording prior room
 * state in `saved` for rollback and tagging mirrored mutations for undo/redo.
 */
export function mirrorOverlayMetadataDelta(
  store: StoreApi,
  modelId: string,
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  delta: OverlayMetadataDelta,
  label: string,
  saved: SavedRoomEntry[],
): void {
  if (delta.entityIds.size === 0) return;
  const state = store.getState();
  const session = state.collabSession;
  if (!session || !hasRoomPropertyApi()) return;

  const units = roomUnitsOf(dataStore);
  const namedUnits = namedUnitsOf(dataStore);
  const sent = (id: number, part: Parameters<typeof noteSent>[3]) =>
    noteSent(() => store.getState().getMutationView(modelId), dataStore, id, part);

  for (const [entityId, sets] of delta.propertySets) {
    if (!pathForEntity(dataStore, entityId)) {
      throw new Error(`bim.store: the ${label} property edit on #${entityId} could not be published to the room`);
    }
    for (const psetName of sets) {
      if (mirrorPropertySetInDoc(session.doc, dataStore, view, entityId, psetName, saved)) {
        sent(entityId, { kind: 'property-set', set: psetName });
      }
    }
  }

  for (const [entityId, sets] of delta.quantitySets) {
    if (!pathForEntity(dataStore, entityId)) {
      throw new Error(`bim.store: the ${label} quantity edit on #${entityId} could not be published to the room`);
    }
    for (const qsetName of sets) {
      const outcome = mirrorQuantitySetInDoc(session.doc, dataStore, view, entityId, qsetName, units, namedUnits, saved);
      if (outcome.held) {
        sent(entityId, { kind: 'quantity-set', set: qsetName });
        for (const name of outcome.names) sent(entityId, { kind: 'quantity', set: qsetName, name });
      }
    }
  }

  const token = tokenOf(session);
  for (const mutation of delta.mutations) publishedMetadata.set(mutation, token);
}

/**
 * Mirror the post-undo or post-redo effective state of a property-set or
 * quantity-set mutation that was published by `mirrorOverlayMetadataDelta`
 * into the same live session.
 */
export function mirrorMetadataReplayStep(
  state: ViewerState,
  modelId: string,
  view: MutablePropertyView,
  mutation: Mutation,
): void {
  const session = state.collabSession;
  if (!session || publishedMetadata.get(mutation) !== tokenOf(session)) return;
  if (!roomSlotFor(state, modelId) || !state.canCollabEdit() || !hasRoomPropertyApi()) return;
  const { entityId, psetName, type } = mutation;
  if (!psetName || view.isDeleted(entityId)) return;
  const store = getModelForRef(state, modelId)?.ifcDataStore;
  if (!store || !pathForEntity(store, entityId)) return;

  if (PROPERTY_MUTATION_TYPES.has(type)) {
    mirrorPropertySetInDoc(session.doc, store, view, entityId, psetName);
  } else if (QUANTITY_MUTATION_TYPES.has(type)) {
    mirrorQuantitySetInDoc(session.doc, store, view, entityId, psetName, roomUnitsOf(store), namedUnitsOf(store));
  }
}
