/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  getEntitiesIfc2x3, getEntitiesIfc4Express, getEntitiesIfc4x3,
  IFC_ENTITY_NAMES, IfcTypeEnumToString, isStepString, iterateEffectiveEntities,
  stepAttributeText, type IfcTypeEnum,
} from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcxExportData } from './writer.js';

export interface WriterEntity {
  expressId: number;
  typeName?: string;
  globalId: string;
  name: string;
  description: string;
}

type SchemaFamily = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const attributesBySchema = new Map<SchemaFamily, Map<string, readonly string[]>>();

function schemaFamily(version: string | undefined): SchemaFamily {
  const upper = version?.toUpperCase() ?? '';
  if (upper.startsWith('IFC2X3')) return 'IFC2X3';
  if (upper.startsWith('IFC4X3') || upper === 'IFC5') return 'IFC4X3';
  return 'IFC4';
}

// Built on first use per schema family (the tables decode on first use too).
function getAttributesByType(version: string | undefined): Map<string, readonly string[]> {
  const family = schemaFamily(version);
  let map = attributesBySchema.get(family);
  if (map === undefined) {
    map = new Map<string, readonly string[]>();
    const order = family === 'IFC2X3'
      ? [getEntitiesIfc2x3(), getEntitiesIfc4Express(), getEntitiesIfc4x3()]
      : family === 'IFC4X3'
        ? [getEntitiesIfc4x3(), getEntitiesIfc4Express(), getEntitiesIfc2x3()]
        : [getEntitiesIfc4Express(), getEntitiesIfc4x3(), getEntitiesIfc2x3()];
    for (const schema of order) {
      for (const entity of schema) {
        const key = entity.name.toUpperCase();
        if (!map.has(key)) map.set(key, entity.attributes);
      }
    }
    attributesBySchema.set(family, map);
  }
  return map;
}

/** Text of a positional or creation-payload slot (bare STEP tokens are not text). */
function positionalText(value: unknown): string {
  if (isStepString(value)) return value.literal;
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed === '$' || trimmed === '*' || /^#\d+$/.test(trimmed) || /^\.[A-Z0-9_]+\.$/i.test(trimmed)) return '';
  return stepAttributeText(value);
}

interface RootTextFields {
  globalId: string;
  name: string;
  description: string;
}

function setRootField(fields: RootTextFields, attrName: string, text: string): void {
  if (attrName === 'GlobalId') fields.globalId = text;
  else if (attrName === 'Name') fields.name = text;
  else if (attrName === 'Description') fields.description = text;
}

function createdInitialFields(
  sourceType: string,
  effectiveType: string,
  attributes: readonly unknown[] | undefined,
  attrsByType: Map<string, readonly string[]>,
): RootTextFields {
  const targetSlots = attrsByType.get(effectiveType);
  const sourceSlots = effectiveType === sourceType ? targetSlots : attrsByType.get(sourceType);
  const read = (fieldName: 'GlobalId' | 'Name' | 'Description'): string => {
    if (targetSlots && !targetSlots.includes(fieldName)) return '';
    const slot = sourceSlots?.indexOf(fieldName) ?? -1;
    return slot < 0 ? '' : positionalText(attributes?.[slot]);
  };
  return {
    globalId: read('GlobalId'),
    name: read('Name'),
    description: read('Description'),
  };
}

function applyRootEdits(
  expressId: number,
  sourceType: string | undefined,
  effectiveType: string,
  base: RootTextFields,
  view: MutablePropertyView | null,
  attrsByType: Map<string, readonly string[]>,
): RootTextFields {
  if (!view) return base;
  const namedEdits = typeof view.getAttributeMutationsForEntity === 'function'
    ? view.getAttributeMutationsForEntity(expressId)
    : [];
  const positionalEdits = typeof view.getPositionalMutationsForEntity === 'function'
    ? view.getPositionalMutationsForEntity(expressId)
    : null;
  const retyped = sourceType !== undefined && sourceType !== effectiveType;
  if (!retyped && namedEdits.length === 0 && (!positionalEdits || positionalEdits.size === 0)) {
    return base;
  }
  const fields: RootTextFields = { ...base };
  const slots = attrsByType.get(effectiveType) ?? [];
  if (retyped && slots.length > 0) {
    if (!slots.includes('GlobalId')) fields.globalId = '';
    if (!slots.includes('Name')) fields.name = '';
    if (!slots.includes('Description')) fields.description = '';
  }
  for (const { name, value } of namedEdits) {
    if (slots.length > 0 && !slots.includes(name)) continue;
    setRootField(fields, name, stepAttributeText(value));
  }
  for (const [slot, value] of positionalEdits ?? []) {
    const attrName = slots[slot];
    if (attrName) setRootField(fields, attrName, positionalText(value));
  }
  return fields;
}

/** One IFCX writer domain: source rows plus the live overlay's creates, minus tombstones. */
export function writerEntities(data: IfcxExportData, applyMutations: boolean): WriterEntity[] {
  const { entities, strings } = data;
  // Older integrations supply property-only view shims. They still edit
  // properties, but have no entity-membership API to apply here.
  const view: MutablePropertyView | null = applyMutations
    && data.mutationView
    && typeof data.mutationView.getNewEntities === 'function'
    && typeof data.mutationView.isDeleted === 'function'
      ? data.mutationView : null;
  const attrsByType = getAttributesByType(data.schemaVersion);
  const sourceIds: number[] = [];
  const sourceRows = new Map<number, number>();
  const byId = new Map<number, { type: string }>();
  const sourceClasses = new Map<number, string | undefined>();
  // @raw-entity-enumeration-ok map columnar source rows for the canonical effective iterator below; only that iterator selects emitted ids
  for (let i = 0; i < entities.count; i++) {
    const id = entities.expressId[i];
    // A row the reader derived (a material from a class-less node) is not in the file: it is not written.
    if (data.derivedEntities?.added.has(id)) continue;
    const fromTable = data.derivedEntities?.retyped.get(id) ?? entities.getTypeName?.(id);
    const resolved = fromTable && fromTable !== 'Unknown'
      ? fromTable : IfcTypeEnumToString(entities.typeEnum[i] as IfcTypeEnum);
    const type = resolved === 'Unknown' ? undefined : resolved;
    sourceIds.push(id);
    sourceRows.set(id, i);
    sourceClasses.set(id, type);
    // The canonical iterator excludes its Unknown sentinel. IFCX has always
    // kept such a source node without a class, so use a private domain token.
    byId.set(id, { type: type ?? 'IFCUNCLASSIFIED' });
  }

  const result: WriterEntity[] = [];
  for (const entity of iterateEffectiveEntities({ entityIndex: { byType: new Map(), byId } }, view, undefined, sourceIds)) {
    const row = sourceRows.get(entity.expressId);
    const created = entity.overlayCreated
      ? (view?.readNewEntity?.(entity.expressId) ?? view?.getNewEntity(entity.expressId))
      : null;
    const typeName = entity.type === 'IFCUNCLASSIFIED'
      ? undefined
      : IFC_ENTITY_NAMES[entity.type]
        ?? created?.type
        ?? (row !== undefined ? sourceClasses.get(entity.expressId) : undefined)
        ?? entity.type;
    const baseFields: RootTextFields = row !== undefined
      ? {
        globalId: strings?.get(entities.globalId[row]) ?? '',
        name: strings?.get(entities.name[row]) ?? '',
        description: strings?.get(entities.description[row]) ?? '',
      }
      : createdInitialFields(
        (created?.type ?? entity.type).toUpperCase(),
        entity.type,
        created?.attributes,
        attrsByType,
      );
    const sourceUpper = row !== undefined ? sourceClasses.get(entity.expressId)?.toUpperCase() : undefined;
    const fields = applyRootEdits(entity.expressId, sourceUpper, entity.type, baseFields, view, attrsByType);
    result.push({ expressId: entity.expressId, typeName, ...fields });
  }
  return result;
}
