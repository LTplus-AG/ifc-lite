/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure IFC property value parsing, type detection, and display formatting
 * helpers shared by `PropertyEditor` and its inline edit tests.
 */

import { PropertyValueType } from '@ifc-lite/data';
import type { PropertyValue } from '@ifc-lite/mutations';
import type { TranslationKey } from '@/i18n';

/**
 * Extract the raw value from typed IFC values.
 * Handles: arrays like `[IFCLABEL, value]`, strings like `"IFCLABEL,value"`.
 */
export function extractRawValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;

  if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && value[0].toUpperCase().startsWith('IFC')) {
    return value[1];
  }

  if (typeof value === 'string') {
    const match = value.match(/^(IFC[A-Z0-9_]+),(.*)$/i);
    if (match) return match[2];
  }

  return value;
}

export function formatValue(value: unknown): string {
  const raw = extractRawValue(value);
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'boolean') return raw ? 'true' : 'false';
  if (typeof raw === 'number') return raw.toString();
  if (Array.isArray(raw)) return JSON.stringify(raw);
  return String(raw);
}

export function formatDisplayValue(value: unknown, t: (key: TranslationKey) => string): string {
  const raw = extractRawValue(value);
  if (raw === null || raw === undefined) return '\u2014';
  if (typeof raw === 'boolean') {
    return raw ? t('propertyEditor.inline.true') : t('propertyEditor.inline.false');
  }
  if (typeof raw === 'number') {
    return Number.isInteger(raw)
      ? raw.toLocaleString()
      : raw.toLocaleString(undefined, { maximumFractionDigits: 6 });
  }
  if (Array.isArray(raw)) return JSON.stringify(raw);

  const strVal = String(raw);
  const upper = strVal.toUpperCase();
  if (upper === '.T.') return t('propertyEditor.inline.true');
  if (upper === '.F.') return t('propertyEditor.inline.false');
  if (upper === '.U.') return t('common.unknown');
  return strVal;
}

export function detectValueType(value: unknown, fallback: PropertyValueType): PropertyValueType {
  if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string') {
    const typeName = value[0].toUpperCase();
    if (typeName === 'IFCBOOLEAN' || typeName === 'IFCLOGICAL') return PropertyValueType.Boolean;
    if (typeName === 'IFCREAL') return PropertyValueType.Real;
    if (typeName === 'IFCINTEGER') return PropertyValueType.Integer;
    if (typeName === 'IFCIDENTIFIER') return PropertyValueType.Identifier;
    if (typeName === 'IFCLABEL') return PropertyValueType.Label;
    if (typeName === 'IFCTEXT') return PropertyValueType.String;
  }

  if (typeof value === 'string') {
    const match = value.match(/^(IFC[A-Z0-9_]+),/i);
    if (match) {
      const typeName = match[1].toUpperCase();
      if (typeName === 'IFCBOOLEAN' || typeName === 'IFCLOGICAL') return PropertyValueType.Boolean;
      if (typeName === 'IFCREAL') return PropertyValueType.Real;
      if (typeName === 'IFCINTEGER') return PropertyValueType.Integer;
      if (typeName === 'IFCIDENTIFIER') return PropertyValueType.Identifier;
      if (typeName === 'IFCLABEL') return PropertyValueType.Label;
      if (typeName === 'IFCTEXT') return PropertyValueType.String;
    }

    const upper = value.toUpperCase();
    if (upper === '.T.' || upper === '.F.' || upper === '.U.') {
      return PropertyValueType.Boolean;
    }
  }

  const raw = extractRawValue(value);
  if (typeof raw === 'boolean') return PropertyValueType.Boolean;
  if (typeof raw === 'number') {
    return Number.isInteger(raw) ? PropertyValueType.Integer : PropertyValueType.Real;
  }

  return fallback;
}

export function getTypeNameKey(type: PropertyValueType): TranslationKey {
  switch (type) {
    case PropertyValueType.Label: return 'propertyEditor.valueType.label';
    case PropertyValueType.Identifier: return 'propertyEditor.valueType.identifier';
    case PropertyValueType.Real: return 'propertyEditor.valueType.real';
    case PropertyValueType.Integer: return 'propertyEditor.valueType.integer';
    case PropertyValueType.Boolean: return 'propertyEditor.valueType.boolean';
    case PropertyValueType.Logical: return 'propertyEditor.valueType.logical';
    default: return 'propertyEditor.valueType.string';
  }
}

/** Sentinel: a Real/Integer {@link parseValue} input isn't a number at all — callers must refuse the save. */
export const PARSE_INVALID = Symbol('property-editor-parse-invalid');

export function parseValue(value: string, type: PropertyValueType): PropertyValue | typeof PARSE_INVALID {
  switch (type) {
    case PropertyValueType.Real:
      return value === '' ? null : (Number.isNaN(parseFloat(value)) ? PARSE_INVALID : parseFloat(value));
    case PropertyValueType.Integer:
      return value === '' ? null : (Number.isNaN(parseInt(value, 10)) ? PARSE_INVALID : parseInt(value, 10));
    case PropertyValueType.Boolean:
    case PropertyValueType.Logical:
      if (value === '') return null;
      return value.toLowerCase() === 'true';
    default:
      return value;
  }
}
