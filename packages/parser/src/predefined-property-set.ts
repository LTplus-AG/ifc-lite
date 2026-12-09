/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from './columnar-parser.js';
import { extractAllEntityAttributes, namedAttributeValues } from './columnar-parser-root-attributes.js';
import { getAttributeTypeForSchema } from './ifc-schema.js';
import { PropertyValueType } from '@ifc-lite/data';
import type { ExtractedProperty } from './property-value-parser.js';

/**
 * The door and window lining and panel sets: predefined property sets whose
 * properties are the entity's own attributes, not `IfcProperty` records
 * behind `HasProperties`.
 */
export const PREDEFINED_PROPERTY_SET_CLASSES: ReadonlySet<string> = new Set([
  'IFCDOORLININGPROPERTIES',
  'IFCDOORPANELPROPERTIES',
  'IFCWINDOWLININGPROPERTIES',
  'IFCWINDOWPANELPROPERTIES',
]);

/** One attribute of a predefined property set, in the file's own units. */
export interface PredefinedPropertyValue {
  name: string;
  value: string | number | boolean;
  /** The attribute's declared EXPRESS type (`IFCPOSITIVELENGTHMEASURE`); undefined when the schema does not know it. */
  dataType?: string;
}

/**
 * Read one predefined property set like a property set: its name is the
 * entity's `Name`, its properties are the schema attributes after the
 * `IfcPropertySetDefinition` header (`GlobalId`, `OwnerHistory`, `Name`,
 * `Description`) that hold a value. Records with an unset or empty `Name`
 * intentionally read as `null` rather than synthesising a class-name fallback,
 * matching the IDS bridge's `Name`-keyed lookup and `#3530` (never fabricating
 * placeholder property-set names). Values are as written; a caller that needs
 * SI scales a measure by its `dataType` (the IDS bridge does).
 *
 * `typeName` is the STEP class of the entity. `attributes` are the entity's
 * current positional attributes when an overlay has edited them; without it the
 * source record is read.
 */
const HEADER_ATTRS = new Set(['GlobalId', 'OwnerHistory', 'Name', 'Description']);

export function readPredefinedPropertySet(
  store: IfcDataStore,
  psetId: number,
  typeName: string,
  attributes?: readonly unknown[],
): { name: string; globalId?: string; properties: PredefinedPropertyValue[] } | null {
  const tu = typeName.toUpperCase();
  const all = attributes
    ? namedAttributeValues(tu, attributes, undefined, store.schemaVersion)
    : extractAllEntityAttributes(store, psetId, { includeDisplaySkipped: true });
  let name: unknown;
  let globalId: unknown;
  const properties: PredefinedPropertyValue[] = [];
  for (const a of all) {
    if (a.name === 'Name') name = a.value;
    else if (a.name === 'GlobalId') globalId = a.value;
    else if (!HEADER_ATTRS.has(a.name) && a.value !== '') {
      // Unknown to the schema means unknown: a dataType check fails rather than passing unchecked (#5224).
      properties.push({
        name: a.name,
        value: a.value,
        dataType: getAttributeTypeForSchema(tu, a.name, store.schemaVersion)?.toUpperCase(),
      });
    }
  }
  if (typeof name !== 'string' || !name) return null;
  return typeof globalId === 'string' ? { name, globalId, properties } : { name, properties };
}

/**
 * A predefined property set in the shape `extractPsetsFromIds` returns. A
 * measure stays in the file's unit like every other property value without an
 * explicit `Unit`; its `dataType` names the measure for a consumer that scales.
 * A set with no valued attribute is left out, as an empty `IfcPropertySet` is
 * (see {@link readPredefinedPropertySetNames} for the edit guard's own read).
 * The result is marked `predefined`: it cannot be edited (see `PropertySet`).
 */
let keepEmptyPredefinedSets = false;

/** True while `readPredefinedPropertySetNames` is collecting record names for the edit guard. */
export function isReadingPredefinedSetNames(): boolean {
  return keepEmptyPredefinedSets;
}

/**
 * Names of the predefined property sets `id` carries, INCLUDING a set with no
 * valued attribute, which {@link extractedPredefinedSet} leaves out of the
 * display readers. The edit guard needs the record, not its values: an edit
 * that creates an `IfcPropertySet` beside an existing, all-unset lining record
 * is the same defect as one beside a valued record.
 */
export function readPredefinedPropertySetNames(read: () => ReadonlyArray<{ name: string; predefined?: true }>): string[] {
  keepEmptyPredefinedSets = true;
  try {
    return read().filter(set => set.predefined).map(set => set.name);
  } finally {
    keepEmptyPredefinedSets = false;
  }
}

export function extractedPredefinedSet(
  store: IfcDataStore,
  psetId: number,
  typeName: string,
  attributes?: readonly unknown[],
): { name: string; globalId?: string; properties: ExtractedProperty[]; predefined: true } | null {
  const set = readPredefinedPropertySet(store, psetId, typeName, attributes);
  if (!set || (!set.properties.length && !keepEmptyPredefinedSets)) return null;
  const properties = set.properties.map(({ name, value, dataType }): ExtractedProperty => {
    const type: number = typeof value === 'boolean'
      ? PropertyValueType.Boolean
      : typeof value === 'number'
        ? (dataType === 'IFCINTEGER' || dataType === 'IFCCOUNTMEASURE' ? PropertyValueType.Integer
          : dataType === 'IFCREAL' || dataType?.endsWith('MEASURE') || dataType?.endsWith('RATIO') ? PropertyValueType.Real
          : Number.isInteger(value) ? PropertyValueType.Integer : PropertyValueType.Real)
        : PropertyValueType.String;
    return dataType ? { name, type, value, dataType } : { name, type, value };
  });
  const out: { name: string; globalId?: string; properties: ExtractedProperty[]; predefined: true } = { name: set.name, properties, predefined: true };
  if (set.globalId !== undefined) out.globalId = set.globalId;
  return out;
}
