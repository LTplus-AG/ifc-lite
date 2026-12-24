/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcAttributeValue, SharedFileRecords } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { decodeRoomAttributeValue } from './entity-reference-wire.js';
import { attributeNamesForStore } from './schema-attribute-names.js';

interface StructuredEntity {
  attributes?: Readonly<Record<string, unknown>>;
}

const PROPERTY = 'bsi::ifc::prop::';
const FILE_SCHEMAS: readonly SharedFileRecords['schemaVersion'][] = ['IFC2X3', 'IFC4', 'IFC4X3'];

/**
 * Whether a new element can refer to this entity as to the record of a file (#14903). The seed gives an element of the
 * file only some of its attributes, and a shared record can lack one that refers too far. Of a storey its placement is
 * enough, of an owner history that there is one.
 */
function isUsableRecord(type: string, names: readonly string[], attributes: Readonly<Record<string, unknown>>): boolean {
  switch (type.toUpperCase()) {
    case 'IFCBUILDINGSTOREY': return `${PROPERTY}ObjectPlacement` in attributes;
    case 'IFCOWNERHISTORY': return true;
    default: return names.length > 0 && names[0] !== 'GlobalId' && names.every((name) => `${PROPERTY}${name}` in attributes);
  }
}

/** Restore CRDT attributes onto an IFCX store's otherwise-empty positional entity rows. */
export function hydrateStructuredEntityAttributes(
  store: IfcDataStore,
  pathToId: ReadonlyMap<string, number>,
  structuredForPath: (path: string) => StructuredEntity | undefined,
  /** The schema of the STEP file that was shared; none for an IFCX file. */
  schemaVersion?: string,
): string[] {
  const fileSchema = FILE_SCHEMAS.find((schema) => schema === schemaVersion);
  const records = new Map<number, { type: string; attributes: IfcAttributeValue[] }>();
  // First, since the schema says where each attribute goes.
  if (fileSchema) store.sharedFile = { schemaVersion: fileSchema, records };
  const baseGetEntity = store.getEntity.bind(store);
  const baseGetEntitiesByType = store.getEntitiesByType.bind(store);
  const hydrated = new Map<number, IfcAttributeValue[]>();
  const diagnostics: string[] = [];
  for (const [path, expressId] of pathToId) {
    const base = baseGetEntity(expressId);
    const structured = structuredForPath(path);
    if (!base || !structured?.attributes) continue;
    const names = attributeNamesForStore(store, base.type);
    // A STEP-backed room payload may already have positional values attached
    // by `attachRoomStepSource` (including GlobalId and relationship slots).
    // CRDT structure is intentionally sparse, so hydrate it as an overlay;
    // starting from all-null silently erased every omitted parsed value.
    const values: IfcAttributeValue[] = Array.from(
      { length: Math.max(names.length, base.attributes.length) },
      (_, index) => index < base.attributes.length ? base.attributes[index] : null,
    );
    let complete = true;
    for (const [key, value] of Object.entries(structured.attributes)) {
      if (!key.startsWith(PROPERTY)) continue;
      const name = key.slice(PROPERTY.length);
      const index = names.indexOf(name);
      if (index < 0) continue;
      const decoded = decodeRoomAttributeValue(store, value);
      if (!decoded.ok) {
        diagnostics.push(`${path}.${name}: ${decoded.reason}`);
        complete = false;
        continue;
      }
      values[index] = decoded.value as IfcAttributeValue;
    }
    hydrated.set(expressId, values);
    if (complete && isUsableRecord(base.type, names, structured.attributes)) records.set(expressId, { type: base.type, attributes: values });
  }
  store.getEntity = (expressId) => {
    const base = baseGetEntity(expressId);
    const attributes = hydrated.get(expressId);
    return base && attributes ? { ...base, attributes } : base;
  };
  store.getEntitiesByType = (typeName) => baseGetEntitiesByType(typeName).map((base) => {
    const attributes = hydrated.get(base.expressId);
    return attributes ? { ...base, attributes } : base;
  });
  return diagnostics;
}
