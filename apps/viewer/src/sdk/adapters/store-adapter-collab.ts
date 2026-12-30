/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { wallDependency } from '@/lib/collab/room-hosted.js';
import { hostedParts } from '@/lib/collab/room-hosted-parts.js';
import { stepString } from '@ifc-lite/data';
import { noteSentTogether } from '@/lib/collab/sent-edits.js';
import { StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { EntityRef } from '@ifc-lite/sdk';
import { attributeNamesForStore, referenceAttributeSlotsForStore } from '@/lib/collab/schema-attribute-names.js';
import {
  encodeRoomAttributeValue,
  normalizeStepRealAttribute,
  referencedExpressIds,
  withStepReferences,
  type ReferenceTraversalBudget,
} from '@/lib/collab/entity-reference-wire.js';
import { entityForPath, pathForEntity, pathForGuid, unregisterEntityPath } from '@/lib/collab/entity-paths.js';
import { omitFileRecordSlot } from '@/lib/collab/file-records.js';
import { rememberRoomAttributes } from '@/lib/collab/room-attribute-restore.js';
import { mirrorTreeMoves } from '@/lib/collab/room-tree-moves.js';
import { treeBefore } from '@/lib/collab/tree-relations.js';
import { getMutationViewForModel, normalizeMutationModelId } from './mutation-view.js';
import type { StoreApi } from './types.js';

// Bounds for what an edit pulls in from the file. Records of the session are not counted: they are all to be
// published, and one step can add thousands (#14743). Each of their values keeps its own bound.
const MAX_SOURCE_REFERENCE_ENTITIES = 10_000;
const MAX_SOURCE_REFERENCE_WORK = 10_000;
/** How far the file's own records are followed. Past that, an attribute of one that refers further is left out. */
const MAX_FILE_RECORDS = 2_000;
const MAX_FILE_REFERENCES = 5_000;

export function initialRoomAttributes(
  dataStore: IfcDataStore,
  type: string,
  names: readonly string[],
  values: unknown[],
  resolvePath?: (expressId: number) => string | null,
  budget?: ReferenceTraversalBudget,
): Record<string, unknown> {
  const attributes: Record<string, unknown> = {};
  const referenceSlots = referenceAttributeSlotsForStore(dataStore, type);
  values.forEach((value, index) => {
    const name = names[index];
    if (name && name !== 'GlobalId' && value !== undefined) {
      attributes[`bsi::ifc::prop::${name}`] = encodeRoomAttributeValue(
        dataStore, normalizeStepRealAttribute(type, name, value === '$' ? null : value), referenceSlots[index] ?? false, resolvePath, budget,
      );
    }
  });
  return attributes;
}

interface MaterializedEntry {
  expressId: number;
  type: string;
  names: readonly string[];
  values: unknown[];
  roomKey: string;
  /** Present only for a source-store record, never an overlay entity. */
  sourceExpressId?: number;
  /** The attributes that were edited here. */
  edited: ReadonlyMap<number, unknown>;
}

function availableSyntheticRoomKey(
  dataStore: IfcDataStore,
  expressId: number,
  claimedPaths: ReadonlySet<string>,
): string {
  for (let suffix = 0; suffix <= MAX_SOURCE_REFERENCE_ENTITIES; suffix++) {
    const roomKey = `ifc-lite-ref-${expressId}${suffix === 0 ? '' : `-${suffix}`}`;
    const path = pathForGuid(dataStore, roomKey);
    const owner = entityForPath(dataStore, path);
    if (dataStore.entities.getExpressIdByGlobalId(roomKey) < 0
      && (owner === null || owner === expressId) && !claimedPaths.has(path)) return roomKey;
  }
  throw new Error(`bim.store: no source room path available after ${MAX_SOURCE_REFERENCE_ENTITIES} attempts`);
}

function roomKeyForOverlay(
  dataStore: IfcDataStore,
  entry: Omit<MaterializedEntry, 'roomKey' | 'edited'>,
  claimedPaths: ReadonlySet<string>,
): string {
  const globalId = entry.names[0] === 'GlobalId' && typeof entry.values[0] === 'string'
    ? entry.values[0]
    : null;
  if (!globalId) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const roomKey = `ifc-lite-store-${crypto.randomUUID()}`;
      const path = pathForGuid(dataStore, roomKey);
      if (entityForPath(dataStore, path) === null && !claimedPaths.has(path)) return roomKey;
    }
    throw new Error('bim.store: could not allocate a unique room identity');
  }
  const owner = entityForPath(dataStore, pathForGuid(dataStore, globalId));
  if ((owner !== null && owner !== entry.expressId) || claimedPaths.has(pathForGuid(dataStore, globalId))) {
    throw new Error(`bim.store: room path for GlobalId "${globalId}" is already owned`);
  }
  return globalId;
}

/** Whether `value` holds more than `limit` items, at any depth. */
function isLongerThan(value: unknown, limit: number): boolean {
  let left = limit;
  const count = (item: unknown): boolean => --left < 0 || (Array.isArray(item) && item.some(count));
  return count(value);
}

/** Whether the room has, or is about to get, everything that `value` of a file record refers to. */
function hasAllItRefersTo(value: unknown, resolvePath: (expressId: number) => string | null): boolean {
  if (isLongerThan(value, MAX_FILE_REFERENCES)) return false;
  for (const expressId of referencedExpressIds(value, true)) if (!resolvePath(expressId)) return false;
  return true;
}

/** Shell registration failed (collaboration not ready yet), distinct from an explicit attribute or move refusal. */
class RoomShellUnavailableError extends Error {}

/** Materialize every unregistered reference before an outbound store mutation is published. */
export function ensureSourceRoomEntities(
  store: StoreApi,
  modelId: string,
  editor: StoreEditor,
  roots: Iterable<number>,
  dataStore: IfcDataStore,
  pendingOverride?: {
    expressId: number;
    index: number;
    value: Parameters<StoreEditor['setPositionalAttribute']>[2];
  },
  /** Creation metadata shares the graph's transaction and shell rollback. */
  afterPublish?: () => void,
  /** Called when publication fails for a reason other than an unavailable shell. */
  onRefusal?: (error: unknown) => void,
): boolean {
  const pending = Array.from(roots), further: number[] = [];
  const visited = new Set<number>();
  let sourceCount = 0;
  const candidates = new Map<number, string>();
  const claimedPaths = new Set<string>();
  const entries: MaterializedEntry[] = [];
  const budget: ReferenceTraversalBudget = { remainingNodes: MAX_SOURCE_REFERENCE_WORK };
  const mutationView = getMutationViewForModel(store, modelId);
  let fileRecords = 0, fileReferences = 0;
  while (pending.length > 0 || further.length > 0) {
    // What only the file's own records refer to comes last, nearest first, and ends at a limit instead of failing.
    const needed = pending.length > 0, expressId = needed ? pending.pop() : further.shift();
    if (expressId === undefined || visited.has(expressId)) continue;
    if (!needed && fileRecords >= MAX_FILE_RECORDS) break;
    visited.add(expressId);
    const overlay = editor.getNewEntity(expressId);
    if (!overlay && ++sourceCount > MAX_SOURCE_REFERENCE_ENTITIES) {
      throw new Error(`bim.store: source reference graph exceeds ${MAX_SOURCE_REFERENCE_ENTITIES} entities`);
    }
    if (pathForEntity(dataStore, expressId) || dataStore.entities.getGlobalId(expressId)) continue;
    const entity = overlay ?? dataStore.getEntity?.(expressId);
    if (!entity) continue;
    const names = attributeNamesForStore(dataStore, entity.type);
    const referenceSlots = referenceAttributeSlotsForStore(dataStore, entity.type);
    const edited = new Map<number, unknown>(mutationView?.getPositionalMutationsForEntity(expressId) ?? []);
    if (pendingOverride?.expressId === expressId) edited.set(pendingOverride.index, pendingOverride.value);
    // The parser gives a reference as a bare number; skip slots already replaced by an edit
    // and omit IfcOwnerHistory reference slots (people, organisations, applications) (#14903).
    const values: unknown[] = overlay ? [...entity.attributes]
      : entity.attributes.map((value, index) => {
        if (edited.has(index)) return edited.get(index);
        const mayRefer = referenceSlots[index] ?? false;
        if (omitFileRecordSlot(entity.type, mayRefer)) return undefined;
        return value === '$' ? stepString('$') : withStepReferences(value, mayRefer, budget);
      });
    for (const [index, value] of edited) values[index] = value;
    const base = { expressId, type: entity.type, names, values };
    const roomKey = overlay
      ? roomKeyForOverlay(dataStore, base, claimedPaths)
      : availableSyntheticRoomKey(dataStore, expressId, claimedPaths);
    const path = pathForGuid(dataStore, roomKey);
    candidates.set(expressId, path);
    claimedPaths.add(path);
    entries.push({
      ...base,
      roomKey,
      edited,
      ...(overlay ? {} : { sourceExpressId: expressId }),
    });
    if (!overlay) fileRecords += 1;
    values.forEach((value, index) => {
      const mayRefer = referenceSlots[index] ?? false;
      if (overlay || edited.has(index)) return pending.push(...referencedExpressIds(value, mayRefer, new Set(), overlay ? undefined : budget));
      if (!mayRefer || isLongerThan(value, MAX_FILE_REFERENCES - fileReferences)) return;
      const found = referencedExpressIds(value, true);
      fileReferences += found.size;
      further.push(...found);
    });
  }
  const resolvePath = (expressId: number) => candidates.get(expressId) ?? pathForEntity(dataStore, expressId);
  for (const { sourceExpressId, type, names, values, edited } of entries) {
    if (sourceExpressId === undefined) continue;
    // A list without some of its items is another list, so such an attribute goes as a whole.
    referenceAttributeSlotsForStore(dataStore, type).forEach((mayRefer, index) => {
      if (!mayRefer) return;
      if (!edited.has(index)) {
        if (!hasAllItRefersTo(values[index], resolvePath)) values[index] = undefined;
        return;
      }
      // An edit is never left out: it goes to the room, however long, or the step is refused.
      for (const id of referencedExpressIds(values[index], true)) {
        if (!resolvePath(id)) throw new Error(`bim.store: ${names[index]} of #${sourceExpressId} refers to #${id}, which does not exist`);
      }
    });
  }
  // Encode every value before publishing any shell. A value that is too large cannot
  // leave a partially materialized room graph behind.
  const encoded = entries.map((entry) => initialRoomAttributes(
    dataStore, entry.type, entry.names, entry.values, resolvePath,
  ));
  const publish = (): boolean => {
    const registered: number[] = [];
    try {
      const session = store.getState().collabSession;
      const entities = dataStore.sharedFile && session ? session.doc.getMap('entities') : null, types = entries.map(entry => entry.type);
      const parts = entities ? hostedParts(types, entries.map(entry => candidates.get(entry.expressId)), encoded) : [{ rows: [...entries.keys()], hosted: false }];
      for (const { rows, hosted } of parts) {
        const host = entities ? wallDependency(entities, rows.map(row => types[row]), rows.map(row => encoded[row]), hosted) : undefined;
        for (const row of rows) {
          const entry = entries[row];
          store.getState().mirrorEntityCreate(modelId, entry.expressId, entry.type, entry.roomKey, null, {}, entry.sourceExpressId, host);
          if (pathForEntity(dataStore, entry.expressId) !== candidates.get(entry.expressId)) {
            throw new RoomShellUnavailableError('A room entity shell was not registered');
          }
          registered.push(entry.expressId);
        }
        for (const row of rows) {
          for (const [name, value] of Object.entries(encoded[row])) {
            if (store.getState().mirrorAttributeEdit(modelId, entries[row].expressId, name, value) === false) {
              throw new Error(`A room attribute edit on #${entries[row].expressId}.${name} was not published`);
            }
          }
        }
      }
      afterPublish?.();
      return true;
    } catch (error) {
      // Yjs transactions do not roll back on throw. Remove this call's new
      // shells before the outer transaction notifies peers, then release paths.
      const published = new Set([...registered, ...entries.filter(entry =>
        pathForEntity(dataStore, entry.expressId) === candidates.get(entry.expressId)).map(entry => entry.expressId)]);
      for (const expressId of [...published].reverse()) {
        store.getState().mirrorEntityRemove(modelId, expressId);
        unregisterEntityPath(dataStore, expressId);
      }
      if (!(error instanceof RoomShellUnavailableError)) onRefusal?.(error);
      console.error('[collab] room graph publication refused', error);
      return false;
    }
  };
  const session = store.getState().collabSession;
  return noteSentTogether(() => session ? session.transact(publish) : publish(), (published) => published);
}

/**
 * Write a positional attribute in a shared room, keeping the local overlay, the room record and any moved tree edges
 * together: if publishing the attribute or moving the edges is refused, all three stay as they were.
 */
export function setSharedPositionalAttribute(
  store: StoreApi,
  ref: EntityRef,
  index: number,
  value: Parameters<StoreEditor['setPositionalAttribute']>[2],
  editor: StoreEditor,
  dataStore: IfcDataStore,
  type: string | undefined,
  name: string | undefined,
): void {
  const mayRefer = type ? (referenceAttributeSlotsForStore(dataStore, type)[index] ?? false) : false;
  const view = editor.getMutationView();
  const tree = treeBefore(dataStore, view, [ref.expressId]);
  const wasMaterialized = pathForEntity(dataStore, ref.expressId) !== null;
  const referenced = referencedExpressIds(value, mayRefer);
  referenced.add(ref.expressId);
  const prepared = view.prepareAtomic((draft) => {
    new StoreEditor(dataStore, draft).setPositionalAttribute(ref.expressId, index, value);
  }, 'edit');
  prepared.commit();
  let refusal: unknown;
  let published: boolean;
  try {
    published = ensureSourceRoomEntities(
      store, ref.modelId, editor, referenced, dataStore,
      { expressId: ref.expressId, index, value },
      () => {
        if (!name) return;
        const state = store.getState();
        const putBack = wasMaterialized ? rememberRoomAttributes(state.collabSession, dataStore, ref.expressId) : null;
        let takeBackMoves = () => {};
        try {
          if (wasMaterialized) {
            const ok = state.mirrorAttributeEdit(
              ref.modelId,
              ref.expressId,
              `bsi::ifc::prop::${name}`,
              encodeRoomAttributeValue(dataStore, value ?? null, mayRefer),
            );
            if (ok === false) {
              throw new Error(`bim.store.setPositionalAttribute: the edit on #${ref.expressId}.${name} could not be published to the room`);
            }
          }
          takeBackMoves = mirrorTreeMoves(state, normalizeMutationModelId(state, ref.modelId), dataStore, view, tree);
        } catch (error) {
          try { takeBackMoves(); }
          catch (restoreError) { console.error('could not take back where the moved elements belong', restoreError); }
          putBack?.();
          throw error;
        }
      },
      (error) => { refusal = error; },
    );
  } catch (error) {
    prepared.rollback();
    throw error;
  }
  if (!published && refusal !== undefined) {
    prepared.rollback();
    throw refusal;
  }
}
