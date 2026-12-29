/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hydrate property sets and report un-applied extra data (`quantities` without a
 * handler for them, `classifications`, `materials`, invalid/untyped properties) that arrive on a
 * newly created entity inside a single Yjs `path.length === 0` update (#14903).
 */

import { validatePropertyDataType } from '@ifc-lite/export';
import { unitChoices, type IfcDataStore, type UnitChoices } from '@ifc-lite/parser';
import { findPropertyInSets } from '@ifc-lite/query';
import { resolve } from '@/i18n/registry';
import { collabNotice } from './collab-notices';
import { entityForPath } from './entity-paths';
import { EXPLICIT_PROPERTY_SOURCE, propertyValueTypeFor, roomPropertyDeclaration } from './property-type';
import { attemptNewElement } from './remote-write-guard';
import { roomSymbolicSource } from './room-symbolic-source';
import type { RemoteApplyHandlers, RoomEntityTarget, ScalarValue } from './mutation-bridge';

type MapLike = { get?(key: string): unknown; forEach?(fn: (v: unknown, k: string) => void): void; size?: number };
type ListLike = { length?: number };

function hasMapEntries(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const map = value as MapLike;
  if (typeof map.size === 'number') return map.size > 0;
  let found = false;
  map.forEach?.(() => { found = true; });
  return found;
}

function hasNestedMapEntries(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  let found = false;
  (value as MapLike).forEach?.((inner) => { if (hasMapEntries(inner)) found = true; });
  return found;
}

function hasListEntries(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const len = (value as ListLike).length;
  return typeof len === 'number' && len > 0;
}

function isScalarOrNull(value: unknown): value is ScalarValue {
  return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function normalizeRawUnit(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === '') return undefined; // the project unit
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().startsWith('#')) return null;
  return raw.trim();
}

// The shared file's unit records are immutable. Resolve the peer's symbol by
// the same rules as STEP. A peer's local #id can name a different unit here.
const choicesByFile = new WeakMap<IfcDataStore, UnitChoices>();
function propertyUnit(room: IfcDataStore, raw: unknown, measure: string): string | null | undefined {
  const trimmed = normalizeRawUnit(raw);
  if (trimmed === undefined || trimmed === null) return trimmed;
  // A model rebuilt from the room has no unit records of its own: those of the file in the room count.
  const store = roomSymbolicSource(room)?.dataStore ?? room;
  if (store.schemaVersion === 'IFC5') return trimmed; // no STEP file to say otherwise
  let choices = choicesByFile.get(store);
  if (!choices) {
    // @raw-entity-enumeration-ok only the immutable project and unit records of the shared file
    const ids = (type: string) => store.entityIndex.byType.get(type) ?? [];
    choices = unitChoices({
      store, projectIds: () => ids('IFCPROJECT'), idsOf: types => types.flatMap(ids),
      canName: () => true, isDeleted: () => false,
    });
    choicesByFile.set(store, choices);
  }
  return choices.choose(trimmed, { measure }).kind === 'unwritable' ? null : trimmed;
}

/** A property as the room holds it. */
export interface RemotePropertyValue { value?: ScalarValue; type?: string; unit?: unknown; source?: unknown }

/**
 * Both a new set on an existing element and a later edit to one of its members.
 * `beforeApply` runs only once the value and its unit can be taken.
 */
export function applyChangedProperty(
  handlers: RemoteApplyHandlers, hit: RoomEntityTarget, id: number, set: string, prop: string,
  pv: RemotePropertyValue, rejectedUnits: string[], beforeApply?: () => void,
): void {
  const value = pv.value ?? null, dataType = pv.type ?? 'IfcLabel';
  let declaration: ReturnType<typeof validatePropertyDataType>;
  try { declaration = validatePropertyDataType(value, dataType); }
  catch { console.warn('Rejected remote property with an invalid IFC declaration'); return; }
  const explicit = pv.source === EXPLICIT_PROPERTY_SOURCE;
  const view = beforeApply ? undefined : handlers.viewForModel?.(hit.modelId);
  const ownSets = beforeApply ? undefined : (view?.getForEntity(id) ?? hit.store.getProperties?.(id));
  const own = ownSets ? findPropertyInSets(ownSets, set, prop) : undefined;
  const named = view?.getPropertyMutation(id, set, prop)?.unit !== undefined;
  const rawUnit = normalizeRawUnit(pv.unit);
  let unit: string | null | undefined;
  if (rawUnit === null || rawUnit === undefined) {
    unit = rawUnit;
  } else {
    const declared = roomPropertyDeclaration(declaration.dataType, rawUnit, value, own, named, explicit);
    // Match `reconcileOwnerProperties` / `applyRemoteProperty`: when `declared.unit` is omitted, STEP export
    // keeps `own`'s existing unit reference verbatim instead of re-resolving the symbol via `unitChoices` (#14996).
    unit = declared.unit === undefined
      ? rawUnit
      : propertyUnit(hit.store, rawUnit, declared.dataType ?? own?.dataType ?? declaration.dataType);
  }
  if (unit === null) {
    rejectedUnits.push(set + '.' + prop);
    return;
  }
  beforeApply?.();
  const type = dataType === 'IfcLogical' ? declaration.valueType : propertyValueTypeFor(dataType);
  if (explicit) {
    handlers.onProperty(hit.modelId, id, set, prop, value, type, declaration.dataType, unit, true);
  } else {
    handlers.onProperty(hit.modelId, id, set, prop, value, type, declaration.dataType, ...(unit === undefined ? [] : [unit]));
  }
}

const MAX_SKIPPED_LABELS = 5;

// One receive may update several sets. The viewer has one notice slot.
export function reportRejectedUnits(handlers: RemoteApplyHandlers, rejected: readonly string[]): void {
  if (rejected.length) handlers.onRejectedWrite(resolve('notices.export.propertiesLeftOut', {
    count: rejected.length, names: formatSkipped(rejected),
  }));
}

function formatSkipped(skipped: Iterable<string>): string {
  const items = [...skipped];
  return items.length <= MAX_SKIPPED_LABELS
    ? items.join(', ')
    : `${items.slice(0, MAX_SKIPPED_LABELS).join(', ')} (+${items.length - MAX_SKIPPED_LABELS})`;
}

export function applyCreatedEntityData(
  entities: { get(key: string): unknown },
  created: ReadonlyArray<readonly [string, { modelId: string; store: IfcDataStore }]>,
  handlers: RemoteApplyHandlers,
  skipped = new Set<string>(),
): void {
  for (const [entityPath, hit] of created) {
    attemptNewElement(handlers, entityPath, () => {
      const node = entities.get(entityPath) as MapLike | undefined;
      if (!node?.get) return;
      const psets = node.get('psets') as MapLike | undefined;
      if (hasNestedMapEntries(psets)) {
        const entityId = entityForPath(hit.store, entityPath);
        if (entityId !== null) {
          psets?.forEach?.((pset, psetName) => {
            (pset as MapLike | undefined)?.forEach?.((raw, prop) => {
              if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                skipped.add(`${psetName}.${prop}`);
                return;
              }
              const pv = raw as { type?: unknown; value?: unknown; unit?: unknown; source?: unknown };
              const rawValue = pv.value === undefined ? null : pv.value;
              const missingTypeForNonText = pv.type === undefined && rawValue !== null && typeof rawValue !== 'string';
              if ((pv.type !== undefined && typeof pv.type !== 'string') || missingTypeForNonText || !isScalarOrNull(rawValue)) {
                skipped.add(`${psetName}.${prop}`);
                return;
              }
              const dataType = typeof pv.type === 'string' ? pv.type : 'IfcLabel';
              let declaration: ReturnType<typeof validatePropertyDataType>;
              try { declaration = validatePropertyDataType(rawValue, dataType); }
              catch { skipped.add(`${psetName}.${prop}`); return; }
              const unit = propertyUnit(hit.store, pv.unit, declaration.dataType);
              if (unit === null) { skipped.add(`${psetName}.${prop}`); return; }
              handlers.onProperty(
                hit.modelId,
                entityId,
                psetName,
                prop,
                rawValue,
                dataType === 'IfcLogical' ? declaration.valueType : propertyValueTypeFor(dataType),
                declaration.dataType, unit, ...(pv.source === EXPLICIT_PROPERTY_SOURCE ? [true] : []),
              );
            });
          });
        }
      }
      if (!handlers.onQuantity && hasNestedMapEntries(node.get('quantities'))) skipped.add('quantities');
      if (hasListEntries(node.get('classifications'))) skipped.add('classifications');
      if (hasListEntries(node.get('materials'))) skipped.add('materials');
    });
  }
  if (skipped.size > 0) {
    handlers.onRejectedWrite(collabNotice.newElementDataSkipped(formatSkipped(skipped)));
  }
}
