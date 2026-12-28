/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Inbound remote property-set and quantity-set helpers for `attachRemoteApply`
 * and `collabSlice` (#14971). Extracted to keep `mutation-bridge.ts` under the
 * module-size budget while handling initial sets on newly added entities,
 * incremental quantity changes, and `quantityTypes` declarations.
 */

import type { CollabSession, QuantityDeclaration } from '@ifc-lite/collab';
import { validatePropertyDataType } from '@ifc-lite/export';
import { guessQuantityType } from '@ifc-lite/ifcx';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { QUANTITY_TYPES_MAP } from './deleted-room-entities.js';
import { entityForPath } from './entity-paths.js';
import { propertyValueTypeFor } from './property-type.js';
import { liveRoomMembers } from './quantity-set-send.js';
import { declaredAs, namedUnitsOf, scaleOfNamedUnit } from './quantity-declaration.js';
import { roomMutationViewFor, roomStoreFor, type RoomModelTargetState } from './room-model-target.js';
import { replacedPsetValues, replacedQsetValues } from './remote-set-delete.js';
import type { CollabDocApi, RemoteApplyHandlers, RoomEntityResolver, ScalarValue } from './mutation-bridge.js';

interface IterableMap {
  size?: number;
  get(key: string): unknown;
  forEach?(fn: (value: unknown, key: string) => void): void;
}

/** True when a newly created remote entity carries at least one pset or quantity set. */
export function hasEntitySets(entity: unknown): boolean {
  const map = entity as IterableMap | undefined;
  const psets = map?.get?.('psets') as IterableMap | undefined;
  const quantities = map?.get?.('quantities') as IterableMap | undefined;
  if ((psets?.size ?? 0) > 0) return true;
  if (quantities?.size === 1) {
    const space = quantities.get?.('Qto_SpaceBaseQuantities');
    if (space && typeof space === 'object' && 'size' in space && space.size === 0) return false;
  }
  return (quantities?.size ?? 0) > 0;
}

/** Validate and forward one remote property entry. */
export function dispatchRemoteProperty(
  handlers: RemoteApplyHandlers,
  modelId: string,
  entityId: number,
  pset: string,
  prop: string,
  value: ScalarValue,
  dataType: string,
  beforeApply?: () => void,
  unit?: string,
): void {
  let declaration: ReturnType<typeof validatePropertyDataType>;
  try {
    declaration = validatePropertyDataType(value, dataType);
  } catch {
    console.warn('Rejected remote property with an invalid IFC declaration');
    return;
  }
  beforeApply?.();
  const valueType = dataType === 'IfcLogical' ? declaration.valueType : propertyValueTypeFor(dataType);
  const normalizedUnit = typeof unit === 'string' && unit.length > 0 ? unit : undefined;
  if (normalizedUnit !== undefined) {
    handlers.onProperty(modelId, entityId, pset, prop, value, valueType, declaration.dataType, normalizedUnit);
  } else {
    handlers.onProperty(modelId, entityId, pset, prop, value, valueType, declaration.dataType);
  }
}

/** Forward one remote quantity entry along with its current room declaration. */
export function dispatchRemoteQuantity(
  api: CollabDocApi,
  doc: CollabSession['doc'],
  handlers: RemoteApplyHandlers,
  modelId: string,
  entityId: number,
  entityPath: string,
  qset: string,
  qty: string,
  value: unknown,
  previous?: ReturnType<typeof liveRoomMembers>,
): void {
  if (!handlers.onQuantity) return;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    handlers.onRejectedWrite(`Quantity ${qset}.${qty} on #${entityId} is not a finite number`);
    return;
  }
  const declaration = api.declaredQuantity?.(doc, entityPath, qset, qty, value);
  if (previous?.sameQuantity(qset, qty, value, declaration)) return;
  handlers.onQuantity(modelId, entityId, qset, qty, value, declaration);
}

/**
 * Apply initial sets on a new entity, or only changed members on a restored space.
 * In Yjs, sub-maps populated inside the same transaction as `entities.set(path, entity)`
 * emit only the root `path.length === 0` add event, never child map events.
 */
export function dispatchNewEntitySets(
  api: CollabDocApi,
  doc: CollabSession['doc'],
  handlers: RemoteApplyHandlers,
  entity: unknown,
  modelId: string,
  entityId: number,
  entityPath: string,
  noteQuantity?: (entityPath: string, qset: string, qty: string) => void,
  restored?: { store: IfcDataStore; view: MutablePropertyView },
): void {
  const previous = restored && liveRoomMembers(restored.store, restored.view, entityId);
  const map = entity as IterableMap | undefined;
  const psets = map?.get?.('psets') as IterableMap | undefined;
  psets?.forEach?.((setVal, psetName) => {
    (setVal as IterableMap | undefined)?.forEach?.((v, prop) => {
      const pv = v as { type?: string; value?: ScalarValue; unit?: string } | undefined;
      if (!pv || previous?.sameProperty(psetName, prop, pv)) return;
      dispatchRemoteProperty(handlers, modelId, entityId, psetName, prop, pv.value ?? null, pv.type ?? 'IfcLabel', undefined, pv.unit);
    });
  });
  const quantities = map?.get?.('quantities') as IterableMap | undefined;
  quantities?.forEach?.((setVal, qsetName) => {
    (setVal as IterableMap | undefined)?.forEach?.((v, qtyName) => {
      noteQuantity?.(entityPath, qsetName, qtyName);
      dispatchRemoteQuantity(api, doc, handlers, modelId, entityId, entityPath, qsetName, qtyName, v, previous);
    });
  });
}

type ValidatedRemoteQuantity =
  | { ok: false; reason: string }
  | {
      ok: true;
      parsed?: NonNullable<ReturnType<typeof declaredAs>>;
      explicitUnit?: { symbol: string; siScale: number; named: true };
    };

function validateRemoteQuantity(
  store: IfcDataStore,
  entityId: number,
  qset: string,
  qty: string,
  value: number,
  declaration?: QuantityDeclaration,
): ValidatedRemoteQuantity {
  if (!Number.isFinite(value)) {
    return { ok: false, reason: `Quantity ${qset}.${qty} on #${entityId} is not a finite number` };
  }
  if (declaration === undefined) return { ok: true };
  const parsed = declaredAs({ name: qty, value }, declaration);
  if (!parsed) return { ok: false, reason: `Quantity ${qset}.${qty} on #${entityId} has an unknown IFC quantity type` };
  if (parsed.explicitUnitUnresolved) return { ok: false, reason: `Quantity ${qset}.${qty} on #${entityId} has an unreadable unit` };
  if (parsed.explicitUnit !== undefined && parsed.explicitUnitSiScale !== undefined) {
    const localScale = scaleOfNamedUnit(parsed.explicitUnit, parsed.type, namedUnitsOf(store));
    if (localScale !== undefined && Math.abs(localScale - parsed.explicitUnitSiScale) > 1e-7 * Math.max(Math.abs(localScale), Math.abs(parsed.explicitUnitSiScale))) {
      return { ok: false, reason: `Quantity ${qset}.${qty} on #${entityId} uses unit "${parsed.explicitUnit}" with a different scale` };
    }
    return { ok: true, parsed, explicitUnit: { symbol: parsed.explicitUnit, siScale: parsed.explicitUnitSiScale, named: true } };
  }
  return { ok: true, parsed };
}

/**
 * Apply one inbound remote quantity edit to a live `MutablePropertyView`.
 * Returns `null` when applied, or a user-visible rejection reason when the
 * declaration cannot be interpreted safely without guessing its type or unit.
 */
export function applyRemoteQuantity(
  view: MutablePropertyView,
  store: IfcDataStore,
  entityId: number,
  qset: string,
  qty: string,
  value: number,
  declaration?: QuantityDeclaration,
): string | null {
  const checked = validateRemoteQuantity(store, entityId, qset, qty, value, declaration);
  if (!checked.ok) return checked.reason;
  // When a source-backed quantity set was masked by `onQsetDelete` (`deletedQsets`),
  // `setQuantity` alone sees the base set and neither unmasks it nor creates a
  // replacement `newQsets` entry. Create an empty replacement set first so incoming
  // restored quantities become visible without resurrecting siblings that stay deleted.
  if (view.isQuantitySetDeleted(entityId, qset) && !view.getQuantitiesForEntity(entityId).some((s) => s.name === qset)) {
    view.createQuantitySet(entityId, qset, []);
  }
  if (checked.parsed) {
    if (checked.explicitUnit) {
      try {
        view.setQuantityInFileUnit(entityId, qset, qty, value, checked.parsed.type, checked.explicitUnit);
      } catch {
        view.setQuantity(entityId, qset, qty, value, checked.parsed.type, checked.explicitUnit.symbol);
      }
      return null;
    }
    // Quantity is in the file's project unit: clear any stale explicit own unit.
    view.setQuantity(entityId, qset, qty, value, checked.parsed.type, null);
    return null;
  }
  // No explicit declaration (older peer or standard seeded quantity): preserve existing type or infer from name.
  const existing = view.getQuantitiesForEntity(entityId)
    .filter((s) => s.name === qset)
    .flatMap((s) => s.quantities)
    .find((q) => q.name === qty);
  const qType = existing ? existing.type : guessQuantityType(qty, qset);
  view.setQuantity(entityId, qset, qty, value, qType, null);
  return null;
}

/** Parse a `TOP.QUANTITY_TYPES` key (`JSON.stringify([path, set, name])`). */
export function parseQuantityTypeKey(key: string): readonly [path: string, set: string, name: string] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(key);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== 3 || !parsed.every((p) => typeof p === 'string')) return null;
  const [path, set, name] = parsed as [string, string, string];
  return JSON.stringify([path, set, name]) === key ? [path, set, name] : null;
}

interface KeyChanges {
  keys: Map<string, { action: 'add' | 'update' | 'delete' }>;
}

/** Dispatch remote `psets` and `quantities` map events (`path.length` 2 or 3). */
export function dispatchSetEvent(
  api: CollabDocApi,
  doc: CollabSession['doc'],
  store: IfcDataStore,
  handlers: RemoteApplyHandlers,
  path: readonly (string | number)[],
  target: IterableMap,
  changes: KeyChanges,
  modelId: string,
  entityId: number,
  entityPath: string,
  noteQuantity: (entityPath: string, qset: string, qty: string) => void,
): void {
  if (path[1] === 'psets' && path.length === 3 && typeof path[2] === 'string') {
    const psetName = path[2];
    for (const [prop, change] of changes.keys) {
      if (change.action === 'delete') { handlers.onPropertyDelete(modelId, entityId, psetName, prop); continue; }
      const pv = target.get(prop) as { type?: string; value?: ScalarValue; unit?: string } | undefined;
      if (pv) dispatchRemoteProperty(handlers, modelId, entityId, psetName, prop, pv.value ?? null, pv.type ?? 'IfcLabel', undefined, pv.unit);
    }
  } else if (path[1] === 'psets' && path.length === 2) {
    for (const [psetName, change] of changes.keys) {
      if (change.action === 'delete') { handlers.onPsetDelete?.(modelId, entityId, psetName); continue; }
      // Delete + recreate in one transaction or catch-up sync reports 'update':
      // defer clearing absent members until the first valid incoming property.
      const added = target.get(psetName) as { forEach?(fn: (v: unknown, k: string) => void): void } | undefined;
      let cleared = false;
      const clearOnce = change.action === 'update'
        ? () => { if (!cleared) { cleared = true; handlers.onPsetDelete?.(modelId, entityId, psetName, replacedPsetValues(added)); } }
        : undefined;
      added?.forEach?.((v, prop) => {
        const pv = v as { type?: string; value?: ScalarValue; unit?: string } | undefined;
        if (pv) dispatchRemoteProperty(handlers, modelId, entityId, psetName, prop, pv.value ?? null, pv.type ?? 'IfcLabel', clearOnce, pv.unit);
      });
    }
  } else if (path[1] === 'quantities' && path.length === 3 && typeof path[2] === 'string') {
    const qsetName = path[2];
    // Space sets keep their shared map after the last deletion. Preserve
    // the whole-set mask on a source-backed peer until a member returns.
    if (qsetName === 'Qto_SpaceBaseQuantities' && target.size === 0 && handlers.onQsetDelete
      && [...changes.keys.values()].some(change => change.action === 'delete')) {
      handlers.onQsetDelete(modelId, entityId, qsetName);
      return;
    }
    for (const [qty, change] of changes.keys) {
      if (change.action === 'delete') { handlers.onQuantityDelete?.(modelId, entityId, qsetName, qty); continue; }
      noteQuantity(entityPath, qsetName, qty);
      dispatchRemoteQuantity(api, doc, handlers, modelId, entityId, entityPath, qsetName, qty, target.get(qty));
    }
  } else if (path[1] === 'quantities' && path.length === 2) {
    for (const [qsetName, change] of changes.keys) {
      if (change.action === 'delete') { handlers.onQsetDelete?.(modelId, entityId, qsetName); continue; }
      // Delete + recreate in one transaction or catch-up sync reports 'update':
      // defer masking absent source members until the first valid incoming quantity.
      let cleared = false;
      const added = target.get(qsetName) as { forEach?(fn: (v: unknown, k: string) => void): void } | undefined;
      added?.forEach?.((v, qty) => {
        noteQuantity(entityPath, qsetName, qty);
        if (change.action === 'update' && !cleared && typeof v === 'number') {
          const declaration = api.declaredQuantity?.(doc, entityPath, qsetName, qty, v);
          if (validateRemoteQuantity(store, entityId, qsetName, qty, v, declaration).ok) {
            cleared = true;
            handlers.onQsetDelete?.(modelId, entityId, qsetName, replacedQsetValues(added, (name, value) => {
              const checked = validateRemoteQuantity(store, entityId, qsetName, name, value, api.declaredQuantity?.(doc, entityPath, qsetName, name, value));
              return checked.ok ? { quantityType: checked.parsed?.type ?? guessQuantityType(name, qsetName), unit: checked.explicitUnit?.symbol } : null;
            }));
          }
        }
        dispatchRemoteQuantity(api, doc, handlers, modelId, entityId, entityPath, qsetName, qty, v);
      });
    }
  }
}

/**
 * Observe standalone remote `TOP.QUANTITY_TYPES` updates (when declarations
 * change without rewriting `quantities`). Keys are queued during `observe` and
 * flushed in `afterTransaction` so Yjs's `observe`-before-`observeDeep` ordering
 * cannot double-dispatch a quantity written in the same transaction (#14971).
 */
export function attachQuantityTypesObserver(
  api: CollabDocApi,
  doc: CollabSession['doc'],
  resolve: RoomEntityResolver,
  handlers: RemoteApplyHandlers,
  wasDispatchedInTxn: (txn: unknown, key: string) => boolean,
): () => void {
  const entities = doc.getMap('entities');
  const quantityTypes = doc.getMap(QUANTITY_TYPES_MAP);
  const pendingByTxn = new Map<unknown, Set<string>>();
  type MapObserver = Parameters<typeof quantityTypes.observe>[0];
  const onQuantityTypes: MapObserver = (ev, txn) => {
    if (txn.local || !handlers.onQuantity) return;
    for (const [key, change] of ev.changes.keys) {
      if (change.action === 'delete') continue;
      let keys = pendingByTxn.get(txn);
      if (!keys) pendingByTxn.set(txn, keys = new Set());
      keys.add(key);
    }
  };
  const onAfterTransaction = (txn: unknown) => {
    const keys = pendingByTxn.get(txn);
    if (!keys) return;
    pendingByTxn.delete(txn);
    if (!handlers.onQuantity) return;
    for (const key of keys) {
      if (wasDispatchedInTxn(txn, key)) continue;
      const parsed = parseQuantityTypeKey(key);
      if (!parsed) continue;
      const [entityPath, qsetName, qty] = parsed;
      const hit = resolve(entityPath);
      if (!hit) continue;
      const entityId = entityForPath(hit.store, entityPath);
      if (entityId === null) continue;
      const entity = entities.get(entityPath) as { get?(k: string): unknown } | undefined;
      const qsets = entity?.get?.('quantities') as { get?(k: string): unknown } | undefined;
      const qset = qsets?.get?.(qsetName) as { get?(k: string): unknown } | undefined;
      const value = qset?.get?.(qty);
      if (value !== undefined) dispatchRemoteQuantity(api, doc, handlers, hit.modelId, entityId, entityPath, qsetName, qty, value);
    }
  };
  quantityTypes.observe(onQuantityTypes);
  doc.on('afterTransaction', onAfterTransaction);
  return () => {
    quantityTypes.unobserve(onQuantityTypes);
    doc.off('afterTransaction', onAfterTransaction);
    pendingByTxn.clear();
  };
}

/** State hooks needed to apply inbound remote quantity events in `collabSlice`. */
export interface RemoteQuantityStoreState extends RoomModelTargetState {
  mutationVersion: number;
  invalidateHistoryForEntity(modelId: string, entityId: number): void;
}

/** Build the inbound `onQuantity` / `onQuantityDelete` / `onQsetDelete` handlers for a room session. */
export function remoteQuantityHandlers(
  get: () => RemoteQuantityStoreState,
  set: (updater: (s: { mutationVersion: number }) => { mutationVersion: number }) => void,
  rejectRemoteWrite: (reason: string) => void,
): Pick<RemoteApplyHandlers, 'onQuantity' | 'onQuantityDelete' | 'onQsetDelete'> {
  return {
    onQuantity: (modelId, entityId, qset, qty, value, declaration) => {
      const view = roomMutationViewFor(get(), modelId), store = roomStoreFor(get(), modelId);
      if (!view || !store) return;
      const rejected = applyRemoteQuantity(view, store, entityId, qset, qty, value, declaration);
      if (rejected) return rejectRemoteWrite(rejected);
      get().invalidateHistoryForEntity(modelId, entityId);
      set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
    },
    onQuantityDelete: (modelId, entityId, qset, qty) => {
      const view = roomMutationViewFor(get(), modelId);
      if (!view) return;
      view.deleteQuantity(entityId, qset, qty);
      get().invalidateHistoryForEntity(modelId, entityId);
      set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
    },
    onQsetDelete: (modelId, entityId, qset) => {
      const view = roomMutationViewFor(get(), modelId);
      if (!view) return;
      view.deleteQuantitySet(entityId, qset);
      get().invalidateHistoryForEntity(modelId, entityId);
      set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
    },
  };
}
