/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The IFC records a georeferencing was read from (#14805). It is read from the source once, so it does not show what the
 * session did to those records themselves. An export has to know, but only of the records the values depend on: another
 * unit or another property set changes nothing.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { georefPsetKey, type GeoreferenceInfo, type IfcDataStore } from '@ifc-lite/parser';
import { ifc5ClassKind } from './ifc5-left-out.js';
import { isIfcxStore } from './ifc5-ifcx-compose.js';

const CONVERSIONS = ['IFCMAPCONVERSION', 'IFCMAPCONVERSIONSCALED', 'IFCRIGIDOPERATION'];
const SYSTEMS = ['IFCPROJECTEDCRS', 'IFCGEOGRAPHICCRS'];
const TEXT = 'IFCWELLKNOWNTEXT', PROPERTY_SET = 'IFCPROPERTYSET';

const DIRECT = new Set([...CONVERSIONS, ...SYSTEMS, TEXT]);

/** The records read, each with the attributes that matter, by name and by index; `null` stands for all of them. */
type Reads = Map<number, readonly string[] | null>;

const ids = (value: unknown): number[] => [value].flat().filter((id): id is number => typeof id === 'number');
const attributesOf = (dataStore: IfcDataStore, id: number): readonly unknown[] => dataStore.getEntity(id)?.attributes ?? [];

function sourceType({ entityIndex, deferredEntityIndex }: IfcDataStore, id: number | undefined): string {
  if (!id) return '';
  // @raw-entity-enumeration-ok the class a record has in the source, whatever the session did to it
  return (entityIndex?.byId.get(id) ?? deferredEntityIndex?.get(id))?.type.toUpperCase() ?? '';
}

/** A unit the parser takes for the length unit of the project: these two classes, and exactly this kind of unit. */
function isLengthUnit(dataStore: IfcDataStore, id: number): boolean {
  return ['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT'].includes(sourceType(dataStore, id))
    && String(attributesOf(dataStore, id)[1]).replace(/\./g, '').toUpperCase() === 'LENGTHUNIT';
}

/** Whether the parser stops at this length unit. It goes on to the next one when a conversion has no factor to read. */
function hasScale(dataStore: IfcDataStore, id: number): boolean {
  if (sourceType(dataStore, id) === 'IFCSIUNIT') return true;
  const measure = ids(attributesOf(dataStore, id)[3])[0];
  const factor = measure === undefined ? undefined : [attributesOf(dataStore, measure)[0]].flat().at(-1);
  return typeof factor === 'number' && factor > 0;
}

function recordsRead(dataStore: IfcDataStore, source: GeoreferenceInfo | null): Reads {
  const reads: Reads = new Map();
  const readUnit = (id: number | undefined): void => {
    if (id === undefined || reads.get(id) === null) return;
    reads.set(id, null);
    // A conversion based unit has its factor in an IfcMeasureWithUnit, which names a unit again.
    const type = sourceType(dataStore, id);
    const next = type.startsWith('IFCCONVERSIONBASEDUNIT') ? 3 : type === 'IFCMEASUREWITHUNIT' ? 1 : undefined;
    if (next !== undefined) readUnit(ids(attributesOf(dataStore, id)[next])[0]);
  };
  // @raw-entity-enumeration-ok the length unit was read from the first project of the source
  const project = dataStore.entityIndex?.byType.get('IFCPROJECT')?.[0];
  if (project !== undefined) {
    reads.set(project, ['UnitsInContext', '@8']);
    const [assignment] = ids(attributesOf(dataStore, project)[8]);
    if (assignment !== undefined) reads.set(assignment, null);
    for (const unit of assignment === undefined ? [] : ids(attributesOf(dataStore, assignment)[0])) {
      if (isLengthUnit(dataStore, unit)) {
        readUnit(unit);
        if (hasScale(dataStore, unit)) break;
      } else reads.set(unit, ['UnitType', '@1']); // the first length unit counts, and this one comes before it
    }
  }
  for (const id of [source?.mapConversion?.id, source?.projectedCRS?.id]) if (id) reads.set(id, null);
  const system = source?.projectedCRS?.id;
  if (system && sourceType(dataStore, system) === 'IFCPROJECTEDCRS') readUnit(ids(attributesOf(dataStore, system)[6])[0]);
  return reads;
}

/** The property sets of IFC2X3 that hold a georeferencing, with their properties. */
function propertyRecords(dataStore: IfcDataStore): Set<number> {
  const records = new Set<number>();
  // @raw-entity-enumeration-ok the georeferencing was read from the property sets of the source
  for (const id of dataStore.entityIndex?.byType.get(PROPERTY_SET) ?? []) {
    const attributes = attributesOf(dataStore, id);
    if (isGeorefSet(attributes[2])) for (const record of [id, ...ids(attributes[4])]) records.add(record);
  }
  return records;
}

const isGeorefSet = (name: unknown): boolean => typeof name === 'string' && georefPsetKey(name.replace(/^'|'$/g, '')) !== undefined;

/**
 * Whether the session changed, deleted or added records the georeferencing depends on. `inUse`: there is one, in the
 * source or in the edits, so that the units of the project matter too.
 */
export function editsGeoreferenceRecords(
  dataStore: IfcDataStore, view: MutablePropertyView | null | undefined, source: GeoreferenceInfo | null, inUse: boolean,
  onOmittedRecord?: (entityId: number) => void,
): boolean {
  if (typeof view?.getEditedEntityIds !== 'function') return false;
  // Any changed dependency can invalidate georeferencing. Only direct records
  // disappear entirely. Units and properties also feed values on IFCX nodes.
  let edited = false;
  const omitted = new Set<number>();
  const recordDirect = (id: number, type: string): void => {
    if (!onOmittedRecord || omitted.has(id)) return;
    const effective = view.getEntityTypeMutation(id)?.newType ?? type;
    // A record retyped as an element can still carry edits on its own node.
    if (ifc5ClassKind(effective, dataStore.schemaVersion) === 'element') return;
    omitted.add(id);
    onOmittedRecord(id);
  };
  for (const type of DIRECT) {
    for (const entity of view.getNewEntitiesOfType(type)) {
      if (!onOmittedRecord) return true;
      edited = true;
      recordDirect(entity.expressId, type);
    }
  }
  if (isIfcxStore(dataStore)) return edited; // IFCX stores georeferencing on a node, without STEP records.
  const hasConversion = CONVERSIONS.includes(sourceType(dataStore, source?.mapConversion?.id));
  const hasSystem = SYSTEMS.includes(sourceType(dataStore, source?.projectedCRS?.id));
  // A record of a kind that gave no value can give one after an edit.
  const kinds = new Set([TEXT, ...(hasConversion ? [] : CONVERSIONS), ...(hasSystem ? [] : SYSTEMS)]);
  const readsSets = !hasConversion && !hasSystem;
  if (readsSets) {
    for (const entity of view.getNewEntitiesOfType(PROPERTY_SET)) {
      if (!isGeorefSet(entity.attributes[2])) continue;
      if (!onOmittedRecord) return true;
      edited = true;
    }
  }
  const reads = inUse ? recordsRead(dataStore, source) : new Map<number, readonly string[] | null>();
  let properties: Set<number> | undefined;

  for (const id of view.getEditedEntityIds()) {
    const type = sourceType(dataStore, id), names = reads.get(id);
    if (names !== undefined || kinds.has(type) || (onOmittedRecord && DIRECT.has(type))) {
      const changes = view.getEffectiveChanges(id);
      if (!changes.length) continue;
      const matches = ({ name }: { name?: string }) => !names || names.includes(name ?? '');
      const affected = (names !== undefined || kinds.has(type)) && changes.some(matches);
      if (affected) {
        if (!onOmittedRecord) return true;
        edited = true;
      }
      if (DIRECT.has(type)) recordDirect(id, type);
    }
    if (!readsSets) continue;
    if (type === PROPERTY_SET || type.startsWith('IFCPROPERTY')) {
      const changes = view.getEffectiveChanges(id);
      const renamed = changes.some(({ name, newValue }) => type === PROPERTY_SET && (name === 'Name' || name === '@2') && isGeorefSet(newValue));
      if (!renamed && !(changes.length && (properties ??= propertyRecords(dataStore)).has(id))) continue;
      if (!onOmittedRecord) return true;
      edited = true;
    } else if ([...view.getForEntity(id), ...view.getBasePropertiesForEntity(id)].some(({ name }) => isGeorefSet(name))
      && view.getEffectiveChanges(id).some(({ setName }) => isGeorefSet(setName))) {
      if (!onOmittedRecord) return true;
      edited = true;
    }
  }
  return edited;
}
