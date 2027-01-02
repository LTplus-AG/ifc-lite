/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Generic copy-on-write for any single referenced STEP record (#15403).
 *
 * Reusable across placement and non-placement writers (e.g. shared profiles or
 * extruded solids): checks both live (`effectiveHolders`) and historical
 * (`sourceHolders` + authored overlay references + mutation-log index)
 * users so undoing a peer's sibling move never exposes a mutated shared record.
 * Preserves all canonical `IfcAttributeValue` token kinds losslessly and
 * refuses unsupported values before writing anything.
 */

import { EntityExtractor, type IfcDataStore, type SchemaRegistry } from '@ifc-lite/parser';
import type { IfcAttributeValue, MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { readPlacementAttributes } from './placement-read.js';
import { asExpressIdRef } from './placement-reference.js';
import { effectiveHolders, hasOtherSourceHolder, sourceHolders } from './record-holder-classes.js';
import {
  allEntityTypes,
  authoredEntityHoldsRef,
  canAttrsHoldRef,
  isKnownNonProductType,
  isKnownProductType,
  isObjectPlacementType,
  logRefIndexFor,
  slotSchemaOf,
  type LogRefIndex,
  type SlotKind,
} from './record-ownership-log.js';
export {
  isKnownNonProductType,
  isKnownProductType,
  isObjectPlacementType,
} from './record-ownership-log.js';

export type OwnedRecordResult =
  | { readonly ok: true; readonly recordId: number; readonly copied: boolean }
  | { readonly ok: false; readonly reason: string };

function isKnownDefinedType(registry: SchemaRegistry | null, name: string): boolean {
  if (!registry) return false;
  const upper = name.toUpperCase();
  for (const key of Object.keys(registry.types)) if (key.toUpperCase() === upper) return true;
  for (const key of Object.keys(registry.enums)) if (key.toUpperCase() === upper) return true;
  return false;
}

type ConvertedAttr = { readonly ok: true; readonly value: IfcAttributeValue } | { readonly ok: false; readonly reason: string };

function needsLiteralWrap(value: string): boolean {
  const trimmed = value.trim();
  return /^#\d+$/.test(trimmed) || /^\.[A-Z0-9_]+\.$/i.test(trimmed) || trimmed === '$' || trimmed === '*';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidTypedPayload(value: unknown): value is string | number | boolean | number[] {
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  return Array.isArray(value) && value.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function toOwnedAttrValue(
  value: unknown,
  kind: SlotKind,
  registry: SchemaRegistry | null,
  recordId: number,
  slot: number,
): ConvertedAttr {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value === 'boolean') return { ok: true, value };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return { ok: false, reason: `Cannot clone shared record #${recordId}: non-finite number at slot ${slot}` };
    }
    if (kind === 'ref') return { ok: true, value: `#${value}` };
    return { ok: true, value };
  }
  if (typeof value === 'string') {
    if (kind === 'ref') {
      const ref = asExpressIdRef(value);
      if (ref !== null) return { ok: true, value: `#${ref}` };
      return { ok: false, reason: `Cannot clone shared record #${recordId}: unreadable reference at slot ${slot}` };
    }
    if (kind === 'enum') return { ok: true, value };
    // Preserve literal strings that look like STEP refs ('#12'), enums ('.AREA.'), or null/derived ('$', '*').
    return { ok: true, value: needsLiteralWrap(value) ? { literal: value } : value };
  }
  if (Array.isArray(value)) {
    // EntityExtractor decodes source STEP typed SELECT values like IFCLABEL('x') as ['IFCLABEL', 'x'].
    if (kind === 'select' && value.length === 2 && typeof value[0] === 'string' && isKnownDefinedType(registry, value[0]) && isValidTypedPayload(value[1])) {
      return { ok: true, value: { typed: { type: value[0], value: Array.isArray(value[1]) ? [...value[1]] : value[1] } } };
    }
    const items: IfcAttributeValue[] = [];
    for (const item of value) {
      const converted = toOwnedAttrValue(item, kind, registry, recordId, slot);
      if (!converted.ok) return converted;
      items.push(converted.value);
    }
    return { ok: true, value: items };
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && 'real' in value && typeof value.real === 'number' && Number.isFinite(value.real)) {
      return { ok: true, value: { real: value.real } };
    }
    if (keys.length === 1 && 'literal' in value && typeof value.literal === 'string') {
      return { ok: true, value: { literal: value.literal } };
    }
    if (keys.length === 1 && 'typed' in value && isPlainObject(value.typed)) {
      const typed = value.typed;
      if (typeof typed.type === 'string' && typed.type.length > 0 && isValidTypedPayload(typed.value)) {
        return {
          ok: true,
          value: { typed: { type: typed.type, value: Array.isArray(typed.value) ? [...typed.value] : typed.value } },
        };
      }
    }
  }
  return { ok: false, reason: `Cannot clone shared record #${recordId}: unsupported attribute value at slot ${slot}` };
}

/** True when `dataStore` has a parsed source and entity index for reverse-reference lookup. */
export function hasSourceIndex(dataStore: IfcDataStore): boolean {
  // @raw-entity-enumeration-ok presence check before delegating to effectiveHolders / sourceHolders
  return Boolean(dataStore.source && dataStore.entityIndex?.byId);
}

/** Live reverse-reference lookup, falling back to empty only for partial source-free test mocks. */
export function liveReferencers(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  override?: (id: number) => readonly number[],
): (id: number) => readonly number[] {
  return override ?? (hasSourceIndex(dataStore) ? effectiveHolders(dataStore, view) : () => []);
}

/**
 * Union of live referencers and historical (source-file, authored-overlay, and
 * mutation-log) referencers of `id`. Prevents mutating an originally or
 * previously shared record in place after one holder moved away (so undoing
 * that holder never sees another holder's edit on the record, #15403).
 */
export function historicalReferencers(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  override?: (id: number) => readonly number[],
): (id: number) => readonly number[] {
  if (override) return override;
  if (!hasSourceIndex(dataStore)) return () => [];
  const live = effectiveHolders(dataStore, view);
  const source = sourceHolders(dataStore);
  let logIndex: LogRefIndex | null = null;
  return (id) => {
    const liveIds = live(id);
    const authored = Array.from(view.getNewEntitiesReferencing?.(id) ?? [])
      .filter((e) => authoredEntityHoldsRef(dataStore, e, id))
      .map((e) => e.expressId);
    const src = view.hasNewEntity(id) ? [] : source(id);
    if (!logIndex) logIndex = logRefIndexFor(view);
    const entries = logIndex.entriesFor(id);
    const logged: number[] = [];
    if (entries) {
      for (const [holderId, attrKeys] of entries) {
        const types = allEntityTypes(dataStore, view, holderId, logIndex.loggedTypesFor(holderId));
        if (canAttrsHoldRef(dataStore.schemaVersion, types, attrKeys)) logged.push(holderId);
      }
    }
    const forgotten: number[] = [];
    const fEntries = logIndex.forgottenEntriesFor(id);
    if (fEntries) {
      for (const [holderId, attrKeys] of fEntries) {
        const types = [...(logIndex.forgottenTypesFor(holderId) ?? [])];
        if (canAttrsHoldRef(dataStore.schemaVersion, types, attrKeys)) forgotten.push(holderId);
      }
    }
    if (authored.length === 0 && src.length === 0 && logged.length === 0 && forgotten.length === 0) return liveIds;
    const merged = new Set<number>(liveIds);
    for (const refId of src) merged.add(refId);
    for (const refId of authored) merged.add(refId);
    for (const refId of logged) merged.add(refId);
    for (const refId of forgotten) merged.add(refId);
    return [...merged];
  };
}

/**
 * Every other product (live, source, authored, or logged; owned or unrelated;
 * alive or deleted) that has ever used `localPlacementId` directly as its
 * `ObjectPlacement`. Checks `ObjectPlacement` (`@5` / `'ObjectPlacement'`)
 * specifically for known `IfcProduct` types even after retype, independent of
 * when the log cache was warmed (#15403).
 */
export function historicalDirectPlacementUsers(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  expressId: number,
  localPlacementId: number,
  liveDirectCoOwners: readonly number[],
  typeOf: (id: number) => string,
  override?: (id: number) => readonly number[],
): Set<number> {
  const users = new Set<number>(liveDirectCoOwners);
  if (override) {
    for (const refId of override(localPlacementId)) {
      if (refId === expressId) continue;
      const rt = typeOf(refId);
      if (isObjectPlacementType(rt) || isKnownNonProductType(rt)) continue;
      users.add(refId);
    }
    return users;
  }
  if (!hasSourceIndex(dataStore)) return users;
  if (!view.hasNewEntity(localPlacementId)) {
    const extractor = new EntityExtractor(dataStore.source);
    for (const refId of sourceHolders(dataStore)(localPlacementId)) {
      if (refId === expressId || users.has(refId)) continue;
      // @raw-entity-enumeration-ok point lookup of source candidate referenced by localPlacementId
      const srcRec = dataStore.entityIndex.byId.get(refId) ?? dataStore.deferredEntityIndex?.get(refId);
      const srcType = srcRec?.type ?? '';
      if (isObjectPlacementType(srcType) || isKnownNonProductType(srcType)) continue;
      if (isKnownProductType(srcType) && srcRec) {
        const rawAttrs = extractor.extractEntity(srcRec)?.attributes;
        if (rawAttrs && asExpressIdRef(rawAttrs[5]) !== localPlacementId) continue;
      }
      users.add(refId);
    }
  }
  for (const e of view.getNewEntitiesReferencing?.(localPlacementId) ?? []) {
    if (e.expressId === expressId || users.has(e.expressId)) continue;
    if (isObjectPlacementType(e.type) || isKnownNonProductType(e.type)) continue;
    if (isKnownProductType(e.type)) {
      if (asExpressIdRef(e.attributes[5]) !== localPlacementId) continue;
    } else if (!authoredEntityHoldsRef(dataStore, e, localPlacementId)) {
      continue;
    }
    users.add(e.expressId);
  }
  const logIndex = logRefIndexFor(view);
  const entries = logIndex.entriesFor(localPlacementId);
  if (entries) {
    for (const [holderId, attrKeys] of entries) {
      if (holderId === expressId || users.has(holderId)) continue;
      const types = allEntityTypes(dataStore, view, holderId, logIndex.loggedTypesFor(holderId));
      if (types.length > 0 && types.every((t) => isObjectPlacementType(t) || isKnownNonProductType(t))) continue;
      if (types.length > 0 && types.every((t) => isKnownProductType(t))) {
        let isPlacementSlot = false;
        for (const k of attrKeys) {
          if (k === '' || k === '@5' || k === 'ObjectPlacement') { isPlacementSlot = true; break; }
        }
        if (!isPlacementSlot) continue;
      } else if (!canAttrsHoldRef(dataStore.schemaVersion, types, attrKeys)) {
        continue;
      }
      users.add(holderId);
    }
  }
  const fEntries = logIndex.forgottenEntriesFor(localPlacementId);
  if (fEntries) {
    for (const [holderId, attrKeys] of fEntries) {
      if (holderId === expressId || users.has(holderId)) continue;
      const types = [...(logIndex.forgottenTypesFor(holderId) ?? [])];
      if (types.length > 0 && types.every((t) => isObjectPlacementType(t) || isKnownNonProductType(t))) continue;
      if (types.length > 0 && types.every((t) => isKnownProductType(t))) {
        let isPlacementSlot = false;
        for (const k of attrKeys) {
          if (k === '' || k === '@5' || k === 'ObjectPlacement') { isPlacementSlot = true; break; }
        }
        if (!isPlacementSlot) continue;
      } else if (!canAttrsHoldRef(dataStore.schemaVersion, types, attrKeys)) {
        continue;
      }
      users.add(holderId);
    }
  }
  return users;
}

/**
 * Early-exit boolean equivalent of `historicalReferencers(...)(targetId).some(id => id !== knownHolderId)`.
 * Checks the immutable source with early exit first so globally shared leaves stop at their first other
 * holder without inflating or scanning the rest of the file (#15459).
 */
export function hasOtherHistoricalReferencer(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  targetId: number,
  knownHolderId: number,
  override?: (id: number) => readonly number[],
  fallback?: (id: number) => readonly number[],
): boolean {
  if (override) return override(targetId).some((refId) => refId !== knownHolderId);
  if (!hasSourceIndex(dataStore)) return false;
  if (!view.hasNewEntity(targetId) && hasOtherSourceHolder(dataStore, targetId, knownHolderId)) {
    return true;
  }
  return (fallback ?? historicalReferencers(dataStore, view))(targetId).some((refId) => refId !== knownHolderId);
}

/**
 * Ensure `recordId` (referenced by `holderId` at `holderSlot`, either as a
 * single `#id` or inside a list such as `IfcShapeRepresentation.Items`) belongs
 * solely to `holderId`. Returns `recordId` untouched when unshared; otherwise
 * clones it losslessly, repoints `holderId[holderSlot]` to the clone, and returns the clone id.
 */
export function ensureOwnedRecord(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor,
  recordId: number,
  holderId: number,
  holderSlot: number,
  options: { readonly referencers?: (id: number) => readonly number[] } = {},
): OwnedRecordResult {
  if (!hasOtherHistoricalReferencer(dataStore, view, recordId, holderId, options.referencers)) {
    return { ok: true, recordId, copied: false };
  }
  const type = editor.getEntityType?.(recordId)
    ?? view.getEntityTypeMutation(recordId)?.newType
    ?? view.getNewEntity(recordId)?.type
    ?? dataStore.getEntity?.(recordId)?.type;
  const attrs = readPlacementAttributes(dataStore, view, editor, recordId);
  if (!type || !attrs) {
    return { ok: false, reason: `Cannot clone shared record #${recordId}: attributes cannot be read` };
  }
  const schema = slotSchemaOf(dataStore.schemaVersion, type);
  const clonedAttrs: IfcAttributeValue[] = [];
  for (let i = 0; i < attrs.length; i++) {
    const converted = toOwnedAttrValue(attrs[i], schema?.slots[i] ?? 'other', schema?.registry ?? null, recordId, i);
    if (!converted.ok) return converted;
    clonedAttrs.push(converted.value);
  }
  const currentSlot = readPlacementAttributes(dataStore, view, editor, holderId)?.[holderSlot];
  let nextSlotValue: IfcAttributeValue | undefined;
  if (Array.isArray(currentSlot)) {
    // Validate the whole list before allocating the cloned record so a failure writes nothing.
    for (let i = 0; i < currentSlot.length; i++) {
      const check = toOwnedAttrValue(currentSlot[i], 'ref', null, holderId, holderSlot);
      if (!check.ok) return check;
    }
    const cloneId = editor.addEntity(type, clonedAttrs).expressId;
    const nextList: IfcAttributeValue[] = [];
    for (let i = 0; i < currentSlot.length; i++) {
      const item = currentSlot[i];
      if (asExpressIdRef(item) === recordId) {
        nextList.push(`#${cloneId}`);
      } else {
        const converted = toOwnedAttrValue(item, 'ref', null, holderId, holderSlot);
        if (!converted.ok) return converted;
        nextList.push(converted.value);
      }
    }
    nextSlotValue = nextList;
    editor.setPositionalAttribute(holderId, holderSlot, nextSlotValue);
    return { ok: true, recordId: cloneId, copied: true };
  }
  const cloneId = editor.addEntity(type, clonedAttrs).expressId;
  editor.setPositionalAttribute(holderId, holderSlot, `#${cloneId}`);
  return { ok: true, recordId: cloneId, copied: true };
}
