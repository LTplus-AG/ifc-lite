/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Detecting unchanged remote structured attributes on IFCX overlays / branch
 * layer merges so `collabSlice` skips them cleanly with zero notices and zero
 * history invalidation, while never hiding real edits or local unsent edits.
 */

import { resolvedTypeName, stepString } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { isCurveTrimAttribute, placementVectorAttribute } from './entity-reference-wire';
import {
  attributeNamesForStore,
  referenceAttributeSlotsForStore,
  referenceOnlyAttributeSlotsForStore,
  roomAttributeEntityType,
} from './schema-attribute-names';

/** Previous Y.Map attribute value supplied on Yjs `update` events (absent on `add`). */
export interface RemoteAttributePrevious {
  readonly value: unknown;
}

export interface RemoteAttributeSlotResolution {
  readonly plainName: string;
  readonly entityType: string;
  readonly index: number;
  readonly sourceMixed: boolean;
  readonly hasSlot: boolean;
}

const ASCII_IFC_CLASS = /^[A-Za-z][A-Za-z0-9_]*$/;
const MAX_COMPARE_DEPTH = 32;

/** Resolve whether `attrName` targets a positional IFC slot on `entityId`. */
export function resolveRemoteAttributeSlot(
  view: MutablePropertyView,
  store: IfcDataStore,
  entityId: number,
  attrName: string,
  value: unknown,
): RemoteAttributeSlotResolution {
  const plainName = attrName.startsWith('bsi::ifc::prop::')
    ? attrName.slice('bsi::ifc::prop::'.length)
    : attrName;
  const previousType = resolvedTypeName(store.entities, entityId) ?? view.getNewEntityType(entityId) ?? 'Unknown';
  const existingSlot = attributeNamesForStore(store, previousType).indexOf(plainName);
  const entityType = roomAttributeEntityType(store, view, entityId);
  const index = attributeNamesForStore(store, entityType).indexOf(plainName);
  // Source-only mixed SELECTs need positional writes for structured values.
  // Scalar text keeps the named path except for curve trims, which require a list.
  const placementVector = plainName === placementVectorAttribute(entityType);
  const referenceOnly = Boolean(referenceOnlyAttributeSlotsForStore(store, entityType)[index]);
  const sourceMixed = existingSlot < 0 && !referenceOnly
    && referenceAttributeSlotsForStore(store, entityType)[index] === true
    && ((value !== null && typeof value === 'object') || isCurveTrimAttribute(entityType, plainName));
  const hasSlot = index >= 0 && (existingSlot >= 0 || referenceOnly || placementVector || sourceMixed);
  return { plainName, entityType, index, sourceMixed, hasSlot };
}

function isValidIfcClassAttribute(value: unknown): value is { readonly code: string; readonly uri?: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { code, uri, ...extra } = value as Record<string, unknown>;
  return Object.keys(extra).length === 0 && typeof code === 'string' && ASCII_IFC_CLASS.test(code)
    && (uri === undefined || typeof uri === 'string');
}

/** True when `value` is a valid ASCII `{ code, uri? }` matching `entityType` case-insensitively. */
export function isSameIfcClassAttribute(value: unknown, entityType: string): boolean {
  return entityType !== 'Unknown' && isValidIfcClassAttribute(value)
    && value.code.toUpperCase() === entityType.toUpperCase();
}

/**
 * True when an inbound `bsi::ifc::class` is a no-op: either its ASCII code matches
 * the entity's current live type, or on a Yjs `update` it repeats the previous valid
 * class attribute (e.g. a buildingSMART IFCX type node whose room class is `IfcWindow`
 * while the viewer types it as `IfcWindowType`) with no live local type override.
 */
export function isUnchangedRemoteClassAttribute(
  view: MutablePropertyView,
  store: IfcDataStore,
  entityId: number,
  attrName: string,
  value: unknown,
  previous?: RemoteAttributePrevious,
): boolean {
  if (attrName !== 'bsi::ifc::class' || !isValidIfcClassAttribute(value)) return false;
  if (isSameIfcClassAttribute(value, roomAttributeEntityType(store, view, entityId))) return true;
  const promotedFrom = store.derivedEntities?.retyped.get(entityId);
  if (!promotedFrom || !previous || !isValidIfcClassAttribute(previous.value)) return false;
  if (view.getEntityTypeMutation(entityId) != null) return false;
  if (view.getAttributeMutationsForEntity(entityId).some(({ name }) => name === 'bsi::ifc::class')) return false;
  return value.code.toUpperCase() === promotedFrom.toUpperCase()
    && previous.value.code.toUpperCase() === value.code.toUpperCase()
    && (value.uri === undefined || previous.value.uri === value.uri);
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Direct structural equality for JSON / typed-array values: avoids `JSON.stringify`
 * and walks mesh arrays without copying, short-circuiting on reference equality,
 * shape/length/key-count mismatch, and first differing element.
 */
export function structuredValuesEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Number.isNaN(a) && Number.isNaN(b);
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (depth >= MAX_COMPARE_DEPTH) return false;

  const aIsArray = Array.isArray(a);
  if (aIsArray !== Array.isArray(b)) return false;
  if (aIsArray) {
    const arrA = a as readonly unknown[], arrB = b as readonly unknown[];
    const len = arrA.length;
    if (len !== arrB.length) return false;
    for (let i = 0; i < len; i++) {
      const av = arrA[i], bv = arrB[i];
      if (av !== bv && !structuredValuesEqual(av, bv, depth + 1)) return false;
    }
    return true;
  }

  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b) || a.constructor !== b.constructor || a.byteLength !== b.byteLength) {
      return false;
    }
    const bytesA = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const bytesB = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    for (let i = 0; i < bytesA.length; i++) if (bytesA[i] !== bytesB[i]) return false;
    return true;
  }

  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const objA = a as Record<string, unknown>, objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA), keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
    const av = objA[key], bv = objB[key];
    if (av !== bv && !structuredValuesEqual(av, bv, depth + 1)) return false;
  }
  return true;
}

/**
 * True when an inbound canonical IFC structured attribute (`bsi::ifc::prop::*`)
 * targets an existing, un-retyped, unpacked source record whose parsed STEP
 * attribute already holds the exact same structured value (e.g.
 * `IfcPropertySingleValue.NominalValue`, `IfcPropertyListValue.ListValues`, or
 * literal `'$'` encoded as `{ literal: '$' }` when a split room attaches saved
 * source property records via `ensureSourceRoomEntities`).
 */
function isUnchangedSourceStructuredSlot(
  view: MutablePropertyView,
  store: IfcDataStore,
  entityId: number,
  attrName: string,
  slot: RemoteAttributeSlotResolution,
  value: object,
): boolean {
  if (!attrName.startsWith('bsi::ifc::prop::') || slot.index < 0) return false;
  if (view.isDeleted(entityId) || view.getNewEntityType(entityId) != null || view.getEntityTypeMutation(entityId) != null) {
    return false;
  }
  if (view.getPositionalMutationsForEntity(entityId)?.has(slot.index)) return false;
  const source = store.getEntity?.(entityId);
  if (!source || source.type.toUpperCase() !== slot.entityType.toUpperCase() || slot.index >= source.attributes.length) {
    return false;
  }
  const raw = source.attributes[slot.index];
  const expected: unknown = raw === '$' ? stepString('$') : raw;
  return expected !== null && typeof expected === 'object' && structuredValuesEqual(expected, value);
}

/**
 * True when an inbound structured attribute has no IFC write slot and no live
 * local attribute override on `entityId`, and repeats either the previous Yjs
 * value on an `update` event or the unchanged source STEP value of an unpacked
 * source record on materialization (`add`). Never skips modified values,
 * non-IFC `add` events, scalars, `bsi::ifc::class`, or any IFC-slot attribute.
 */
export function isUnchangedRemoteStructuredAttribute(
  view: MutablePropertyView,
  store: IfcDataStore,
  entityId: number,
  attrName: string,
  value: unknown,
  previous?: RemoteAttributePrevious,
): boolean {
  if (attrName === 'bsi::ifc::class') return false;
  if (value === null || typeof value !== 'object') return false;
  const slot = resolveRemoteAttributeSlot(view, store, entityId, attrName, value);
  if (slot.hasSlot) return false;
  if (view.getAttributeMutationsForEntity(entityId).some(({ name }) => name === slot.plainName || name === attrName)) {
    return false;
  }
  if (previous) {
    if (previous.value === null || typeof previous.value !== 'object') return false;
    return structuredValuesEqual(previous.value, value);
  }
  return isUnchangedSourceStructuredSlot(view, store, entityId, attrName, slot, value);
}

/** True when an inbound remote attribute update is a true no-op that should leave zero trace. */
export function isUnchangedRemoteAttribute(
  view: MutablePropertyView,
  store: IfcDataStore,
  entityId: number,
  attrName: string,
  value: unknown,
  previous?: RemoteAttributePrevious,
): boolean {
  return isUnchangedRemoteClassAttribute(view, store, entityId, attrName, value, previous)
    || isUnchangedRemoteStructuredAttribute(view, store, entityId, attrName, value, previous);
}
