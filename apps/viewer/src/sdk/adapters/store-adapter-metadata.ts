/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared-room mirroring and undo/redo replay for property-set and quantity-set
 * changes written inside modelling overlay commits (`syncLayoutEdit`,
 * `updateRoomOutline`, `addRooms`, `splitInViewer`, etc.) (#14971).
 */

import type { CollabSession } from '@ifc-lite/collab';
import type { MutablePropertyView, Mutation, SetOverlaySnapshot } from '@ifc-lite/mutations';
import { extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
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

const WHOLE_SET_DELETE_TYPES = new Set<Mutation['type']>([
  'DELETE_PROPERTY_SET',
  'DETACH_PROPERTY_SET',
  'DELETE_QUANTITY_SET',
  'DETACH_QUANTITY_SET',
]);

export interface TouchedSetDelta {
  names: Set<string>;
  wholeSet: boolean;
}

export interface OverlayMetadataDelta {
  /** Entity IDs with at least one property-set or quantity-set change to publish. */
  entityIds: ReadonlySet<number>;
  propertySets: ReadonlyMap<number, ReadonlyMap<string, TouchedSetDelta>>;
  quantitySets: ReadonlyMap<number, ReadonlyMap<string, TouchedSetDelta>>;
  /** Each metadata mutation paired with the exact member names it touched. */
  entries: ReadonlyArray<{ mutation: Mutation; names: readonly string[] }>;
}

interface PublishedMetadataRecord {
  session: symbol;
  names: readonly string[];
}

const publishedMetadata = new WeakMap<Mutation, PublishedMetadataRecord>();
const sessionTokens = new WeakMap<Session, symbol>();
function tokenOf(session: Session): symbol {
  let token = sessionTokens.get(session);
  if (!token) sessionTokens.set(session, token = Symbol('overlay-metadata-session'));
  return token;
}

function collectRowNames(value: unknown, out: Set<string>): void {
  if (!Array.isArray(value)) return;
  for (const row of value) {
    const name = (row as { name?: unknown } | null)?.name;
    if (typeof name === 'string') out.add(name);
  }
}

function collectSnapshotNames(snapshot: SetOverlaySnapshot | undefined, out: Set<string>): void {
  if (!snapshot) return;
  if (snapshot.kind === 'property') {
    for (const prop of snapshot.created?.properties ?? []) out.add(prop.name);
  } else {
    for (const qty of snapshot.created?.quantities ?? []) out.add(qty.name);
  }
  const prefix = `${snapshot.entityId}:${snapshot.setName}:`;
  for (const [key] of snapshot.entries) {
    if (key.startsWith(prefix)) out.add(key.slice(prefix.length));
  }
}

/**
 * Determine the exact member names touched by one metadata mutation.
 * A single-member mutation names only `propName`; a whole-set mutation names
 * the members in its payload/snapshots and (for a whole-set delete/detach) the
 * sender's own base-file members for that set — never unreadable peer entries.
 */
function touchedNamesForMutation(
  mutation: Mutation,
  view: MutablePropertyView,
  dataStore: IfcDataStore | undefined,
  kind: 'property' | 'quantity',
): Set<string> {
  const names = new Set<string>();
  if (mutation.propName !== undefined) {
    names.add(mutation.propName);
    return names;
  }
  collectRowNames(mutation.newValue, names);
  collectRowNames(mutation.oldValue, names);
  collectSnapshotNames(mutation.setOverlay?.before, names);
  collectSnapshotNames(mutation.setOverlay?.after, names);
  if (WHOLE_SET_DELETE_TYPES.has(mutation.type) && mutation.psetName && dataStore) {
    const baseId = view.resolveBaseEntityId(mutation.entityId);
    if (kind === 'property') {
      const sets = dataStore.properties?.getForEntity(baseId) ?? extractPropertiesOnDemand(dataStore, baseId);
      for (const set of sets) if (set.name === mutation.psetName) for (const p of set.properties) names.add(p.name);
    } else {
      const sets = dataStore.getQuantities?.(baseId) ?? dataStore.quantities?.getForEntity(baseId) ?? extractQuantitiesOnDemand(dataStore, baseId);
      for (const set of sets) if (set.name === mutation.psetName) for (const q of set.quantities) names.add(q.name);
    }
  }
  return names;
}

function recordTouchedSet(
  map: Map<number, Map<string, TouchedSetDelta>>,
  entityId: number,
  setName: string,
  names: ReadonlySet<string>,
  wholeSet: boolean,
): void {
  let bySet = map.get(entityId);
  if (!bySet) map.set(entityId, bySet = new Map());
  let delta = bySet.get(setName);
  if (!delta) bySet.set(setName, delta = { names: new Set(), wholeSet: false });
  for (const name of names) delta.names.add(name);
  if (wholeSet) delta.wholeSet = true;
}

/** Collect every touched property/quantity member since `beforeSeen` on live entities. */
export function collectOverlayMetadataDelta(
  view: MutablePropertyView,
  beforeSeen: ReadonlySet<string>,
  dataStore?: IfcDataStore,
): OverlayMetadataDelta {
  const entityIds = new Set<number>();
  const propertySets = new Map<number, Map<string, TouchedSetDelta>>();
  const quantitySets = new Map<number, Map<string, TouchedSetDelta>>();
  const entries: Array<{ mutation: Mutation; names: readonly string[] }> = [];

  for (const mutation of view.getMutations()) {
    if (beforeSeen.has(mutation.id)) continue;
    const { entityId, psetName, type } = mutation;
    if (!psetName || view.isDeleted(entityId)) continue;
    const wholeSet = mutation.propName === undefined;
    if (PROPERTY_MUTATION_TYPES.has(type)) {
      const names = touchedNamesForMutation(mutation, view, dataStore, 'property');
      recordTouchedSet(propertySets, entityId, psetName, names, wholeSet);
      entityIds.add(entityId);
      entries.push({ mutation, names: [...names] });
    } else if (QUANTITY_MUTATION_TYPES.has(type)) {
      const names = touchedNamesForMutation(mutation, view, dataStore, 'quantity');
      recordTouchedSet(quantitySets, entityId, psetName, names, wholeSet);
      entityIds.add(entityId);
      entries.push({ mutation, names: [...names] });
    }
  }

  return { entityIds, propertySets, quantitySets, entries };
}

/**
 * Publish touched property/quantity changes from an overlay delta inside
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
    for (const [psetName, touched] of sets) {
      const outcome = mirrorPropertySetInDoc(session.doc, dataStore, view, entityId, psetName, touched.names, saved);
      for (const name of outcome.names) sent(entityId, { kind: 'property', set: psetName, name });
      if (touched.wholeSet && outcome.held) sent(entityId, { kind: 'property-set', set: psetName });
    }
  }

  for (const [entityId, sets] of delta.quantitySets) {
    if (!pathForEntity(dataStore, entityId)) {
      throw new Error(`bim.store: the ${label} quantity edit on #${entityId} could not be published to the room`);
    }
    for (const [qsetName, touched] of sets) {
      const outcome = mirrorQuantitySetInDoc(session.doc, dataStore, view, entityId, qsetName, touched.names, units, namedUnits, saved);
      for (const name of outcome.names) sent(entityId, { kind: 'quantity', set: qsetName, name });
      if (touched.wholeSet && outcome.held) sent(entityId, { kind: 'quantity-set', set: qsetName });
    }
  }

  const token = tokenOf(session);
  for (const { mutation, names } of delta.entries) publishedMetadata.set(mutation, { session: token, names });
}

/**
 * Mirror the post-undo or post-redo effective state of only the member names
 * touched by a metadata mutation published into the same live session.
 */
export function mirrorMetadataReplayStep(
  state: ViewerState,
  modelId: string,
  view: MutablePropertyView,
  mutation: Mutation,
): void {
  const session = state.collabSession;
  const record = session ? publishedMetadata.get(mutation) : undefined;
  if (!session || !record || record.session !== tokenOf(session)) return;
  if (!roomSlotFor(state, modelId) || !state.canCollabEdit() || !hasRoomPropertyApi()) return;
  const { entityId, psetName, type } = mutation;
  if (!psetName || view.isDeleted(entityId)) return;
  const store = getModelForRef(state, modelId)?.ifcDataStore;
  if (!store || !pathForEntity(store, entityId)) return;

  const touched = new Set(record.names);
  if (PROPERTY_MUTATION_TYPES.has(type)) {
    mirrorPropertySetInDoc(session.doc, store, view, entityId, psetName, touched);
  } else if (QUANTITY_MUTATION_TYPES.has(type)) {
    mirrorQuantitySetInDoc(session.doc, store, view, entityId, psetName, touched, roomUnitsOf(store), namedUnitsOf(store));
  }
}
