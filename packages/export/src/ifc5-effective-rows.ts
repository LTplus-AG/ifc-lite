/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The IFC5 writer's columnar source domain, with live entity edits folded in. */
import { resolvePredefinedTypeChoice, StringTable } from '@ifc-lite/data';
import { extractProperties, V5A_ATTR_PREFIX, type ComposedNode } from '@ifc-lite/ifcx';
import {
  effectiveMetadataRecord, extractEntityAttributesOnDemand, type IfcDataStore,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { asMetadataReadView } from './step-overlay-property-base.js';
import { composeIfcxStore, isStepBackedStore } from './ifc5-ifcx-compose.js';
import {
  createdRawRecord, ifc5EntityRows, namedEditString, positionalEditString, resolvedSchemaSlots, schemaSlots,
} from './ifc5-entity-rows.js';

export { ifc5EntityRows };

export interface Ifc5EntityRow {
  expressId: number;
  type: string;
  globalId: string;
  name: string;
  description: string;
  /** An explicit clear is null. A row without an edit that its class can hold leaves it to the source (#15380). */
  predefinedType?: string | null;
  /** Free-text label when a class choice maps to USERDEFINED (#15380). */
  classLabel?: { name: 'ObjectType' | 'ElementType'; value: string };
}

/** Root-level string attributes carried on IFCX nodes beyond `Name` (#15115). `undefined` marks absent/cleared; `''` keeps an explicit empty source value. */
export interface Ifc5RootAttributes {
  description: string | undefined;
  objectType: string | undefined;
  elementType?: string;
  tag: string | undefined;
  longName: string | undefined;
  predefinedType?: string | null;
}

/** IFCX attribute keys for root attributes outside `Name`. */
export const IFCX_ROOT_ATTR_KEYS = {
  description: 'bsi::ifc::prop::Description',
  objectType: 'bsi::ifc::prop::ObjectType',
  elementType: 'bsi::ifc::prop::ElementType',
  tag: 'bsi::ifc::prop::Tag',
  longName: 'bsi::ifc::prop::LongName',
  predefinedType: 'bsi::ifc::prop::PredefinedType',
} as const;

/** Root attribute keys not declared in buildingSMART's official `prop@v5a.ifcx` schema. */
const EXTENSION_ROOT_ATTR_KEYS = [
  IFCX_ROOT_ATTR_KEYS.objectType,
  IFCX_ROOT_ATTR_KEYS.elementType,
  IFCX_ROOT_ATTR_KEYS.tag,
  IFCX_ROOT_ATTR_KEYS.longName,
  IFCX_ROOT_ATTR_KEYS.predefinedType,
] as const;

/** A flat root key is a root text only when its value is a string (#15115). A present flat value is checked on its own. */
export function isIfcxRootText(node: ComposedNode | undefined, name: string): boolean {
  if (!node) return false;
  const flat = node.attributes.get(`bsi::ifc::prop::${name}`);
  if (flat !== undefined) return typeof flat === 'string';
  return name === 'Name' && typeof node.attributes.get('bsi::ifc::name') === 'string';
}

function rootAttributesFromCreated(names: readonly string[], attributes: readonly unknown[]): Ifc5RootAttributes {
  const pick = (attrName: string): string | undefined => {
    const idx = names.indexOf(attrName);
    return idx < 0 ? undefined : (positionalEditString(attributes[idx]) || undefined);
  };
  return {
    description: pick('Description'),
    objectType: pick('ObjectType'),
    elementType: pick('ElementType'),
    tag: pick('Tag'),
    longName: pick('LongName'),
  };
}

/** A qualified `IFC Properties` key is an own property only when the reader routes it there, not to quantities. */
export function ifcxOwnsRootProperty(node: ComposedNode, name: string): boolean {
  const key = `${V5A_ATTR_PREFIX}IFC Properties::${name}`;
  if (!node.attributes.has(key)) return false;
  const probe: ComposedNode = { path: '', attributes: new Map([[key, node.attributes.get(key)]]), children: new Map() };
  return Boolean(extractProperties(new Map([['', probe]]), new Map([['', 1]]), new StringTable()).getForEntity(1)[0]?.properties[0]);
}

function latestRootEdit(view: MutablePropertyView, id: number, name: string, type: string, schemaVersion: string | undefined): 'attribute' | 'property' | undefined {
  if (typeof view.getMutationsForEntity !== 'function') return undefined;
  const slots = schemaSlots(type, schemaVersion);
  let latest: 'attribute' | 'property' | undefined;
  for (const mutation of view.getMutationsForEntity(id)) {
    if (mutation.undone) continue;
    if (mutation.type === 'UPDATE_ATTRIBUTE' && mutation.attributeName === name) latest = 'attribute';
    if (mutation.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && mutation.attributeName?.startsWith('@')
      && slots[Number(mutation.attributeName.slice(1))] === name) latest = 'attribute';
    if ((mutation.type === 'CREATE_PROPERTY' || mutation.type === 'UPDATE_PROPERTY' || mutation.type === 'DELETE_PROPERTY')
      && mutation.psetName === 'IFC Properties' && mutation.propName === name) latest = 'property';
    if (mutation.type === 'CREATE_PROPERTY_SET' && mutation.psetName === 'IFC Properties'
      && Array.isArray(mutation.newValue)
      && mutation.newValue.some((row) => Boolean(row) && typeof row === 'object' && (row as { name?: unknown }).name === name)) {
      latest = 'property';
    }
    if (mutation.type === 'DELETE_PROPERTY_SET' && mutation.psetName === 'IFC Properties') latest = 'property';
    if (mutation.type === 'UPDATE_ENTITY_TYPE' && name === 'PredefinedType' && mutation.predefinedType) latest = 'attribute';
  }
  return latest;
}

function rootAttributesFromRecord(
  names: readonly string[], attributes: readonly unknown[], id: number, view?: MutablePropertyView,
): Ifc5RootAttributes {
  const positional = view?.getPositionalMutationsForEntity(id);
  const pick = (attrName: string): string | undefined => {
    const idx = names.indexOf(attrName);
    if (idx < 0) return undefined;
    // The metadata reader unwraps literal markers. Inspect the edit first
    // so stepString('*') remains distinct from a derived slot.
    if (positional?.has(idx)) return positionalEditString(positional.get(idx)) || undefined;
    const value = attributes[idx];
    if (typeof value !== 'string') return undefined;
    // STEP '' is present text. Only an empty session value requests a clear.
    if (value === '' && view && (view.getNewEntity(id)
      || view.getAttributeMutationsForEntity(id).some(edit => edit.name === attrName))) return undefined;
    return value;
  };
  return {
    description: pick('Description'),
    objectType: pick('ObjectType'),
    elementType: pick('ElementType'),
    tag: pick('Tag'),
    longName: pick('LongName'),
    predefinedType: pick('PredefinedType'),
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
  const retype = view.getEntityTypeMutation ? view.getEntityTypeMutation(id) : view.getTypeMutations?.().get(id);
  const slots = schemaSlots(type, schemaVersion);
  const set = (name: string, value: unknown, byPosition: boolean): void => {
    const val = (byPosition ? positionalEditString(value) : namedEditString(value)) || undefined;
    if (name === 'Description') values.description = val;
    else if (name === 'ObjectType') values.objectType = val;
    else if (name === 'ElementType') values.elementType = val;
    else if (name === 'Tag') values.tag = val;
    else if (name === 'LongName') values.longName = val;
  };
  for (const { name, value } of view.getAttributeMutationsForEntity?.(id) ?? []) {
    if (retype && !slots.includes(name)) continue;
    set(name, value, false);
  }
  for (const [slot, value] of view.getPositionalMutationsForEntity?.(id) ?? []) set(slots[slot] ?? '', value, true);
  return values;
}

/** The value a projected `IFC Properties` edit gives a flat root key: null when it removes it, undefined without such an
 * edit, when a later edit of the attribute itself replaces it, or when the source has an own v5a property of that name. */
function projectedRootEdit(
  view: MutablePropertyView, id: number, name: string, type: string, node: ComposedNode | undefined, schemaVersion: string | undefined,
): string | null | undefined {
  if (!node || typeof view.getPropertyMutation !== 'function') return undefined;
  if (ifcxOwnsRootProperty(node, name) || !isIfcxRootText(node, name)) return undefined;
  if (latestRootEdit(view, id, name, type, schemaVersion) === 'attribute') return undefined;
  const mut = view.getPropertyMutation(id, 'IFC Properties', name);
  if (!mut) return undefined;
  return mut.operation === 'DELETE' || mut.value == null ? null : String(mut.value);
}

/** Projected `IFC Properties` edits of a flat root key, when the source has no own v5a property for that field. */
function applyProjectedRootPropertyEdits(
  base: Ifc5RootAttributes,
  id: number,
  type: string,
  view: MutablePropertyView,
  node: ComposedNode | undefined,
  schemaVersion: string | undefined,
): Ifc5RootAttributes {
  const values = { ...base };
  const apply = (field: 'description' | 'objectType' | 'elementType' | 'tag' | 'longName', name: string): void => {
    const edit = projectedRootEdit(view, id, name, type, node, schemaVersion);
    if (edit !== undefined) values[field] = edit || undefined;
  };
  apply('description', 'Description');
  apply('objectType', 'ObjectType');
  apply('elementType', 'ElementType');
  apply('tag', 'Tag');
  apply('longName', 'LongName');
  // `predefinedType` stays that of the source: `resolveIfc5Predefined` checks its edit against the class (#15380).
  return values;
}

/** Effective Name after attribute edits and a later projected `IFC Properties` Name edit. */
export function effectiveIfc5Name(
  sourceName: string,
  id: number,
  type: string,
  view: MutablePropertyView | null,
  node: ComposedNode | undefined,
  schemaVersion: string | undefined,
): string {
  const edit = view ? projectedRootEdit(view, id, 'Name', type, node, schemaVersion) : undefined;
  return edit === undefined ? sourceName : edit ?? '';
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
 * Reads `Description`, `ObjectType`, `ElementType`, `Tag`, and `LongName` on demand for emitted nodes
 * and changes-only removal checks, avoiding extra parsing for omitted entities (#15115).
 */
export function createIfc5RootAttributeReader(
  store: IfcDataStore,
  mutationView: MutablePropertyView | null,
  applyMutations: boolean,
): Ifc5RootAttributeReader {
  const activeView = applyMutations ? mutationView : null;
  const metadataView = asMetadataReadView(activeView);
  const isStepSource = isStepBackedStore(store) && typeof store.getEntity === 'function';
  let ifcxNodes: Map<string, ComposedNode> | null | undefined;
  const ifcxNodeOf = (id: number): ComposedNode | undefined => {
    if (ifcxNodes === undefined) {
      ifcxNodes = composeIfcxStore(store);
    }
    return ifcxNodes?.get(store.entities.getGlobalId(id));
  };

  const source = (id: number): Ifc5RootAttributes => {
    if (isStepSource) {
      const record = effectiveMetadataRecord(store, id);
      if (record && record.names.length > 0) return rootAttributesFromRecord(record.names, record.attributes, id);
      const fallback = extractEntityAttributesOnDemand(store, id);
      return {
        description: fallback.description || undefined,
        objectType: fallback.objectType || undefined,
        tag: fallback.tag || undefined,
        longName: fallback.longName || undefined,
      };
    }
    const node = ifcxNodeOf(id);
    const ifcxText = (key: string, fallback: string): string | undefined => {
      const raw = node?.attributes.get(key);
      if (typeof raw === 'string') return raw;
      return fallback || undefined;
    };
    return {
      description: ifcxText(IFCX_ROOT_ATTR_KEYS.description, store.entities.getDescription(id) || ''),
      objectType: ifcxText(IFCX_ROOT_ATTR_KEYS.objectType, store.entities.getObjectType(id) || ''),
      elementType: ifcxText(IFCX_ROOT_ATTR_KEYS.elementType, ''),
      tag: ifcxText(IFCX_ROOT_ATTR_KEYS.tag, ''),
      longName: ifcxText(IFCX_ROOT_ATTR_KEYS.longName, ''),
      predefinedType: ifcxText(IFCX_ROOT_ATTR_KEYS.predefinedType, ''),
    };
  };

  const effective = (id: number, type: string): Ifc5RootAttributes => {
    if (!activeView) return source(id);
    // Unmodified creation slots still carry token provenance here. Preserve
    // the metadata reader's name-based re-layout on a retype.
    const created = activeView.readNewEntity ? activeView.readNewEntity(id) : activeView.getNewEntity?.(id);
    if (isStepSource && metadataView && (!created || activeView.getEntityTypeMutation(id))) {
      const record = effectiveMetadataRecord(store, id, metadataView);
      if (record && (record.names.length > 0 || resolvedSchemaSlots(record.type, store.schemaVersion) !== undefined)) return {
        ...rootAttributesFromRecord(record.names, record.attributes, id, activeView),
        // A class change is checked against the value of the file: a refused edit does not stand in for it (#15380).
        predefinedType: (activeView.getEntityTypeMutation ? activeView.getEntityTypeMutation(id) : activeView.getTypeMutations?.().get(id))
          ? source(id).predefinedType : undefined,
      };
    }
    if (created) {
      const record = createdRawRecord(created, activeView, id, store.schemaVersion);
      const names = record.names.length > 0 ? record.names : schemaSlots(record.type, store.schemaVersion);
      return rootAttributesFromCreated(names, record.attributes);
    }
    return applyProjectedRootPropertyEdits(
      applyRootMutations(source(id), id, type, activeView, store.schemaVersion),
      id, type, activeView, ifcxNodeOf(id), store.schemaVersion,
    );
  };

  return { source, effective, ifcxNode: ifcxNodeOf };
}

/** Resolve effective PredefinedType for full and changes-only IFC5 export: a later edit of it as an IFCX property first, then the
 * row's own choice. Null removes the value, also an incompatible source value on a class-only retype (#15380). */
export function resolveIfc5Predefined(
  row: Ifc5EntityRow,
  root: Ifc5RootAttributes,
  view: MutablePropertyView | null,
  schema: 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5',
  node?: ComposedNode,
  warnings?: string[],
): string | null | undefined {
  const edit = view ? projectedRootEdit(view, row.expressId, 'PredefinedType', row.type, node, schema) : undefined;
  if (edit !== undefined) {
    const res = resolvePredefinedTypeChoice(row.type, edit, 'named', schema);
    if (!res.warning) return res.predefinedType ?? null;
    warnings?.push(`entity #${row.expressId}: attribute PredefinedType not written - ${res.warning}`);
  }
  if (row.predefinedType !== undefined) return row.predefinedType;
  if (view?.getEntityTypeMutation?.(row.expressId) && typeof root.predefinedType === 'string' && root.predefinedType) {
    if (resolvePredefinedTypeChoice(row.type, root.predefinedType, 'source', schema).predefinedType === null) return null;
  }
  return undefined;
}

/** Write root attributes onto an IFCX node attribute map. */
export function writeIfc5RootAttributes(
  attributes: Record<string, unknown>,
  root: Ifc5RootAttributes,
  predefinedType?: string | null,
  changesOnly = false,
  isIfcxSource = false,
  classLabel?: Ifc5EntityRow['classLabel'],
): void {
  const writtenPredefined = predefinedType !== undefined
    ? (predefinedType ?? undefined)
    : (!changesOnly && isIfcxSource && typeof root.predefinedType === 'string' ? root.predefinedType : undefined);
  if (writtenPredefined !== undefined) attributes[IFCX_ROOT_ATTR_KEYS.predefinedType] = writtenPredefined;
  if (root.description !== undefined) attributes[IFCX_ROOT_ATTR_KEYS.description] = root.description;
  if (root.objectType !== undefined) attributes[IFCX_ROOT_ATTR_KEYS.objectType] = root.objectType;
  if (root.elementType !== undefined) attributes[IFCX_ROOT_ATTR_KEYS.elementType] = root.elementType;
  // Only apply the class label while its USERDEFINED choice is effective.
  if (predefinedType === 'USERDEFINED' && classLabel) attributes[`bsi::ifc::prop::${classLabel.name}`] = classLabel.value;
  if (root.tag !== undefined) attributes[IFCX_ROOT_ATTR_KEYS.tag] = root.tag;
  if (root.longName !== undefined) attributes[IFCX_ROOT_ATTR_KEYS.longName] = root.longName;
}

/**
 * Inline IFCX schema entries for emitted root attributes that buildingSMART's
 * `prop@v5a.ifcx` does not declare (`ObjectType`, `ElementType`, `Tag`, `LongName`, `PredefinedType`), so output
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
