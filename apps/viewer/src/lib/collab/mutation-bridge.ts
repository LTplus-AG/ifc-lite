/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mirror local edits into the room and apply remote Yjs changes directly to
 * the slot's mutation view. Skipping undo-tracked actions prevents echoes
 * and keeps remote changes out of local undo history. The caller injects
 * the lazy-loaded collab runtime. Paths match seedFromStep (#4444).
 */

import { CARRY_KEY } from './placement-carry';
export { propertyValueTypeFor } from './property-type';
import { validatePropertyDataType } from '@ifc-lite/export';
import { PropertyValueType } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { CollabSession, CreateEntityOptions, LocalPlacement, QuantityDeclaration } from '@ifc-lite/collab';
import { noteDeletedRoomEntity } from './deleted-room-entities';
import { entityForPath, pathForEntity } from './entity-paths';
import { remoteEntityDefinition } from './remote-entity-definition';
import { listAttributeSlotsForStore, roomAttributeEntityType, roomSlotAttributeValue } from './schema-attribute-names';
import { decodeRoomSlotValue } from './entity-reference-wire';
import { refusedReferenceListText, rememberRoomList, roomAttributeEdit } from './attribute-edit-wire';
import { attemptNewElement, guardTombstonedWrites, type TombstoneGuardHandlers } from './remote-write-guard';
import type { ReplacedSetValues } from './remote-set-delete';
import {
  isSameIfcClassAttribute,
  isUnchangedRemoteAttribute,
  isUnchangedRemoteClassAttribute,
  isUnchangedRemoteStructuredAttribute,
  resolveRemoteAttributeSlot,
  type RemoteAttributePrevious,
} from './remote-structured-noop';
export {
  isUnchangedRemoteAttribute,
  isUnchangedRemoteClassAttribute,
  isUnchangedRemoteStructuredAttribute,
  type RemoteAttributePrevious,
};
import { attachQuantityTypesObserver, dispatchNewEntitySets, dispatchSetEvent, hasEntitySets } from './remote-apply-sets';
import { replayEarlier, wholeSetEvents, type RoomChangeEvent } from './remote-set-events';

/** The slice of the collab runtime this bridge needs (injected, never eager-imported). */
export interface CollabDocApi {
  hasEntity(doc: CollabSession['doc'], path: string): boolean;
  setPropertyValue(
    doc: CollabSession['doc'],
    path: string,
    pset: string,
    prop: string,
    value: { type: string; value: string | number | boolean | null; unit?: string; source?: string },
  ): void;
  deletePropertyValue(doc: CollabSession['doc'], path: string, pset: string, prop: string): boolean;
  setAttribute(doc: CollabSession['doc'], path: string, name: string, value: unknown): void;
  deleteAttribute(doc: CollabSession['doc'], path: string, name: string): boolean;
  /** Write an entity's local placement (the IFCX-native `usd::xformop` attribute). */
  setEntityPlacement(doc: CollabSession['doc'], path: string, placement: LocalPlacement): void;
  /** Tombstone an entity (Yjs preserves it as a delete; observers see a `delete`). */
  deleteEntity(doc: CollabSession['doc'], path: string): boolean;
  /** Create an entity node (idempotent). Used to mirror a local addElement. */
  createEntity(doc: CollabSession['doc'], path: string, options?: CreateEntityOptions): void;
  /** The `usd::xformop` attribute key, so the inbound observer can route it to `onPlacement`. */
  XFORMOP_KEY: string;
  getEntityPlacement?(doc: CollabSession['doc'], path: string): LocalPlacement | null;
  /** Decode a `usd::xformop` attribute value back to a normalized placement (null if malformed). */
  placementFromXformOp(value: unknown): LocalPlacement | null;
  /** Read the room's type/unit declaration for a quantity at its current value, if any. */
  declaredQuantity?(doc: CollabSession['doc'], path: string, set: string, name: string, value: number): QuantityDeclaration | undefined;
  PROPERTY_TYPE_NAMES: Record<number, string>;
}
// ── value conversion ─────────────────────────────────────────────────────────

function toScalar(value: unknown): string | number | boolean | null {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  // Lists / refs collapse to a stable string form (full list CRDT is a follow-up).
  return Array.isArray(value) ? JSON.stringify(value) : String(value);
}

// ── outbound: local edit → CRDT ──────────────────────────────────────────────

export function mirrorProperty(
  api: CollabDocApi,
  session: CollabSession,
  store: IfcDataStore,
  entityId: number,
  pset: string,
  prop: string,
  value: unknown,
  valueType: PropertyValueType,
  dataType?: string,
  unit?: string,
): boolean {
  const path = pathForEntity(store, entityId);
  if (!path || !api.hasEntity(session.doc, path)) return false;
  const scalar = toScalar(value);
  const type = dataType === undefined ? api.PROPERTY_TYPE_NAMES[valueType] ?? 'IfcLabel'
    : validatePropertyDataType(scalar, dataType).dataType;
  const normalizedUnit = typeof unit === 'string' && unit.length > 0 ? unit : undefined;
  session.transact(() => {
    api.setPropertyValue(session.doc, path, pset, prop, {
      type,
      value: scalar,
      ...(normalizedUnit !== undefined ? { unit: normalizedUnit } : {}),
      source: 'manual',
    });
  });
  return true;
}

export function mirrorPropertyDelete(
  api: CollabDocApi,
  session: CollabSession,
  store: IfcDataStore,
  entityId: number,
  pset: string,
  prop: string,
): boolean {
  const path = pathForEntity(store, entityId);
  if (!path || !api.hasEntity(session.doc, path)) return false;
  session.transact(() => {
    api.deletePropertyValue(session.doc, path, pset, prop);
  });
  return true;
}

export function mirrorAttribute(
  api: CollabDocApi,
  session: CollabSession,
  store: IfcDataStore,
  entityId: number,
  attrName: string,
  value: unknown,
): boolean {
  const path = pathForEntity(store, entityId);
  if (!path || !api.hasEntity(session.doc, path)) return false;
  const type = remoteEntityDefinition(session.doc.getMap('entities').get(path))?.ifcClass ?? store.entities.getTypeName(entityId);
  const { key, value: encoded, olderKey } = roomAttributeEdit(store, entityId, type, attrName, value);
  session.transact(() => {
    api.setAttribute(session.doc, path, key, encoded);
    if (olderKey) api.deleteAttribute(session.doc, path, olderKey);
  });
  return true;
}

/**
 * Mirror a geometry placement edit (move / rotate) to the CRDT as the entity's
 * canonical `usd::xformop` attribute. Unlike property/attribute edits this is
 * the IFCX-native transform, so it round-trips through `snapshotToIfcx` and is
 * read back by `parseIfcxViewerModel` with no writer/parser change.
 */
export function mirrorPlacement(
  api: CollabDocApi,
  session: CollabSession,
  store: IfcDataStore,
  entityId: number,
  placement: LocalPlacement,
): boolean {
  const path = pathForEntity(store, entityId);
  if (!path || !api.hasEntity(session.doc, path)) return false;
  session.transact(() => {
    api.setEntityPlacement(session.doc, path, placement);
  });
  return true;
}

/** Mirror an entity deletion (tombstone) to the CRDT. */
export function mirrorEntityDelete(
  api: CollabDocApi,
  session: CollabSession,
  store: IfcDataStore,
  entityId: number,
): boolean {
  const path = pathForEntity(store, entityId);
  if (!path || !api.hasEntity(session.doc, path)) return false;
  noteDeletedRoomEntity(session.doc, path);
  session.transact(() => {
    api.deleteEntity(session.doc, path);
  });
  return true;
}

// ── inbound: remote CRDT change → local model ────────────────────────────────

export type ScalarValue = string | number | boolean | null;

/** Apply a room edit by IFC slot where possible. A received null clears the
 * slot (#4931) rather than revealing the stale value in the last snapshot. */
export function applyRemoteAttribute(
  view: MutablePropertyView, store: IfcDataStore, entityId: number,
  attrName: string, value: unknown, previous?: RemoteAttributePrevious,
): string | null {
  view.setAttributeSource(store);
  const slot = resolveRemoteAttributeSlot(view, store, entityId, attrName, value);
  const { plainName, entityType, index, sourceMixed, hasSlot } = slot;
  // A live retype can introduce a slot the original class did not have.
  if (hasSlot || (index >= 0 && view.getEntityTypeMutation(entityId) != null)) {
    const canonical = attrName.startsWith('bsi::ifc::prop::');
    const refusal = canonical ? refusedReferenceListText(store, entityType, index, value) : undefined;
    if (refusal !== undefined) {
      view.setAttribute(entityId, plainName, refusal);
      return null;
    }
    const referenceType = sourceMixed ? (id: number) => roomAttributeEntityType(store, view, id) : undefined;
    const decoded = decodeRoomSlotValue(store, entityType, index, value ?? null, referenceType);
    if (!decoded.ok) return decoded.reason;
    if (typeof decoded.value === 'string' && listAttributeSlotsForStore(store, entityType)[index]) {
      const edit = view.setAttribute(entityId, plainName, decoded.value);
      rememberRoomList(view, edit, value);
      return null;
    }
    const positional = roomSlotAttributeValue(store, entityType, index, decoded.value, canonical);
    const edit = view.setPositionalAttribute(entityId, index, positional as Parameters<MutablePropertyView['setPositionalAttribute']>[2]);
    if (Array.isArray(value)) rememberRoomList(view, edit, value);
    return null;
  }
  if (attrName === 'bsi::ifc::class') return isSameIfcClassAttribute(value, entityType) ? null : `no IFC slot for structured attribute ${plainName}`;
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    if (isUnchangedRemoteStructuredAttribute(view, store, entityId, attrName, value, previous)) return null;
    return `no IFC slot for structured attribute ${plainName}`;
  }
  view.setAttribute(entityId, plainName, String(value));
  return null;
}

/**
 * Every inbound handler is told WHICH model the edit belongs to: a room holds
 * one model per slot (#4444) and an expressId is meaningless without its
 * model. `modelId` is the viewer model whose store the path resolved against;
 * `entityId` is an expressId in that model's id space.
 */
export interface RemoteApplyHandlers extends TombstoneGuardHandlers {
  /** Read the same overlay that receives the inbound writes. */
  viewForModel?(modelId: string): MutablePropertyView | null;
  /** Apply a remote property write to the local view (no undo tracking). */
  onProperty(modelId: string, entityId: number, pset: string, prop: string, value: ScalarValue, type: PropertyValueType, dataType?: string, unit?: string): void;
  /** Apply a remote property deletion. */
  onPropertyDelete(modelId: string, entityId: number, pset: string, prop: string): void;
  /** Apply a remote attribute write. `previous` is set on Yjs `update` events (absent on `add`). */
  onAttribute(modelId: string, entityId: number, attrName: string, value: unknown, previous?: RemoteAttributePrevious): void;
  /**
   * Apply a remote placement (move / rotate) write. Receives the entity's full
   * new local placement decoded from `usd::xformop`; the handler reconciles it
   * against the entity's baseline to move the rendered mesh. Optional so older
   * callers keep working.
   */
  onPlacement?(modelId: string, entityId: number, placement: LocalPlacement): void;
  /** A peer tombstoned an entity — hide/remove its rendered mesh locally. */
  onEntityDelete?(modelId: string, entityId: number): void;
  /** Returns what writes the attributes, run once every new entity is there: they refer to each other in any order. */
  onEntityCreate?(target: RoomEntityTarget, entityPath: string, ifcClass: string,
    attributes: Readonly<Record<string, unknown>>, sourceExpressId?: number): (() => void) | null;
  /** The whole Pset vanished (or was replaced in one txn); `kept` carries
   *  replacement values when replaced so unchanged unsent edits do not emit a false loss notice. */
  onPsetDelete?(modelId: string, entityId: number, pset: string, kept?: ReplacedSetValues): void;
  /** Apply a remote quantity write with its room declaration, if any (#14971). */
  onQuantity?(modelId: string, entityId: number, qset: string, qty: string, value: number, declaration?: QuantityDeclaration): void;
  /** Apply a remote quantity deletion (#14971). */
  onQuantityDelete?(modelId: string, entityId: number, qset: string, qty: string): void;
  /** The whole quantity set vanished (or was replaced in one txn) (#14971, #15110). */
  onQsetDelete?(modelId: string, entityId: number, qset: string, kept?: ReplacedSetValues): void;
}

/** The model an inbound room path resolved to: its viewer id and its store. */
export interface RoomEntityTarget {
  modelId: string;
  store: IfcDataStore;
}

/**
 * Resolves a room entity path to the model it belongs to — the ROOM's model
 * for that path's slot, never whatever is active. A function, not a value,
 * because the target can change or not exist yet: a recipient's room models
 * are registered by the first reconstruct, which can land after the observer
 * is attached, and a captured store would keep resolving room paths against a
 * stale — possibly entirely unrelated — model. Returning `null` drops the
 * event.
 */
export type RoomEntityResolver = (entityPath: string) => RoomEntityTarget | null;

/**
 * Observe remote (non-local) Y.Doc edits and dispatch property/attribute
 * changes to `handlers`. Returns a teardown. Yjs deep-observe `path` is keyed
 * from the `entities` map root: `[entityPath, 'attributes']` for attributes and
 * `[entityPath, 'psets', psetName]` for property sets. `earlier`: what came before, applied first (#15607).
 */
export function attachRemoteApply(
  api: CollabDocApi,
  session: Pick<CollabSession, 'doc'>,
  resolve: RoomEntityResolver,
  unguardedHandlers: RemoteApplyHandlers,
  earlier: readonly RoomChangeEvent[] = [],
): () => void {
  const handlers = guardTombstonedWrites(unguardedHandlers); // #5187: refuse writes to local tombstones
  const entities = session.doc.getMap('entities');
  let dispatchedQuantitiesInTxn: Set<string> | null = null;
  let lastTxn: unknown = null;
  const noteDispatched = (txn: unknown, entityPath: string, qset: string, qty: string) => {
    if (txn !== lastTxn) { lastTxn = txn; dispatchedQuantitiesInTxn = new Set(); }
    dispatchedQuantitiesInTxn!.add(JSON.stringify([entityPath, qset, qty]));
  };

  const apply = (events: readonly RoomChangeEvent[], txn: { readonly local: boolean }): void => {
    for (const ev of events.length > 1 ? [...events.filter((e) => e.path.length === 0), ...events.filter((e) => e.path.length > 0)] : events) {
      const path = ev.path;
      // Handle top-level entity adds (two-pass so sibling refs resolve) and deletes on the `entities` root.
      if (path.length === 0) {
        const fill: Array<[RoomEntityTarget, string, (() => void)?]> = [];
        for (const [entityPath, change] of ev.changes.keys) {
          const hit = resolve(entityPath);
          if (!hit) continue;
          // An offline merge and undo can replace a space in one update. Yjs
          // reports only the root key. Keep the live identity and read its sets
          // after all sibling paths have been registered, just as for an add.
          if (change.action === 'update') {
            fill.push([hit, entityPath]);
            continue;
          }
          if (change.action === 'add' && handlers.onEntityCreate) {
            attemptNewElement(handlers, entityPath, () => {
              const definition = remoteEntityDefinition(entities.get(entityPath));
              const write = definition && handlers.onEntityCreate?.(hit, entityPath, definition.ifcClass,
                definition.attributes, definition.sourceExpressId);
              if (write) fill.push([hit, entityPath, write]);
            });
            continue;
          }
          if (change.action !== 'delete' || !handlers.onEntityDelete) continue;
          const id = entityForPath(hit.store, entityPath);
          if (id !== null) handlers.onEntityDelete(hit.modelId, id);
        }
        for (const [hit, entityPath, write] of fill) {
          attemptNewElement(handlers, entityPath, () => {
            write?.();
            const entity = entities.get(entityPath);
            if (!hasEntitySets(entity)) return;
            if (!write && remoteEntityDefinition(entity)?.ifcClass.toUpperCase() !== 'IFCSPACE') return;
            const id = entityForPath(hit.store, entityPath);
            if (id === null) return;
            const view = write ? null : unguardedHandlers.viewForModel?.(hit.modelId);
            if (!write && !view) return; // No live overlay to compare against yet.
            dispatchNewEntitySets(api, session.doc, handlers, entity, hit.modelId, id, entityPath,
              (ep, qset, qty) => noteDispatched(txn, ep, qset, qty), view ? { store: hit.store, view } : undefined);
          });
        }
        continue;
      }
      const entityPath = typeof path[0] === 'string' ? path[0] : undefined;
      if (!entityPath) continue;
      const hit = resolve(entityPath);
      if (!hit) continue;
      const { modelId, store } = hit;
      const entityId = entityForPath(store, entityPath);
      if (entityId === null) continue;
      const target = ev.target as { get(key: string): unknown };

      // The owner's accepted carry can arrive after the transform itself.
      if (path[1] === 'meta' && ev.changes.keys.has(CARRY_KEY)) {
        const placement = api.getEntityPlacement?.(session.doc, entityPath);
        if (placement) handlers.onPlacement?.(modelId, entityId, placement);
      } else if (path[1] === 'attributes' && path.length === 2) {
        for (const [attrName, change] of ev.changes.keys) {
          if (change.action === 'delete') continue;
          if (attrName === api.XFORMOP_KEY) {
            const placement = api.placementFromXformOp(target.get(attrName));
            if (placement && handlers.onPlacement) handlers.onPlacement(modelId, entityId, placement);
            continue;
          }
          // Preserve structured IFC values; the mutation view validates them against the schema.
          if (change.action === 'update') {
            handlers.onAttribute(modelId, entityId, attrName, target.get(attrName), { value: change.oldValue });
          } else {
            handlers.onAttribute(modelId, entityId, attrName, target.get(attrName));
          }
        }
      } else if (path[1] === 'psets' || path[1] === 'quantities') {
        dispatchSetEvent(api, session.doc, store, handlers, path, target, ev.changes, modelId, entityId, entityPath,
          (ep, qset, qty) => noteDispatched(txn, ep, qset, qty));
      }
    }
  };

  const observer = (changes: readonly RoomChangeEvent[], txn: { readonly local: boolean }): void => {
    if (!txn.local) apply(wholeSetEvents(changes), txn); // ignore our own writes (seed + outbound mirror)
  };
  replayEarlier(earlier, apply, (reason) => handlers.onRejectedWrite(reason)); // These say already which sets went as a whole.
  entities.observeDeep(observer);
  const detachQuantityTypes = attachQuantityTypesObserver(api, session.doc, resolve, handlers,
    (txn, key) => txn === lastTxn && Boolean(dispatchedQuantitiesInTxn?.has(key)));
  return () => {
    entities.unobserveDeep(observer);
    detachQuantityTypes();
  };
}
