/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { iterateEffectiveEntities } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import { readEffectiveClassificationSystems, readEffectiveMetadataRecord } from '@/store/slices/mutationRuntimeBridge.entry';

/** Metadata and native query consumers share one effective classification reader (#7131). */
export function effectiveClassificationSystems(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
): { names: string[]; unresolved: boolean } {
  if (view?.hasPendingChanges()) {
    return readEffectiveClassificationSystems(store, view);
  }
  // Query consumers only need distinct names. Avoid formatting every field.
  const names = new Set<string>();
  const unresolved = visitSystems(store, null, (_, name) => names.add(name));
  return { names: [...names].sort(), unresolved };
}

interface ClassificationDetails {
  id: number;
  name: string;
  fields: [string, string][];
}

type RecordReader = (id: number) => { type: string; attributes: readonly unknown[] } | null;

function visitSystems(
  store: IfcDataStore,
  overlay: MutablePropertyView | null,
  visit: (id: number, name: string, attributes: readonly unknown[], read: RecordReader) => void,
): boolean {
  // @raw-entity-enumeration-ok Check index availability only. iterateEffectiveEntities handles membership and edits below.
  if (!store.entityIndex?.byType) return false;
  // Keep the unedited model on the cold path, without loading schema tables.
  const extractor = store.source?.length ? new EntityExtractor(store.source) : null;
  function read(id: number) {
    if (overlay) return readEffectiveMetadataRecord(store, id, overlay);
    // @raw-entity-enumeration-ok point lookup of a source record when no edits exist
    const ref = store.entityIndex.byId.get(id);
    return ref && extractor ? extractor.extractEntity(ref) : null;
  }

  let unresolved = false;
  for (const { expressId: id } of iterateEffectiveEntities(store, overlay, ['IFCCLASSIFICATION'])) {
    const record = read(id);
    if (!record) { unresolved = true; continue; }
    const name = record.attributes[3];
    if (typeof name === 'string' && name) visit(id, name, record.attributes, read);
    else if (!store.source?.length && name === undefined) unresolved = true;
  }
  return unresolved;
}

/** Named edits may carry "#12" and "2024" where STEP decoding gives numbers. */
function calendarDate(reference: unknown, read: RecordReader): string | undefined {
  const token = typeof reference === 'string' ? reference.trim() : '';
  const id = /^#\d+$/.test(token) ? Number(token.slice(1)) : reference;
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > 0xffffffff) return;
  const calendar = read(id);
  if (calendar?.type.toUpperCase() !== 'IFCCALENDARDATE') return;
  function integer(value: unknown): number | undefined {
    const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
    return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined;
  }
  const day = integer(calendar.attributes[0]);
  const month = integer(calendar.attributes[1]);
  const year = integer(calendar.attributes[2]);
  if (!day || day > 31 || !month || month > 12 || !year) return;
  return [String(year).padStart(4, '0'), String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
}

/** One row per definition, even when two editions share a Name (#15946). */
export function classificationDetails(store: IfcDataStore, view?: MutablePropertyView | null) {
  const systems: ClassificationDetails[] = [];
  const overlay = view?.hasPendingChanges() ? view : null;
  const unresolved = visitSystems(store, overlay, (id, name, attributes, read) => {
    const [source, edition, date, , description, uri, tokens] = attributes;
    const fields: ClassificationDetails['fields'] = [];
    function add(label: string, value: unknown) {
      if (typeof value === 'string' && value.trim()) fields.push([label, value]);
    }
    add('Source', source);
    add('Edition', edition);
    add('EditionDate', store.schemaVersion === 'IFC2X3' ? calendarDate(date, read) : date);
    add('Description', description);
    add(store.schemaVersion === 'IFC4X3' ? 'Specification' : 'Location', uri);
    if (Array.isArray(tokens)) add('ReferenceTokens', tokens.filter(t => typeof t === 'string').join(', '));
    systems.push({ id, name, fields });
  });
  systems.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  return { systems, unresolved };
}

const CLASSIFICATION_TYPES = new Set(['IFCCLASSIFICATION', 'IFCCLASSIFICATIONREFERENCE', 'IFCRELASSOCIATESCLASSIFICATION', 'IFCRELDEFINESBYTYPE']);

/** Current classification edits, shared by discovery and availability checks (#7131). */
export function hasClassificationEdits(
  store: IfcDataStore | null | undefined,
  view: MutablePropertyView | null | undefined,
): boolean {
  if (!store || !view) return false;
  // Effective changes are current; append-only history would incorrectly
  // report an unavailable edit after undo restored the source value.
  return view.getEffectiveChanges().some(change => {
    // @raw-entity-enumeration-ok Immutable indexed kind identifies a current effective edit when columns are sparse; current classification membership uses the effective reader.
    const types = [store.entities.getTypeName(change.entityId), store.entityIndex.byId.get(change.entityId)?.type, view.getNewEntity(change.entityId)?.type, view.getEntityTypeMutation(change.entityId)?.newType];
    return types.some(type => type !== undefined && CLASSIFICATION_TYPES.has(type.toUpperCase()));
  });
}

/** Missing source membership inputs or edits cannot prove a complete population (#7131). */
export function classificationPopulationUnavailable(
  store: IfcDataStore | null | undefined,
  view: MutablePropertyView | null | undefined,
): boolean {
  return Boolean(store && !store.source?.length && (
    (!store.onDemandClassificationMap && !store.relationships) || hasClassificationEdits(store, view)
  ));
}
