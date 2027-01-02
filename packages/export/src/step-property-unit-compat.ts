/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Measure-kind compatibility checks for preserving a source property's `Unit`
 * reference during STEP export (#14996). Mirrors `property-unit-kind.ts` in
 * `@ifc-lite/mutations` using `@ifc-lite/parser`'s canonical `measureUnit`.
 */

import { PropertyValueType } from '@ifc-lite/data';
import { measureUnit, type IfcEntity } from '@ifc-lite/parser';
import { withoutComments } from './step-comment-skip.js';

const RATIO_MEASURES = new Set(['RATIOMEASURE', 'NORMALISEDRATIOMEASURE', 'POSITIVERATIOMEASURE']);
const EXTRA_NUMERIC_TYPES = new Set([
  'REAL', 'INTEGER', 'COUNTMEASURE', 'NUMERICMEASURE',
  'POSITIVEINTEGER', 'NONNEGATIVEINTEGER', 'PARAMETERVALUE', 'CONTEXTDEPENDENTMEASURE',
]);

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

function valueTypeFamily(type: PropertyValueType | undefined): string | undefined {
  if (type === undefined) return undefined;
  switch (type) {
    case PropertyValueType.String:
    case PropertyValueType.Label:
    case PropertyValueType.Identifier:
    case PropertyValueType.Text:
      return 'string';
    case PropertyValueType.Real:
    case PropertyValueType.Integer:
      return 'number';
    case PropertyValueType.Boolean: return 'boolean';
    case PropertyValueType.Logical: return 'logical';
    case PropertyValueType.Enum: return 'enum';
    case PropertyValueType.Reference: return 'reference';
    case PropertyValueType.List: return 'list';
    default: return String(type);
  }
}

function typedPair(attr: unknown): readonly [string, unknown] | undefined {
  if (Array.isArray(attr) && attr.length === 2 && typeof attr[0] === 'string' && /^IFC[A-Z0-9_]+$/i.test(attr[0])) return [attr[0].toUpperCase(), attr[1]];
  if (attr && typeof attr === 'object' && !Array.isArray(attr) && 'typed' in attr) {
    const typed = (attr as { typed?: { type?: unknown; value?: unknown } }).typed;
    if (typed && typeof typed.type === 'string') return [typed.type.toUpperCase(), typed.value];
  }
  return undefined;
}

function typeFromTyped(typeName: string, inner: unknown): PropertyValueType {
  if (typeName.includes('BOOLEAN')) return PropertyValueType.Boolean;
  if (typeName.includes('LOGICAL')) return PropertyValueType.Logical;
  if (typeof inner === 'number') {
    if (typeName === 'IFCINTEGER' || typeName === 'IFCCOUNTMEASURE') return PropertyValueType.Integer;
    if (typeName === 'IFCREAL' || typeName.endsWith('MEASURE') || typeName.endsWith('RATIO')) return PropertyValueType.Real;
    return Number.isInteger(inner) ? PropertyValueType.Integer : PropertyValueType.Real;
  }
  return PropertyValueType.String;
}

function sourceShape(record: IfcEntity): { type: PropertyValueType; dataType?: string; isUnset?: boolean } {
  const attrs = record.attributes ?? [];
  const kind = record.type.toUpperCase();
  if (kind === 'IFCPROPERTYBOUNDEDVALUE') {
    const pair = typedPair(attrs[5]) ?? typedPair(attrs[2]) ?? typedPair(attrs[3]);
    const hasBound = attrs[5] != null || attrs[2] != null || attrs[3] != null;
    return { type: hasBound ? PropertyValueType.Real : PropertyValueType.String, dataType: pair?.[0], isUnset: !hasBound };
  }
  if (kind === 'IFCPROPERTYLISTVALUE') {
    const list = attrs[2];
    let shared: string | undefined;
    let itemType: PropertyValueType = PropertyValueType.String;
    if (Array.isArray(list) && list.length > 0) {
      for (const item of list) {
        const pair = typedPair(item);
        if (!pair || (shared !== undefined && shared !== pair[0])) {
          shared = undefined;
          itemType = PropertyValueType.String;
          break;
        }
        shared = pair[0];
        itemType = typeFromTyped(pair[0], pair[1]);
      }
    }
    return { type: itemType, dataType: shared };
  }
  const nominal = attrs[2];
  if (nominal === null || nominal === undefined) return { type: PropertyValueType.String, isUnset: true };
  const pair = typedPair(nominal);
  if (pair) return { type: typeFromTyped(pair[0], pair[1]), dataType: pair[0] };
  if (typeof nominal === 'number') return { type: Number.isInteger(nominal) ? PropertyValueType.Integer : PropertyValueType.Real };
  if (typeof nominal === 'boolean') return { type: PropertyValueType.Boolean };
  if (nominal === '.T.' || nominal === '.F.') return { type: PropertyValueType.Boolean };
  if (nominal === '.U.' || nominal === '.X.') return { type: PropertyValueType.Logical };
  return { type: PropertyValueType.String };
}

// The property reader presents a list as text. Recover the common declaration
// from the live STEP members before deciding whether its Unit is still valid.
export function sourceListType(record: IfcEntity, value: unknown): string | undefined {
  if (!Array.isArray(value) || record.type.toUpperCase() !== 'IFCPROPERTYLISTVALUE') return undefined;
  const source = sourceShape(record);
  const family = valueTypeFamily(source.type);
  if (value.length && typeof value[0] !== family && !(family === 'logical' && typeof value[0] === 'boolean')) return undefined;
  return source.dataType;
}

/** An empty number or text is written `$`: the property was cleared and is still in its unit. */
function isCleared(type: PropertyValueType, value: unknown): boolean {
  const family = valueTypeFamily(type);
  return (value === null || value === undefined) && (family === 'number' || family === 'string');
}

/** Whether an edited property may keep the source record's `Unit` reference: `keepsPropertyUnit` for a STEP record. */
export function sourceRecordKeepsUnit(
  record: IfcEntity,
  nextType: PropertyValueType | undefined,
  nextDataType: string | undefined,
  nextValue: unknown,
  member: string | undefined,
): boolean {
  if (nextType === PropertyValueType.List) {
    return member !== undefined && isNumericDataType(member)
      && (nextDataType === undefined || measureKindOf(nextDataType) === measureKindOf(member));
  }
  const type = nextType ?? sourceShape(record).type;
  if (isCleared(type, nextValue)) {
    // A text type names no measure. Only a measure of another kind takes the unit away.
    return nextDataType === undefined || !isNumericDataType(nextDataType)
      || sourceRecordKeepsKind(record, PropertyValueType.Real, nextDataType);
  }
  // Only a number takes over a unit.
  return valueTypeFamily(type) === 'number' && sourceRecordKeepsKind(record, nextType, nextDataType);
}

/** Whether a property still has the source record's measure kind and value family. */
export function sourceRecordKeepsKind(
  record: IfcEntity,
  nextType: PropertyValueType | undefined,
  nextDataType: string | undefined,
): boolean {
  const { type: baseType, dataType: baseDataType, isUnset } = sourceShape(record);
  const nextFamily = valueTypeFamily(nextType);
  if (
    isUnset &&
    baseDataType === undefined &&
    nextFamily === 'number' &&
    (nextDataType === undefined || isNumericDataType(nextDataType))
  ) {
    return true;
  }
  const nextKind = measureKindOf(nextDataType);
  if (nextKind !== undefined) {
    const baseKind = measureKindOf(baseDataType);
    if (baseKind === undefined) return false;
    if (
      nextType !== undefined &&
      valueTypeFamily(baseType) !== nextFamily &&
      nextType !== PropertyValueType.Real &&
      nextType !== PropertyValueType.Integer
    ) {
      return false;
    }
    return baseKind === nextKind;
  }
  if (nextType === undefined) return true;
  return valueTypeFamily(baseType) === nextFamily;
}

/** Fast-path check for `patchSourceProperty` (where `mutation.dataType` is guaranteed absent): whether the edit clears the source `NominalValue` slot, or puts a number where a number or nothing was. */
export function sourceSlotKeepsUnit(nominalSlot: string, nextType: PropertyValueType | undefined, nextValue: unknown): boolean {
  const text = withoutComments(nominalSlot);
  if (text === '$' && valueTypeFamily(nextType) === 'number') return true;
  const match = /^([A-Za-z_]\w*)\s*\(([\s\S]*)\)$/.exec(text);
  let sourceType: PropertyValueType = PropertyValueType.String;
  if (match) {
    const typeName = match[1].toUpperCase();
    const inner = match[2].trim();
    if (typeName.includes('BOOLEAN')) sourceType = PropertyValueType.Boolean;
    else if (typeName.includes('LOGICAL')) sourceType = PropertyValueType.Logical;
    else if (/^[+-]?\d+(?:\.\d*(?:[Ee][+-]?\d+)?)?$/.test(inner)) {
      sourceType = typeFromTyped(typeName, Number(inner));
    }
  } else if (text === '.T.' || text === '.F.') {
    sourceType = PropertyValueType.Boolean;
  } else if (text === '.U.' || text === '.X.') {
    sourceType = PropertyValueType.Logical;
  } else if (/^[+-]?\d+(?:\.\d*(?:[Ee][+-]?\d+)?)?$/.test(text)) {
    sourceType = text.includes('.') || /[Ee]/.test(text) ? PropertyValueType.Real : PropertyValueType.Integer;
  }
  const type = nextType ?? sourceType;
  if (isCleared(type, nextValue)) return true;
  return valueTypeFamily(type) === 'number' && valueTypeFamily(sourceType) === 'number';
}
