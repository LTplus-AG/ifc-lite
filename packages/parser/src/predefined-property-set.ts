/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from './columnar-parser.js';
import { getEntityRefFromStore, namedAttributeValues } from './columnar-parser-root-attributes.js';
import { EntityExtractor } from './entity-extractor.js';
import { getAttributeTypeForSchema, isKnownType } from './ifc-schema.js';
import { attrIndex } from './structural-step-values.js';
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

function readSourceAttributes(store: IfcDataStore, entityId: number): readonly unknown[] | undefined {
  if (!store.source?.length) return undefined;
  const ref = getEntityRefFromStore(store, entityId);
  if (!ref) return undefined;
  return new EntityExtractor(store.source).extractEntity(ref)?.attributes;
}

export function readPredefinedPropertySet(
  store: IfcDataStore,
  psetId: number,
  typeName: string,
  attributes?: readonly unknown[],
): { name: string; globalId?: string; properties: PredefinedPropertyValue[] } | null {
  const tu = typeName.toUpperCase();
  const rawAttrs = attributes ?? readSourceAttributes(store, psetId);
  if (!rawAttrs) return null;

  // Read header labels from raw attributes so display normalization never
  // turns quoted `'.T.'` into `true` or strips dots from `'.Lining.'`.
  const nameIdx = attrIndex(tu, 'Name', store.schemaVersion);
  const rawName = nameIdx >= 0 ? rawAttrs[nameIdx] : undefined;
  if (typeof rawName !== 'string' || !rawName) return null;
  const globalIdIdx = attrIndex(tu, 'GlobalId', store.schemaVersion);
  const rawGlobalId = globalIdIdx >= 0 ? rawAttrs[globalIdIdx] : undefined;

  const properties: PredefinedPropertyValue[] = [];
  for (const a of namedAttributeValues(tu, rawAttrs, HEADER_ATTRS, store.schemaVersion)) {
    if (a.value !== '') {
      const attrType = getAttributeTypeForSchema(tu, a.name, store.schemaVersion);
      // Entity-reference attributes (e.g. ShapeAspectStyle -> IfcShapeAspect) carry
      // file-local STEP #ids, not scalar property values.
      if (attrType && isKnownType(attrType)) continue;
      // Unknown to the schema means unknown: a dataType check fails rather than passing unchecked (#5224).
      properties.push({
        name: a.name,
        value: a.value,
        dataType: attrType?.toUpperCase(),
      });
    }
  }
  return typeof rawGlobalId === 'string' ? { name: rawName, globalId: rawGlobalId, properties } : { name: rawName, properties };
}

/**
 * A predefined property set in the shape `extractPsetsFromIds` returns. A
 * measure stays in the file's unit like every other property value without an
 * explicit `Unit`; its `dataType` names the measure for a consumer that scales.
 * A set with no valued attribute is left out, as an empty `IfcPropertySet` is
 * (see {@link readPredefinedPropertySets} for the edit guard's own read).
 * The result is marked `predefined`: it cannot be edited (see `PropertySet`).
 */
let keepEmptyPredefinedSets = false;

/** Which record a predefined property set is. */
export interface PredefinedPropertySetRef { name: string; globalId?: string; expressId?: number }

/** True while `readPredefinedPropertySets` is collecting record names for the edit guard. */
export function isReadingPredefinedSetNames(): boolean {
  return keepEmptyPredefinedSets;
}

/**
 * The predefined property sets an element carries, INCLUDING a set with no
 * valued attribute, which {@link extractedPredefinedSet} leaves out of the
 * display readers. The edit guard needs the record, not its values: an edit
 * that creates an `IfcPropertySet` beside an existing, all-unset lining record
 * is the same defect as one beside a valued record.
 */
export function readPredefinedPropertySets(read: () => ReadonlyArray<PredefinedPropertySetRef & { predefined?: true }>): PredefinedPropertySetRef[] {
  keepEmptyPredefinedSets = true;
  try {
    return read().filter(set => set.predefined)
      .map(({ name, globalId, expressId }) => ({ name, ...(globalId !== undefined && { globalId }), ...(expressId !== undefined && { expressId }) }));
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
  // Only the guard's own read names the record; a display read would offer it for editing.
  return keepEmptyPredefinedSets ? Object.assign(out, { expressId: psetId }) : out;
}
