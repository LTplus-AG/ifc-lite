/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcAttributeValue, SharedFileRecords } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { refusedReferenceListText } from './attribute-edit-wire.js';
import { decodeRoomSlotValue, isCurveTrimAttribute, referencedExpressIds } from './entity-reference-wire.js';
import { FILE_RECORDS_UNAVAILABLE, OPENING_HOST_CLASS } from './file-records.js';
import { attributeNamesForStore, referenceAttributeSlotsForStore } from './schema-attribute-names.js';

interface StructuredEntity {
  attributes?: Readonly<Record<string, unknown>>;
}

const PROPERTY = 'bsi::ifc::prop::';
const FILE_SCHEMAS: readonly SharedFileRecords['schemaVersion'][] = ['IFC2X3', 'IFC4', 'IFC4X3'];

/** What the room has of a record that a new element could refer to. */
interface FoundRecord {
  path: string;
  type: string;
  attributes: IfcAttributeValue[];
  /** The attributes it should have and does not. */
  lacks: string[];
  /** It lacks nothing, and every value could be read. */
  complete: boolean;
  refersTo: Set<number>;
}

const isStorey = ({ type }: { type: string }): boolean => /^IFCBUILDINGSTOREY$/i.test(type);
const isContext = ({ type }: { type: string }): boolean => /^IFCGEOMETRICREPRESENTATION(SUB)?CONTEXT$/i.test(type);

/**
 * The attributes a new element needs of this entity when it refers to it as to the record of a file (#14903), or `null`
 * for an element: the seed gives it only some of its attributes. Of a storey its placement is enough, of an owner
 * history that there is one.
 */
function neededAttributes(type: string, names: readonly string[]): readonly string[] | null {
  if (isStorey({ type })) return ['ObjectPlacement'];
  if (type.toUpperCase() === 'IFCOWNERHISTORY') return [];
  if (names[0] !== 'GlobalId') return names.length ? names : null;
  // A room-authored root has a path instead of a GlobalId slot. File roots can
  // be sparse, so require the actual host and relationship slots before use.
  if (OPENING_HOST_CLASS.test(type) || /^IFCOPENINGELEMENT$/i.test(type)) return ['ObjectPlacement', 'Representation'];
  if (/^IFCREL(VOIDSELEMENT|FILLSELEMENT|CONTAINEDINSPATIALSTRUCTURE|DEFINESBYTYPE|ASSOCIATESMATERIAL)$/i.test(type)) return names.slice(4, 6);
  return null;
}

/**
 * Those of the found records that are whole: complete, and so is every record they refer to, however far. A placement
 * whose point lost its coordinates would put an element in the wrong place. The contexts are taken all or none, as the
 * owner shares them: without one, an element would be drawn in another context than the file has for it.
 *
 * `lacking` names what is missing in the records that a storey or a context depends on.
 */
function wholeRecords(store: IfcDataStore, found: ReadonlyMap<number, FoundRecord>): { whole: Map<number, FoundRecord>; lacking: string[] } {
  const referrers = new Map<number, number[]>(), broken: number[] = [];
  const isElement = (id: number) => attributeNamesForStore(store, store.getEntity(id)?.type ?? '')[0] === 'GlobalId';
  for (const [id, { complete, refersTo }] of found) {
    if (!complete) broken.push(id);
    for (const other of refersTo) {
      if (isElement(other)) continue;
      if (!found.has(other)) broken.push(id);
      const known = referrers.get(other);
      if (known) known.push(id); else referrers.set(other, [id]);
    }
  }
  const whole = new Map(found);
  for (let id = broken.pop(); id !== undefined; id = broken.pop()) {
    if (whole.delete(id)) broken.push(...referrers.get(id) ?? []);
  }
  const contexts = [...found].filter(([, record]) => isContext(record)).map(([id]) => id);
  if (contexts.some((id) => !whole.has(id))) for (const id of contexts) whole.delete(id);

  // A set also visits what is added to it meanwhile.
  const needed = new Set([...found].filter(([, record]) => isContext(record) || isStorey(record)).map(([id]) => id)), lacking: string[] = [];
  for (const id of needed) {
    const record = found.get(id);
    if (!record) continue;
    for (const other of record.refersTo) needed.add(other);
    // A storey without a word about its placement is in every room of an older version. The tools say so when one is used.
    if (!isStorey(record)) for (const name of record.lacks) lacking.push(`${record.path}.${name}: missing`);
  }
  return { whole, lacking };
}

/** Restore CRDT attributes onto an IFCX store's otherwise-empty positional entity rows. */
export function hydrateStructuredEntityAttributes(
  store: IfcDataStore,
  pathToId: ReadonlyMap<string, number>,
  structuredForPath: (path: string) => StructuredEntity | undefined,
  /** The schema of the STEP file that was shared; none for an IFCX file. */
  schemaVersion?: string,
  /** Non-queryable helper records kept out of `store.entities`, keyed by room expressId. */
  helperClasses?: ReadonlyMap<number, string>,
): string[] {
  const fileSchema = FILE_SCHEMAS.find((schema) => schema === schemaVersion);
  const records = new Map<number, { type: string; attributes: IfcAttributeValue[] }>(), found = new Map<number, FoundRecord>();
  const unavailableStoreys = new Set<number>();
  // First, since the schema says where each attribute goes.
  if (fileSchema) store.sharedFile = { schemaVersion: fileSchema, records };
  const baseGetEntity = store.getEntity.bind(store);
  const baseGetEntitiesByType = store.getEntitiesByType.bind(store);
  const referenceType = (id: number) => helperClasses?.get(id) ?? baseGetEntity(id)?.type ?? 'Unknown';
  const hydrated = new Map<number, IfcAttributeValue[]>();
  const helperEntities = new Map<number, { expressId: number; type: string; attributes: IfcAttributeValue[] }>();
  const helpersByType = new Map<string, Array<{ expressId: number; type: string; attributes: IfcAttributeValue[] }>>();
  const diagnostics: string[] = [];
  for (const [path, expressId] of pathToId) {
    const helperType = helperClasses?.get(expressId);
    const base = baseGetEntity(expressId) ?? (helperType ? { expressId, type: helperType, attributes: [] } : null);
    const given = structuredForPath(path)?.attributes;
    if (!base || !given) continue;
    if (fileSchema && given[FILE_RECORDS_UNAVAILABLE]) unavailableStoreys.add(expressId);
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
    for (const [key, value] of Object.entries(given)) {
      if (!key.startsWith(PROPERTY)) continue;
      const name = key.slice(PROPERTY.length);
      const index = names.indexOf(name);
      if (index < 0) continue;
      // The named writer reports the refusal on save. Keep the parsed IFC value here.
      if (refusedReferenceListText(store, base.type, index, value) !== undefined) {
        // Without a parsed value the record is not whole, and new elements must not refer to it.
        if (values[index] === null || values[index] === undefined) complete = false;
        continue;
      }
      const trimReferenceType = isCurveTrimAttribute(base.type, name) ? referenceType : undefined;
      const decoded = decodeRoomSlotValue(store, base.type, index, value, trimReferenceType);
      if (!decoded.ok) {
        diagnostics.push(`${path}.${name}: ${decoded.reason}`);
        complete = false;
        continue;
      }
      values[index] = decoded.value;
    }
    hydrated.set(expressId, values);
    if (helperType) {
      const entity = { expressId, type: helperType, attributes: values };
      helperEntities.set(expressId, entity);
      const key = helperType.toUpperCase();
      const list = helpersByType.get(key);
      if (list) list.push(entity); else helpersByType.set(key, [entity]);
    }
    if (fileSchema && complete && names[0] === 'GlobalId' && !isStorey({ type: base.type })) {
      // Class checks for type/material assignments also need roots without a body.
      records.set(expressId, { type: base.type, attributes: values });
    }
    const needed = fileSchema ? neededAttributes(base.type, names) : null;
    if (!needed) continue;
    // A slab without its body is still a root that a type or material can be assigned to, as in rooms shared before
    // slab bodies were. The host reader refuses an opening in it.
    if (!/^IFCSLAB/i.test(base.type)) records.delete(expressId);
    const lacks = needed.filter((name) => !(`${PROPERTY}${name}` in given)), refersTo = new Set<number>();
    const slots = referenceAttributeSlotsForStore(store, base.type);
    for (const name of needed) referencedExpressIds(values[names.indexOf(name)], slots[names.indexOf(name)] ?? false, refersTo);
    found.set(expressId, { path, type: base.type, attributes: values, lacks, complete: complete && lacks.length === 0, refersTo });
  }
  const { whole, lacking } = wholeRecords(store, found);
  for (const [expressId, { type, attributes }] of whole) records.set(expressId, { type, attributes });
  if (fileSchema) {
    const hasContexts = [...whole.values()].some((record) => isContext(record));
    const fileUnavailable = !hasContexts && unavailableStoreys.size > 0;
    store.sharedFile = {
      schemaVersion: fileSchema,
      records,
      ...(unavailableStoreys.size > 0 ? { unavailableStoreys } : {}),
      ...(fileUnavailable ? { fileUnavailable } : {}),
    };
  }
  diagnostics.push(...lacking);
  store.getEntity = (expressId) => {
    const helper = helperEntities.get(expressId);
    if (helper) return helper;
    const base = baseGetEntity(expressId);
    const attributes = hydrated.get(expressId);
    return base && attributes ? { ...base, attributes } : base;
  };
  store.getEntitiesByType = (typeName) => [
    ...baseGetEntitiesByType(typeName).map((base) => {
      const attributes = hydrated.get(base.expressId);
      return attributes ? { ...base, attributes } : base;
    }),
    ...(helpersByType.get(typeName.toUpperCase()) ?? []),
  ];
  return diagnostics;
}
