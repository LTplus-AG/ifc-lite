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
  'DELETE_QUANTITY_SET',
]);

const DETACH_SET_TYPES = new Set<Mutation['type']>([
  'DETACH_PROPERTY_SET',
  'DETACH_QUANTITY_SET',
]);

export interface DetachedSetTarget {
  globalId: string;
  expressId?: number;
}

export interface TouchedSetDelta {
  names: Set<string>;
  wholeSet: boolean;
  detaches: DetachedSetTarget[];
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

/** The members `session` was sent for `mutation`; undefined when it did not get them this way. */
export function publishedMetadataNames(mutation: Mutation, session: Session): readonly string[] | undefined {
  const record = publishedMetadata.get(mutation);
  return record?.session === tokenOf(session) ? record.names : undefined;
}
export const rememberPublishedMetadata = (mutation: Mutation, session: Session, names: readonly string[]): void => {
  publishedMetadata.set(mutation, { session: tokenOf(session), names });
};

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

function matchesDetachedSet(
  set: { name: string; globalId?: string; expressId?: number },
  mutation: Mutation,
): boolean {
  if (mutation.setExpressId !== undefined && typeof set.expressId === 'number') {
    return set.expressId === mutation.setExpressId;
  }
  return mutation.setGlobalId !== undefined
    && set.name === mutation.psetName
    && set.globalId === mutation.setGlobalId;
}

function sourceSetsForEntity(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  entityId: number,
  kind: 'property' | 'quantity',
): Array<{ name: string; globalId?: string; expressId?: number; members: ReadonlyArray<{ name: string }> }> {
  const baseId = view.resolveBaseEntityId(entityId);
  if (kind === 'property') {
    const sets = dataStore.onDemandPropertyMap && dataStore.onDemandPropertyMap.size > 0
      ? extractPropertiesOnDemand(dataStore, baseId, view, entityId)
      : (dataStore.getProperties?.(baseId) ?? dataStore.properties?.getForEntity(baseId) ?? []);
    return sets.map((set) => ({
      name: set.name,
      globalId: set.globalId,
      expressId: 'expressId' in set && typeof set.expressId === 'number' ? set.expressId : undefined,
      members: set.properties,
    }));
  }
  const sets = dataStore.onDemandQuantityMap && dataStore.onDemandQuantityMap.size > 0
    ? extractQuantitiesOnDemand(dataStore, baseId, view)
    : (dataStore.getQuantities?.(baseId) ?? dataStore.quantities?.getForEntity(baseId) ?? []);
  return sets.map((set) => ({
    name: set.name,
    globalId: set.globalId,
    expressId: 'expressId' in set && typeof set.expressId === 'number' ? set.expressId : undefined,
    members: set.quantities,
  }));
}

function isDetachedInSnapshot(
  set: { globalId?: string; expressId?: number },
  snapshot: SetOverlaySnapshot | undefined,
): boolean {
  if (!snapshot) return false;
  if (snapshot.masked) return true;
  if (set.expressId !== undefined && snapshot.detachedRecords?.some(([, id]) => id === set.expressId)) {
    return true;
  }
  return set.globalId !== undefined && (snapshot.detachedGlobalIds?.includes(set.globalId) ?? false);
}

/**
 * Collect only member names whose effective first owner changes when this
 * `DETACH_*` removes its targeted source set(s). Shared keys already owned by
 * an earlier surviving namesake set stay untouched so peer entries and earlier
 * unsent local edits are never overwritten or falsely credited as sent.
 */
function detachedAffectedNames(
  mutation: Mutation,
  sets: ReadonlyArray<{ name: string; globalId?: string; expressId?: number; members: ReadonlyArray<{ name: string }> }>,
): Set<string> {
  const names = new Set<string>();
  const before = mutation.setOverlay?.before;
  if (!mutation.psetName || before?.masked) return names;
  const beforeEntries = new Map<string, { operation?: string }>(before?.entries ?? []);
  const visibleBefore = sets.filter((set) => set.name === mutation.psetName && !isDetachedInSnapshot(set, before));
  const earlierCounts = new Map<string, number>();
  let survivingCount = 0;
  for (const set of visibleBefore) {
    if (matchesDetachedSet(set, mutation)) {
      for (const member of set.members) {
        const earlier = earlierCounts.get(member.name) ?? 0;
        const entry = beforeEntries.get(`${mutation.entityId}:${mutation.psetName}:${member.name}`);
        const shadowed = entry?.operation === 'DELETE' ? earlier >= 2 : earlier >= 1;
        if (!shadowed) names.add(member.name);
      }
    } else {
      survivingCount++;
      const seenInSet = new Set<string>();
      for (const member of set.members) {
        if (seenInSet.has(member.name)) continue;
        seenInSet.add(member.name);
        earlierCounts.set(member.name, (earlierCounts.get(member.name) ?? 0) + 1);
      }
    }
  }
  if (survivingCount === 0 && before) collectSnapshotNames(before, names);
  return names;
}

/**
 * Determine the exact member names touched by one metadata mutation.
 * A single-member mutation names only `propName`; a targeted `DETACH_*` names
 * only members of the detached source set (`setExpressId` / `setGlobalId`) whose
 * effective first owner changes; a by-name whole-set mutation names its
 * payload/snapshot and matching base-file members.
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
  if (DETACH_SET_TYPES.has(mutation.type)) {
    if (mutation.psetName && dataStore) {
      return detachedAffectedNames(mutation, sourceSetsForEntity(dataStore, view, mutation.entityId, kind));
    }
    return names;
  }
  collectRowNames(mutation.newValue, names);
  collectRowNames(mutation.oldValue, names);
  collectSnapshotNames(mutation.setOverlay?.before, names);
  collectSnapshotNames(mutation.setOverlay?.after, names);
  if (WHOLE_SET_DELETE_TYPES.has(mutation.type) && mutation.psetName && dataStore) {
    for (const set of sourceSetsForEntity(dataStore, view, mutation.entityId, kind)) {
      if (set.name === mutation.psetName) {
        for (const member of set.members) names.add(member.name);
      }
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
  detach?: DetachedSetTarget,
): void {
  let bySet = map.get(entityId);
  if (!bySet) map.set(entityId, bySet = new Map());
  let delta = bySet.get(setName);
  if (!delta) bySet.set(setName, delta = { names: new Set(), wholeSet: false, detaches: [] });
  for (const name of names) delta.names.add(name);
  if (wholeSet) delta.wholeSet = true;
  if (detach) delta.detaches.push(detach);
}

/** Collect every touched property/quantity member since `beforeSeen`, or of just `mutations`, on live entities. */
export function collectOverlayMetadataDelta(
  view: MutablePropertyView,
  beforeSeen: ReadonlySet<string>,
  dataStore?: IfcDataStore,
  mutations: readonly Mutation[] = view.getMutations(),
): OverlayMetadataDelta {
  const entityIds = new Set<number>();
  const propertySets = new Map<number, Map<string, TouchedSetDelta>>();
  const quantitySets = new Map<number, Map<string, TouchedSetDelta>>();
  const entries: Array<{ mutation: Mutation; names: readonly string[] }> = [];

  for (const mutation of mutations) {
    if (beforeSeen.has(mutation.id)) continue;
    const { entityId, psetName, type } = mutation;
    if (!psetName || view.isDeleted(entityId)) continue;
    const isDetach = DETACH_SET_TYPES.has(type);
    const wholeSet = mutation.propName === undefined && !isDetach;
    const detach = isDetach && mutation.setGlobalId !== undefined
      ? { globalId: mutation.setGlobalId, ...(mutation.setExpressId !== undefined ? { expressId: mutation.setExpressId } : {}) }
      : undefined;
    if (PROPERTY_MUTATION_TYPES.has(type)) {
      const names = touchedNamesForMutation(mutation, view, dataStore, 'property');
      recordTouchedSet(propertySets, entityId, psetName, names, wholeSet, detach);
      entityIds.add(entityId);
      entries.push({ mutation, names: [...names] });
    } else if (QUANTITY_MUTATION_TYPES.has(type)) {
      const names = touchedNamesForMutation(mutation, view, dataStore, 'quantity');
      recordTouchedSet(quantitySets, entityId, psetName, names, wholeSet, detach);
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
  store: Pick<StoreApi, 'getState'>,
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
      if (outcome.held) {
        for (const detach of touched.detaches) {
          sent(entityId, {
            kind: 'property-set-detach',
            set: psetName,
            globalId: detach.globalId,
            ...(detach.expressId !== undefined ? { expressId: detach.expressId } : {}),
          });
        }
      }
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
      if (outcome.held) {
        for (const detach of touched.detaches) {
          sent(entityId, {
            kind: 'quantity-set-detach',
            set: qsetName,
            globalId: detach.globalId,
            ...(detach.expressId !== undefined ? { expressId: detach.expressId } : {}),
          });
        }
      }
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
