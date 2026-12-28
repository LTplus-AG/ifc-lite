/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType, type Property } from '@ifc-lite/data';
import { validatePropertyDataType } from '@ifc-lite/export';
import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { findPropertyInSets } from '@ifc-lite/query';

const GENERIC_NUMERIC_TYPES = new Set(['IFCREAL', 'IFCINTEGER']);
/** Wire provenance marker for a property edit whose IFC `dataType` was explicitly chosen by the caller (#14996). */
export const EXPLICIT_PROPERTY_SOURCE = 'manual:explicit';
const implicitRemotePropertyIds = new WeakMap<MutablePropertyView, Set<string>>();

/** Record a remote property mutation that arrived without an explicit-type marker so export still treats generic types as legacy. */
export function noteImplicitRemoteProperty(view: MutablePropertyView, mutationId: string): void {
  let ids = implicitRemotePropertyIds.get(view);
  if (!ids) implicitRemotePropertyIds.set(view, ids = new Set());
  ids.add(mutationId);
}

/** True when `mutationId` in `view` was applied from a non-explicit remote property write. */
export function isImplicitRemoteProperty(view: MutablePropertyView | undefined, mutationId: string): boolean {
  return Boolean(view && implicitRemotePropertyIds.get(view)?.has(mutationId));
}
const CHOSEN_TEXT_TYPES = new Set<PropertyValueType>([
  PropertyValueType.Label,
  PropertyValueType.Identifier,
  PropertyValueType.Text,
]);

/** Whether an IFC dataType token names a specific numeric measure (not generic IfcReal/IfcInteger or string IfcDescriptiveMeasure). */
export function isNumericMeasureDataType(dataType: string | undefined): boolean {
  const up = dataType?.trim().toUpperCase();
  return Boolean(
    up &&
    !GENERIC_NUMERIC_TYPES.has(up) &&
    up !== 'IFCDESCRIPTIVEMEASURE' &&
    (up.endsWith('MEASURE') || up.endsWith('RATIO')),
  );
}

/**
 * Pick the `dataType` to mirror to a shared room for a local `setProperty` write (#14996):
 * - An explicit `dataType` passes through as-is (already validated by the caller).
 * - Otherwise, inherit `effectiveDataType` whenever `value` fits `validatePropertyDataType`,
 *   except when the caller picked a specific text subtype (`Label`, `Identifier`, `Text`) so
 *   choosing `Identifier` over `IFCLABEL` sends `IfcIdentifier`, or when a `Real` write would
 *   inherit an integer-base type (`IFCINTEGER`), since local STEP export writes `IFCREAL` there.
 *   Plain value edits preserve `IFCREAL`, `IFCLENGTHMEASURE`, `IFCLABEL`, etc. Out-of-domain
 *   values (e.g. `-1` on `IFCPOSITIVELENGTHMEASURE`, `50` on `IFCNORMALISEDRATIOMEASURE`,
 *   `3.5` on `IFCINTEGER`) fall back to `undefined` so `mirrorProperty` uses `valueType`.
 */
export function mirroredPropertyDataType(
  explicitDataType: string | undefined,
  effectiveDataType: string | undefined,
  value: unknown,
  valueType?: PropertyValueType,
): string | undefined {
  if (explicitDataType !== undefined) return explicitDataType;
  if (!effectiveDataType) return undefined;
  if (valueType !== undefined && CHOSEN_TEXT_TYPES.has(valueType)) return undefined;
  if (value !== null && typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return undefined;
  try {
    const validated = validatePropertyDataType(value, effectiveDataType);
    if (valueType === PropertyValueType.Real && validated.valueType === PropertyValueType.Integer) return undefined;
    return validated.dataType;
  } catch {
    // swallow-ok: out-of-domain value for a constrained inherited dataType falls back to valueType for room sync
    return undefined;
  }
}

/**
 * Resolve an incoming collab property `dataType` against the local row's existing `dataType`:
 * when a room edit carries generic `IfcReal` / `IfcInteger` (from an older participant or an
 * IFCX-reconstructed copy that lacks the measure token) for a row that already has a specific
 * numeric IFC measure `dataType`, omit the generic override so the local measure kind and unit
 * survive (#14996). Explicit measure changes (e.g. `IFCMASSMEASURE`) and non-numeric types pass through.
 */
export function resolveRoomPropertyDataType(
  incomingDataType: string | undefined,
  existingDataType: string | undefined,
  incomingValue?: unknown,
  explicit = false,
): string | undefined {
  if (!incomingDataType) return undefined;
  const incoming = incomingDataType.trim().toUpperCase();
  const existing = existingDataType?.trim().toUpperCase();
  if (
    !explicit &&
    GENERIC_NUMERIC_TYPES.has(incoming) &&
    (isNumericMeasureDataType(existing) || (incoming === 'IFCINTEGER' && existing === 'IFCREAL'))
  ) {
    return undefined;
  }
  // Room wire encodes an untyped null (`PropertyValueType.String` + null) as `{ type: 'IfcText', value: null }`:
  // omit that wire fallback when the target row is already untyped so an unset property with an authored unit keeps it.
  if (!explicit && incomingValue === null && incoming === 'IFCTEXT' && !existing) {
    return undefined;
  }
  return incomingDataType;
}

/**
 * The measure type and unit to write for a property as the room has it, over `own`, the property as it is here.
 * No unit means: the one the property has in the file, by its own reference, while the kind of measure stays.
 * A unit that is named again is that one, unless it was `named` in this session: written by its name, it could
 * become another record, or none. It stays named where the measure type of `own` is not known (#14996).
 */
export function roomPropertyDeclaration(
  dataType: string | undefined, unit: string | undefined, value: unknown,
  own: Pick<Property, 'dataType' | 'unit' | 'value'> | undefined, named = false, explicit = false,
): { dataType: string | undefined; unit: string | undefined } {
  const resolved = resolveRoomPropertyDataType(dataType, own?.dataType, value, explicit);
  const comparable = resolved === undefined || own?.dataType !== undefined || own?.value === null;
  return { dataType: resolved, unit: !named && comparable && unit === own?.unit ? undefined : unit };
}

/** An edit made in the room, for the same property of `file`. A renamed one keeps the unit marks it was recorded with. */
export function sourcePropertyEdit(edit: Mutation, file: IfcDataStore, view?: MutablePropertyView): Mutation {
  if ((edit.type !== 'UPDATE_PROPERTY' && edit.type !== 'CREATE_PROPERTY') || !edit.psetName || !edit.propName) return edit;
  const own = findPropertyInSets(file.getProperties(edit.entityId), edit.psetName, edit.propName);
  if (!own) return edit;
  const { dataType: givenType, unit: givenUnit, ...rest } = edit;
  const explicit = givenType !== undefined && !isImplicitRemoteProperty(view, edit.id);
  const { dataType, unit } = roomPropertyDeclaration(givenType, givenUnit, edit.newValue, own, edit.propertyRename === true, explicit);
  return { ...rest, ...(dataType !== undefined && { dataType }), ...(unit !== undefined && { unit }) };
}

/** Map a collab IFC type string back to the closest `PropertyValueType`. */
export function propertyValueTypeFor(ifcType: string): PropertyValueType {
  switch (ifcType) {
    case 'IfcBoolean':
    case 'IfcLogical':
      return PropertyValueType.Boolean;
    case 'IfcInteger':
      return PropertyValueType.Integer;
    case 'IfcReal':
      return PropertyValueType.Real;
    case 'IfcIdentifier':
      return PropertyValueType.Identifier;
    case 'IfcText':
      return PropertyValueType.Text;
    default:
      try { return validatePropertyDataType(null, ifcType).valueType; }
      catch { console.warn('Unsupported collab property type; using the label fallback'); return PropertyValueType.Label; }
  }
}
