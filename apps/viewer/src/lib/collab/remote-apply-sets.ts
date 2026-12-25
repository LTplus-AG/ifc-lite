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
import { declaredAs, namedUnitsOf, scaleOfNamedUnit } from './quantity-declaration.js';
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
  return (psets?.size ?? 0) > 0 || (quantities?.size ?? 0) > 0;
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
): void {
  let declaration: ReturnType<typeof validatePropertyDataType>;
  try {
    declaration = validatePropertyDataType(value, dataType);
  } catch {
    console.warn('Rejected remote property with an invalid IFC declaration');
    return;
  }
  handlers.onProperty(
    modelId, entityId, pset, prop, value,
    dataType === 'IfcLogical' ? declaration.valueType : propertyValueTypeFor(dataType),
    declaration.dataType,
  );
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
): void {
  if (!handlers.onQuantity) return;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    handlers.onRejectedWrite(`Quantity ${qset}.${qty} on #${entityId} is not a finite number`);
    return;
  }
  const declaration = api.declaredQuantity?.(doc, entityPath, qset, qty, value);
  handlers.onQuantity(modelId, entityId, qset, qty, value, declaration);
}

/**
 * Apply initial `psets` and `quantities` carried on a newly added remote entity.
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
): void {
  const map = entity as IterableMap | undefined;
  const psets = map?.get?.('psets') as IterableMap | undefined;
  psets?.forEach?.((setVal, psetName) => {
    (setVal as IterableMap | undefined)?.forEach?.((v, prop) => {
      const pv = v as { type?: string; value?: ScalarValue } | undefined;
      if (!pv) return;
      dispatchRemoteProperty(handlers, modelId, entityId, psetName, prop, pv.value ?? null, pv.type ?? 'IfcLabel');
    });
  });
  const quantities = map?.get?.('quantities') as IterableMap | undefined;
  quantities?.forEach?.((setVal, qsetName) => {
    (setVal as IterableMap | undefined)?.forEach?.((v, qtyName) => {
      noteQuantity?.(entityPath, qsetName, qtyName);
      dispatchRemoteQuantity(api, doc, handlers, modelId, entityId, entityPath, qsetName, qtyName, v);
    });
  });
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
  if (!Number.isFinite(value)) {
    return `Quantity ${qset}.${qty} on #${entityId} is not a finite number`;
  }
  // When a source-backed quantity set was masked by `onQsetDelete` (`deletedQsets`),
  // `setQuantity` alone sees the base set and neither unmasks it nor creates a
  // replacement `newQsets` entry. Create an empty replacement set first so incoming
  // restored quantities become visible without resurrecting siblings that stay deleted.
  const ensureVisibleSet = () => {
    if (view.isQuantitySetDeleted(entityId, qset) && !view.getQuantitiesForEntity(entityId).some((s) => s.name === qset)) {
      view.createQuantitySet(entityId, qset, []);
    }
  };
  if (declaration !== undefined) {
    const parsed = declaredAs({ name: qty, value }, declaration);
    if (!parsed) return `Quantity ${qset}.${qty} on #${entityId} has an unknown IFC quantity type`;
    if (parsed.explicitUnitUnresolved) return `Quantity ${qset}.${qty} on #${entityId} has an unreadable unit`;
    if (parsed.explicitUnit !== undefined && parsed.explicitUnitSiScale !== undefined) {
      const fileUnits = namedUnitsOf(store);
      const localScale = scaleOfNamedUnit(parsed.explicitUnit, parsed.type, fileUnits);
      if (localScale !== undefined && Math.abs(localScale - parsed.explicitUnitSiScale) > 1e-7 * Math.max(Math.abs(localScale), Math.abs(parsed.explicitUnitSiScale))) {
        return `Quantity ${qset}.${qty} on #${entityId} uses unit "${parsed.explicitUnit}" with a different scale`;
      }
      ensureVisibleSet();
      try {
        view.setQuantityInFileUnit(entityId, qset, qty, value, parsed.type, {
          symbol: parsed.explicitUnit,
          siScale: parsed.explicitUnitSiScale,
          named: true,
        });
      } catch {
        view.setQuantity(entityId, qset, qty, value, parsed.type, parsed.explicitUnit);
      }
      return null;
    }
    ensureVisibleSet();
    // Quantity is in the file's project unit: clear any stale explicit own unit.
    view.setQuantity(entityId, qset, qty, value, parsed.type, null);
    return null;
  }
  ensureVisibleSet();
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
  handlers: RemoteApplyHandlers,
  path: readonly (string | number)[],
  target: { get(key: string): unknown },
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
      const pv = target.get(prop) as { type?: string; value?: ScalarValue } | undefined;
      if (pv) dispatchRemoteProperty(handlers, modelId, entityId, psetName, prop, pv.value ?? null, pv.type ?? 'IfcLabel');
    }
  } else if (path[1] === 'psets' && path.length === 2) {
    for (const [psetName, change] of changes.keys) {
      if (change.action === 'delete') { handlers.onPsetDelete?.(modelId, entityId, psetName); continue; }
      const added = target.get(psetName) as { forEach?(fn: (v: unknown, k: string) => void): void } | undefined;
      added?.forEach?.((v, prop) => {
        const pv = v as { type?: string; value?: ScalarValue } | undefined;
        if (pv) dispatchRemoteProperty(handlers, modelId, entityId, psetName, prop, pv.value ?? null, pv.type ?? 'IfcLabel');
      });
    }
  } else if (path[1] === 'quantities' && path.length === 3 && typeof path[2] === 'string') {
    const qsetName = path[2];
    for (const [qty, change] of changes.keys) {
      if (change.action === 'delete') { handlers.onQuantityDelete?.(modelId, entityId, qsetName, qty); continue; }
      noteQuantity(entityPath, qsetName, qty);
      dispatchRemoteQuantity(api, doc, handlers, modelId, entityId, entityPath, qsetName, qty, target.get(qty));
    }
  } else if (path[1] === 'quantities' && path.length === 2) {
    for (const [qsetName, change] of changes.keys) {
      if (change.action === 'delete') { handlers.onQsetDelete?.(modelId, entityId, qsetName); continue; }
      const added = target.get(qsetName) as { forEach?(fn: (v: unknown, k: string) => void): void } | undefined;
      added?.forEach?.((v, qty) => {
        noteQuantity(entityPath, qsetName, qty);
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
