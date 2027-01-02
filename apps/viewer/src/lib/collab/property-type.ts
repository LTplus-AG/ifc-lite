/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType, type Property } from '@ifc-lite/data';
import { validatePropertyDataType } from '@ifc-lite/export';
import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import { measureUnit, type IfcDataStore } from '@ifc-lite/parser';
import { findPropertyInSets } from '@ifc-lite/query';

const GENERIC_NUMERIC_TYPES = new Set(['IFCREAL', 'IFCINTEGER']);
const RATIO_MEASURES = new Set(['RATIOMEASURE', 'NORMALISEDRATIOMEASURE', 'POSITIVERATIOMEASURE']);
const EXTRA_NUMERIC_TYPES = new Set([
  'REAL', 'INTEGER', 'COUNTMEASURE', 'NUMERICMEASURE',
  'POSITIVEINTEGER', 'NONNEGATIVEINTEGER', 'PARAMETERVALUE', 'CONTEXTDEPENDENTMEASURE',
]);
/** Wire provenance marker for a property edit whose IFC `dataType` was explicitly chosen by the caller (#14996). */
export const EXPLICIT_PROPERTY_SOURCE = 'manual:explicit';
const implicitRemotePropertyIds = new WeakMap<MutablePropertyView, Set<string>>();

/** Whether an IFC dataType token is generic `IfcReal` or `IfcInteger`. */
export function isGenericNumericDataType(dataType: string | undefined): boolean {
  const up = dataType?.trim().toUpperCase();
  return Boolean(up && GENERIC_NUMERIC_TYPES.has(up));
}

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

function isNumericDataType(dataType: string): boolean {
  const up = dataType.trim().toUpperCase();
  const key = up.startsWith('IFC') ? up.slice(3) : up;
  if (key === 'DESCRIPTIVEMEASURE') return false;
  return RATIO_MEASURES.has(key) || EXTRA_NUMERIC_TYPES.has(key) || measureUnit(up) !== undefined;
}

function measureKindOf(dataType: string | undefined): string | undefined {
  const trimmed = dataType?.trim();
  if (!trimmed) return undefined;
  const up = trimmed.toUpperCase();
  const key = up.startsWith('IFC') ? up.slice(3) : up;
  if (key === 'REAL' || key === 'INTEGER') return 'NUMBER';
  if (RATIO_MEASURES.has(key)) return 'RATIO';
  const unit = measureUnit(up);
  if (unit?.kind === 'typed') return unit.unitType;
  if (unit?.kind === 'monetary') return 'MONETARY';
  return key;
}

function valueFamilyOf(dataType: string | undefined, value: unknown): 'number' | 'string' | 'boolean' | 'logical' | undefined {
  if (dataType !== undefined) {
    const up = dataType.trim().toUpperCase();
    if (isNumericDataType(up)) return 'number';
    if (up.includes('BOOLEAN')) return 'boolean';
    if (up.includes('LOGICAL')) return 'logical';
    return 'string';
  }
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'string') return 'string';
  return undefined;
}

function declarationKeepsOwnKind(
  own: { dataType?: string; value?: unknown },
  resolved: string | undefined,
  nextFamily: 'number' | 'string' | 'boolean' | 'logical' | undefined,
): boolean {
  if (own.value === null && own.dataType === undefined && nextFamily === 'number') {
    return resolved === undefined || isNumericDataType(resolved);
  }
  if (resolved !== undefined) {
    return own.dataType !== undefined && measureKindOf(own.dataType) === measureKindOf(resolved);
  }
  const ownFamily = valueFamilyOf(own.dataType, own.value);
  return ownFamily === undefined || nextFamily === undefined || ownFamily === nextFamily;
}

/** Whether omitting `unit` (`undefined`) over `own` still inherits `own.unit` (mirrors `keepsPropertyUnit`). */
function declarationKeepsOwnUnit(
  own: { dataType?: string; unit?: string; value?: unknown } | undefined,
  resolved: string | undefined,
  value: unknown,
): boolean {
  if (!own) return false;
  const nextFamily = valueFamilyOf(resolved, value);
  const effectiveFamily = nextFamily ?? valueFamilyOf(own.dataType, own.value);
  if ((value === null || value === undefined) && (effectiveFamily === 'number' || effectiveFamily === 'string' || effectiveFamily === undefined)) {
    return resolved === undefined || !isNumericDataType(resolved) || declarationKeepsOwnKind(own, resolved, 'number');
  }
  if (effectiveFamily !== 'number') return false;
  return declarationKeepsOwnKind(own, resolved, nextFamily);
}

/**
 * When a local plain edit (`explicitDataType === undefined`) overwrites an existing SET overlay row that carried
 * an explicit/remote `dataType` (such as explicit `IFCINTEGER` or `IFCREAL` + `mm` over a file `IFCLENGTHMEASURE`),
 * carry that overlay declaration and compatible unit forward while the new value fits, instead of reverting to the
 * underlying file row (#14996).
 */
export function inheritedLocalPropertyDeclaration(
  prior: { operation: string; dataType?: string; unit?: string; value?: unknown } | undefined,
  value: unknown,
  valueType: PropertyValueType,
  explicitDataType: string | undefined,
): { valueType: PropertyValueType; dataType: string | undefined; unit: string | undefined } {
  if (explicitDataType !== undefined || prior?.operation !== 'SET' || prior.dataType === undefined) {
    return { valueType, dataType: explicitDataType, unit: undefined };
  }
  const inherited = mirroredPropertyDataType(undefined, prior.dataType, value, valueType);
  if (inherited !== undefined && (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')) {
    const validated = validatePropertyDataType(value, inherited);
    const keepUnit = prior.unit !== undefined && declarationKeepsOwnUnit(prior, validated.dataType, value);
    return { valueType: validated.valueType, dataType: validated.dataType, unit: keepUnit ? prior.unit : undefined };
  }
  if (
    isGenericNumericDataType(prior.dataType)
    && typeof value === 'number'
    && Number.isFinite(value)
    && (valueType === PropertyValueType.Real || valueType === PropertyValueType.Integer)
  ) {
    return { valueType: PropertyValueType.Real, dataType: 'IFCREAL', unit: prior.unit };
  }
  return { valueType, dataType: undefined, unit: undefined };
}

/**
 * The measure type and unit to write for a property as the room has it, over `own`, the property as it is here.
 * No unit means: the one the property has in the file, by its own reference, while the kind of measure stays.
 * A unit that is named again is that one, unless it was `named` in this session or the edit changed measure kind
 * (in which case omitting `unit` would drop it instead of inheriting `own.unit`) (#14996).
 */
export function roomPropertyDeclaration(
  dataType: string | undefined, unit: string | undefined, value: unknown,
  own: Pick<Property, 'dataType' | 'unit' | 'value'> | undefined, named = false, explicit = false,
): { dataType: string | undefined; unit: string | undefined } {
  const resolved = resolveRoomPropertyDataType(dataType, own?.dataType, value, explicit);
  const keepsOwnUnit = declarationKeepsOwnUnit(own, resolved, value);
  return { dataType: resolved, unit: !named && keepsOwnUnit && unit === own?.unit ? undefined : unit };
}

/** An edit made in the room, for the same property of `file`. A renamed one keeps the unit marks it was recorded with. */
export function sourcePropertyEdit(
  edit: Mutation,
  file: IfcDataStore,
  view?: MutablePropertyView,
  roomEntry?: { type?: string; unit?: string; source?: string },
): Mutation {
  if ((edit.type !== 'UPDATE_PROPERTY' && edit.type !== 'CREATE_PROPERTY') || !edit.psetName || !edit.propName) return edit;
  const own = findPropertyInSets(file.getProperties(edit.entityId), edit.psetName, edit.propName);
  if (!own) return edit;
  const { dataType: rawType, unit: rawUnit, ...rest } = edit;
  let givenType = rawType;
  let givenUnit = rawUnit;
  let explicit = givenType !== undefined && !isImplicitRemoteProperty(view, edit.id);
  const numericEdit = edit.valueType === PropertyValueType.Integer || edit.valueType === PropertyValueType.Real;
  if (givenType === undefined && typeof roomEntry?.type === 'string' && numericEdit) {
    const roomType = roomEntry.type.trim().toUpperCase();
    const roomUnit = givenUnit === undefined && !edit.unitRemoved && typeof roomEntry.unit === 'string' && roomEntry.unit.trim().length > 0
      ? roomEntry.unit.trim()
      : undefined;
    if (roomEntry.source === EXPLICIT_PROPERTY_SOURCE && isGenericNumericDataType(roomType)) {
      givenType = roomType === 'IFCINTEGER' && edit.valueType === PropertyValueType.Real ? 'IFCREAL' : roomType;
      explicit = true;
      if (roomUnit !== undefined) givenUnit = roomUnit;
    } else if (!isGenericNumericDataType(roomType) && isNumericDataType(roomType) && measureKindOf(roomType) !== measureKindOf(own.dataType)) {
      givenType = roomType;
      if (roomUnit !== undefined) givenUnit = roomUnit;
    }
  }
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
