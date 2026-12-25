/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The IFC5 writer's columnar source domain, with live entity edits folded in. */
import { IfcTypeEnumToString, iterateEffectiveEntities, type IfcTypeEnum } from '@ifc-lite/data';
import { composeIfcx, parseIfcxJson, type ComposedNode, type IfcxFile } from '@ifc-lite/ifcx';
import {
  effectiveMetadataRecord, extractEntityAttributesOnDemand, getAttributeNamesAcrossSchemas,
  getAttributeNamesForSchema, resolveEffectiveEntityRecord, type IfcDataStore,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { asMetadataReadView } from './step-overlay-property-base.js';

export interface Ifc5EntityRow {
  expressId: number;
  type: string;
  globalId: string;
  name: string;
  description: string;
}

/** Root-level string attributes carried on IFCX nodes beyond `Name` (#15115). */
export interface Ifc5RootAttributes {
  description: string;
  objectType: string;
  tag: string;
  longName: string;
}

/** IFCX attribute keys for root attributes outside `Name`. */
export const IFCX_ROOT_ATTR_KEYS = {
  description: 'bsi::ifc::prop::Description',
  objectType: 'bsi::ifc::prop::ObjectType',
  tag: 'bsi::ifc::prop::Tag',
  longName: 'bsi::ifc::prop::LongName',
} as const;

/** Root attribute keys not declared in buildingSMART's official `prop@v5a.ifcx` schema. */
const EXTENSION_ROOT_ATTR_KEYS = [
  IFCX_ROOT_ATTR_KEYS.objectType,
  IFCX_ROOT_ATTR_KEYS.tag,
  IFCX_ROOT_ATTR_KEYS.longName,
] as const;

function text(value: unknown): string {
  if (typeof value !== 'string' || value === '$') return '';
  return value.startsWith("'") && value.endsWith("'")
    ? value.slice(1, -1).replaceAll("''", "'") : value;
}

function decodedString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Decode a raw named-attribute edit value: `'$'` is the STEP unset sentinel, matching `namedMetadataValue`. */
function namedEditString(value: unknown): string {
  return typeof value === 'string' && value !== '$' ? value : '';
}

function schemaSlots(type: string, schemaVersion: string | undefined): readonly string[] {
  const names = schemaVersion && schemaVersion !== 'IFC5'
    ? getAttributeNamesForSchema(type, schemaVersion) : [];
  return names.length > 0 ? names : getAttributeNamesAcrossSchemas(type);
}

function rootAttributesFromRecord(names: readonly string[], attributes: readonly unknown[], decodeQuoted = false): Ifc5RootAttributes {
  const pick = (attrName: string): string => {
    const idx = names.indexOf(attrName);
    if (idx < 0) return '';
    return decodeQuoted ? text(attributes[idx]) : decodedString(attributes[idx]);
  };
  return {
    description: pick('Description'),
    objectType: pick('ObjectType'),
    tag: pick('Tag'),
    longName: pick('LongName'),
  };
}

function applyRootMutations(
  base: Ifc5RootAttributes,
  id: number,
  type: string,
  view: MutablePropertyView,
  schemaVersion: string | undefined,
): Ifc5RootAttributes {
  const values = { ...base };
  const slots = schemaSlots(type, schemaVersion);
  const set = (name: string, value: unknown, decodeQuoted: boolean): void => {
    const val = decodeQuoted ? text(value) : namedEditString(value);
    if (name === 'Description') values.description = val;
    else if (name === 'ObjectType') values.objectType = val;
    else if (name === 'Tag') values.tag = val;
    else if (name === 'LongName') values.longName = val;
  };
  for (const { name, value } of view.getAttributeMutationsForEntity?.(id) ?? []) set(name, value, false);
  for (const [slot, value] of view.getPositionalMutationsForEntity?.(id) ?? []) set(slots[slot] ?? '', value, true);
  return values;
}

export interface Ifc5RootAttributeReader {
  /** Source values from the file before session edits. */
  source(id: number): Ifc5RootAttributes;
  /** Effective values for an emitted node, including session edits and created entities. */
  effective(id: number, type: string): Ifc5RootAttributes;
  /** Composed source IFCX node for `id` (decoded/composed at most once per export); undefined for STEP sources. */
  ifcxNode(id: number): ComposedNode | undefined;
}

/**
 * Reads `Description`, `ObjectType`, `Tag`, and `LongName` on demand for emitted nodes
 * and changes-only removal checks, avoiding extra parsing for omitted entities (#15115).
 */
export function createIfc5RootAttributeReader(
  store: IfcDataStore,
  mutationView: MutablePropertyView | null,
  applyMutations: boolean,
): Ifc5RootAttributeReader {
  const activeView = applyMutations ? mutationView : null;
  const metadataView = asMetadataReadView(activeView);
  const isStepSource = store.schemaVersion !== 'IFC5' && Boolean(store.source?.length) && typeof store.getEntity === 'function';
  let ifcxNodes: Map<string, ComposedNode> | null | undefined;
  const ifcxNodeOf = (id: number): ComposedNode | undefined => {
    if (ifcxNodes === undefined) {
      ifcxNodes = store.schemaVersion === 'IFC5' && store.source?.byteLength
        ? composeIfcx(parseIfcxJson(store.source.decodeUtf8(0, store.source.byteLength)) as IfcxFile) : null;
    }
    return ifcxNodes?.get(store.entities.getGlobalId(id));
  };

  const source = (id: number): Ifc5RootAttributes => {
    if (isStepSource) {
      const record = effectiveMetadataRecord(store, id);
      if (record && record.names.length > 0) return rootAttributesFromRecord(record.names, record.attributes);
      const fallback = extractEntityAttributesOnDemand(store, id);
      return {
        description: fallback.description,
        objectType: fallback.objectType,
        tag: fallback.tag,
        longName: fallback.longName,
      };
    }
    const node = ifcxNodeOf(id);
    return {
      description: store.entities.getDescription(id) || '',
      objectType: store.entities.getObjectType(id) || '',
      tag: decodedString(node?.attributes.get(IFCX_ROOT_ATTR_KEYS.tag)),
      longName: decodedString(node?.attributes.get(IFCX_ROOT_ATTR_KEYS.longName)),
    };
  };

  const effective = (id: number, type: string): Ifc5RootAttributes => {
    if (!activeView) return source(id);
    if (isStepSource && metadataView) {
      const record = effectiveMetadataRecord(store, id, metadataView);
      if (record && record.names.length > 0) return rootAttributesFromRecord(record.names, record.attributes);
    }
    const created = activeView.readNewEntity?.(id) ?? activeView.getNewEntity?.(id);
    if (created) {
      const record = resolveEffectiveEntityRecord(
        { type: created.type, attributes: created.attributes },
        {
          retype: activeView.getTypeMutations?.().get(id)?.newType,
          named: (activeView.getAttributeMutationsForEntity?.(id) ?? []).map(({ name, value }) => [name, value] as const),
          positional: activeView.getPositionalMutationsForEntity?.(id) ?? [],
        },
        store.schemaVersion,
      );
      const names = record.names.length > 0 ? record.names : schemaSlots(record.type, store.schemaVersion);
      return rootAttributesFromRecord(names, record.attributes, true);
    }
    return applyRootMutations(source(id), id, type, activeView, store.schemaVersion);
  };

  return { source, effective, ifcxNode: ifcxNodeOf };
}

/** Write non-empty root attributes onto an IFCX node attribute map. */
export function writeIfc5RootAttributes(attributes: Record<string, unknown>, root: Ifc5RootAttributes): void {
  if (root.description) attributes[IFCX_ROOT_ATTR_KEYS.description] = root.description;
  if (root.objectType) attributes[IFCX_ROOT_ATTR_KEYS.objectType] = root.objectType;
  if (root.tag) attributes[IFCX_ROOT_ATTR_KEYS.tag] = root.tag;
  if (root.longName) attributes[IFCX_ROOT_ATTR_KEYS.longName] = root.longName;
}

/**
 * Inline IFCX schema entries for emitted root attributes that buildingSMART's
 * `prop@v5a.ifcx` does not declare (`ObjectType`, `Tag`, `LongName`), so output
 * files stay schema-valid without adding unused schema noise (#15115).
 */
export function ifc5RootAttributeSchemas(
  nodes: ReadonlyArray<{ attributes?: Record<string, unknown> }>,
): Record<string, { value: { dataType: 'String'; optional: true } }> {
  const schemas: Record<string, { value: { dataType: 'String'; optional: true } }> = {};
  for (const key of EXTENSION_ROOT_ATTR_KEYS) {
    if (nodes.some((node) => node.attributes !== undefined && Object.hasOwn(node.attributes, key))) {
      schemas[key] = { value: { dataType: 'String', optional: true } };
    }
  }
  return schemas;
}

function createdFields(names: readonly string[], attributes: readonly unknown[]): Pick<Ifc5EntityRow, 'globalId' | 'name' | 'description'> {
  const field = (name: string): string => text(attributes[names.indexOf(name)]);
  return { globalId: field('GlobalId'), name: field('Name'), description: field('Description') };
}

function editedFields(
  id: number,
  type: string,
  fields: Pick<Ifc5EntityRow, 'globalId' | 'name' | 'description'>,
  view: MutablePropertyView | null,
): typeof fields {
  if (!view) return fields;
  const values = { ...fields };
  const slots = getAttributeNamesAcrossSchemas(type);
  const set = (name: string, value: unknown, decodeQuoted: boolean): void => {
    const val = decodeQuoted ? text(value) : namedEditString(value);
    if (name === 'GlobalId') values.globalId = val;
    if (name === 'Name') values.name = val;
    if (name === 'Description') values.description = val;
  };
  for (const { name, value } of view.getAttributeMutationsForEntity(id)) set(name, value, false);
  for (const [slot, value] of view.getPositionalMutationsForEntity(id) ?? []) set(slots[slot] ?? '', value, true);
  return values;
}

/**
 * Preserve the parsed EntityTable as the source domain: it intentionally omits
 * low-level geometry atoms. The shared iterator adds live creates and removes
 * tombstones while applying retypes to both halves of the domain.
 */
export function ifc5EntityRows(store: IfcDataStore, mutationView: MutablePropertyView | null, applyMutations: boolean): Ifc5EntityRow[] {
  const { entities, strings } = store;
  // Older integrations can supply property-only view shims. Keep their
  // property reads in the exporter, while treating membership as source-only.
  const view = applyMutations && mutationView
    && typeof mutationView.getNewEntities === 'function'
    && typeof mutationView.getNewEntity === 'function'
    && typeof mutationView.isDeleted === 'function'
      ? mutationView : null;
  const sourceIds: number[] = [];
  const sourceRows = new Map<number, number>();
  const byId = new Map<number, { type: string }>();
  // @raw-entity-enumeration-ok map the columnar source domain for the canonical effective iterator below
  for (let i = 0; i < entities.count; i++) {
    const id = entities.expressId[i];
    // Written as the file states it: a derived row (a material from a class-less node) is not written, and a
    // reclassified one (a window type the file calls IfcWindow) keeps the file's class.
    if (store.derivedEntities?.added.has(id)) continue;
    const fromEnum = IfcTypeEnumToString(entities.typeEnum[i] as IfcTypeEnum);
    const type = store.derivedEntities?.retyped.get(id) ?? (fromEnum !== 'Unknown' ? fromEnum : entities.getTypeName(id));
    sourceIds.push(id);
    sourceRows.set(id, i);
    byId.set(id, { type: type === 'Unknown' ? 'IFCUNCLASSIFIED' : type });
  }

  const result: Ifc5EntityRow[] = [];
  for (const entity of iterateEffectiveEntities({ entityIndex: { byType: new Map(), byId } }, view, undefined, sourceIds)) {
    const row = sourceRows.get(entity.expressId);
    if (row !== undefined) {
      const fields = editedFields(entity.expressId, entity.type, {
        globalId: strings.get(entities.globalId[row]) || '',
        name: strings.get(entities.name[row]) || '',
        description: strings.get(entities.description[row]) || '',
      }, view);
      result.push({
        expressId: entity.expressId, type: entity.type,
        ...fields,
      });
      continue;
    }
    const created = view?.readNewEntity?.(entity.expressId) ?? view?.getNewEntity(entity.expressId);
    if (!created) continue;
    const record = resolveEffectiveEntityRecord(
      { type: created.type, attributes: created.attributes },
      {
        retype: view?.getTypeMutations?.().get(entity.expressId)?.newType,
        named: (view?.getAttributeMutationsForEntity(entity.expressId) ?? []).map(({ name, value }) => [name, value] as const),
        positional: view?.getPositionalMutationsForEntity(entity.expressId) ?? [],
      },
      store.schemaVersion,
    );
    const names = record.names.length > 0 ? record.names : getAttributeNamesAcrossSchemas(record.type);
    result.push({ expressId: entity.expressId, type: entity.type, ...createdFields(names, record.attributes) });
  }
  return result;
}
