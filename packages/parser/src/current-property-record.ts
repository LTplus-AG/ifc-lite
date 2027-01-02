/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { IfcAttributeValue, PropertySet, RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { EntityExtractor, type IfcEntity } from './entity-extractor.js';
import { typedIntegerDigits } from './decoded-step-kind.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { effectiveMetadataRecord, type MetadataReadView } from './effective-metadata-record.js';

/** Optional sparse indexes keep a property lookup local to its subject. */
export interface PropertyReadView extends MetadataReadView {
  getAttributeOverrideEntityIds?(types?: readonly string[], referencedId?: number): number[];
  /** About how many values one `getAttributeOverrideEntityIds` and one `getNewEntitiesReferencing` read together. */
  getReferenceLookupSize?(): number;
  getNewEntitiesReferencing?(id: number): Iterable<{ expressId: number; type: string }>;
  getForEntity?(id: number, base?: (baseId: number) => PropertySet[]): PropertySet[];
}

// Duplicate graph edges can represent different source rows after an edit.
export function* inversePropertyRelationships(store: IfcDataStore, subject: number, kind: RelationshipType) {
  for (const edge of store.relationships?.inverse?.getEdges(subject, kind) ?? []) {
    yield edge.relationshipId;
    yield* edge.shadowedRelationshipIds ?? [];
  }
}

export function propertyReference(value: unknown): number | null {
  const id = typeof value === 'number' ? value : typeof value === 'string' && /^#[1-9]\d*$/.test(value) ? Number(value.slice(1)) : null;
  return id !== null && Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** A partial material overlay has its own effective reader. It must also
 * resolve the children of a complex property and their reference targets. */
export type PropertyRecordView = MetadataReadView | ((id: number) => IfcEntity | null);

/** The metadata reader normalizes the same typed values the STEP writer emits. */
export function propertyRecord(store: IfcDataStore, id: number, view?: PropertyRecordView, extractor?: EntityExtractor): IfcEntity | null {
  if (view) {
    if (typeof view === 'function') return view(id);
    const row = effectiveMetadataRecord(store, id, view);
    // MetadataReadView's source and mutation payloads are IfcAttributeValue;
    // the generic schema re-layout widens their array to unknown[].
    return row ? { expressId: id, type: row.type, attributes: row.attributes as IfcAttributeValue[] } : null;
  }
  const ref = getEntityRefFromStore(store, id);
  return ref && store.source.length ? (extractor ?? new EntityExtractor(store.source)).extractEntity(ref) : null;
}

/**
 * The digits of the integer that `IfcPropertySingleValue` record `id` holds,
 * edits in `view` included, when it is beyond 2^53 and reads as a rounded
 * number (#14585). `null` for any other record.
 */
export function singleValueIntegerDigits(store: IfcDataStore, id: number, view?: MetadataReadView): string | null {
  const record = propertyRecord(store, id, view);
  return record?.type.toUpperCase() === 'IFCPROPERTYSINGLEVALUE' ? typedIntegerDigits(record.attributes?.[2]) : null;
}
