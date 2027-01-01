/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-element structured snapshot and delta extraction for `ifc-lite git-diff`:
 * breaks down modified elements into IFC EXPRESS attributes, property sets,
 * quantity sets, type assignments, classifications, spatial container, and
 * geometry/placement changes.
 */

import { RelationshipType, resolvedTypeName } from '@ifc-lite/data';
import type { DiffEntry } from '@ifc-lite/diff';
import type { ParsedStep } from '@ifc-lite/export';
import {
  extractAllEntityAttributes,
  extractClassificationsOnDemand,
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
  extractTypeEntityOwnProperties,
  extractTypeEntityOwnQuantities,
  getAttributeNamesAcrossSchemas,
  scaledPropertyValue,
  scaledQuantityValue,
  spatialContainerPath,
  type IfcDataStore,
  type ProjectUnits,
} from '@ifc-lite/parser';
import { classificationLabel } from '../commands/diff-classification-label.js';
import type { DiffRef } from '../commands/diff-engine.js';
import type { ComparableEntity } from '../commands/diff-scope.js';
import {
  attachStepGeometryFallback,
  describeGeometryDiff,
  type GeometryDiffDetail,
} from './element-geometry-diff.js';
import { extractElementMaterialLabels, materialsDiffer } from './element-materials.js';
import { normalizeStepToken, parseStepRecordSlots, refsInStepText } from './step-graph.js';

const SKIPPED_DIFF_ATTRS = new Set([
  'GlobalId',
  'OwnerHistory',
  'ObjectPlacement',
  'Representation',
  'RepresentationMaps',
  'HasPropertySets',
]);

/** True when any non-skipped scalar STEP attribute changed on an otherwise unchanged element. */
export function hasExtraTrackedAttrChange(
  baseParsed: ParsedStep,
  headParsed: ParsedStep,
  baseId: number,
  headId: number,
  ifcType: string,
): boolean {
  const bRec = baseParsed.instances.get(baseId);
  const hRec = headParsed.instances.get(headId);
  if (!bRec || !hRec) return false;
  const names = getAttributeNamesAcrossSchemas(ifcType);
  const bSlots = parseStepRecordSlots(bRec);
  const hSlots = parseStepRecordSlots(hRec);
  const maxLen = Math.max(bSlots.length, hSlots.length);
  for (let idx = 2; idx < maxLen; idx++) {
    const attrName = names[idx];
    if (attrName && SKIPPED_DIFF_ATTRS.has(attrName)) continue;
    const bRaw = bSlots[idx] ?? '$';
    const hRaw = hSlots[idx] ?? '$';
    if (refsInStepText(bRaw).length > 0 || refsInStepText(hRaw).length > 0) continue;
    if (normalizeStepToken(bRaw) !== normalizeStepToken(hRaw)) return true;
  }
  return false;
}

export { attachStepGeometryFallback, extractElementMaterialLabels, materialsDiffer, type GeometryDiffDetail };

export interface ElementSummary {
  readonly globalId: string;
  readonly ifcType: string;
  readonly name?: string;
  readonly container?: string;
}

export interface AttributeChange {
  readonly name: string;
  readonly from: string | null;
  readonly to: string | null;
}

export interface PropertyChange {
  readonly set: string;
  readonly name: string;
  readonly kind: 'added' | 'removed' | 'changed';
  readonly from?: string;
  readonly to?: string;
}

export interface QuantityChange {
  readonly set: string;
  readonly name: string;
  readonly kind: 'added' | 'removed' | 'changed';
  readonly from?: number;
  readonly to?: number;
}

export interface ElementDiffDetail {
  readonly globalId: string;
  readonly ifcType: string;
  readonly ifcTypeChange?: { readonly from: string; readonly to: string };
  readonly name?: string;
  readonly nameFrom?: string;
  readonly container?: string;
  readonly changeKinds: readonly string[];
  readonly changedComponents: readonly string[];
  readonly attributes: readonly AttributeChange[];
  readonly properties: readonly PropertyChange[];
  readonly quantities: readonly QuantityChange[];
  readonly typeAssignments?: { readonly added: readonly string[]; readonly removed: readonly string[] };
  readonly materials?: { readonly added: readonly string[]; readonly removed: readonly string[] };
  readonly classifications?: { readonly added: readonly string[]; readonly removed: readonly string[] };
  readonly containerChange?: { readonly from: string | null; readonly to: string | null };
  readonly geometry?: GeometryDiffDetail;
}

interface PropertySnapshot {
  /** The value in SI with its dimension: decides whether the property changed. */
  readonly comparable: string;
  /** The value as the file has it. */
  readonly display: string;
  /** Unit of a number, its own or that of the project. */
  readonly unit?: string;
}

export interface ElementSnapshot {
  readonly expressId: number;
  readonly globalId: string;
  readonly ifcType: string;
  readonly name?: string;
  readonly container?: string;
  readonly attributes: ReadonlyMap<string, string | null>;
  readonly propertySets: ReadonlyMap<string, ReadonlyMap<string, PropertySnapshot>>;
  readonly quantitySets: ReadonlyMap<string, ReadonlyMap<string, number>>;
  readonly typeAssignments: readonly string[];
  readonly materials: readonly string[];
  readonly classifications: readonly string[];
}

const DISPLAY_ATTRIBUTE_ORDER = [
  'Name',
  'Description',
  'ObjectType',
  'PredefinedType',
  'Tag',
  'LongName',
  'Elevation',
  'OverallHeight',
  'OverallWidth',
] as const;

function formatScalarValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/** Extract a structured snapshot of one comparable entity for per-element diff reporting. */
export function extractElementSnapshot(
  store: IfcDataStore,
  parsed: ParsedStep,
  entity: ComparableEntity,
  units: ProjectUnits,
): ElementSnapshot {
  const { expressId, globalId, ifcType, source, isTypeObject } = entity;
  const attributes = new Map<string, string | null>();
  const name = store.entities.getName(expressId) || source?.name || null;
  const description = store.entities.getDescription(expressId) || source?.description || null;
  const objectType = store.entities.getObjectType(expressId) || source?.objectType || null;
  attributes.set('Name', name);
  attributes.set('Description', description);
  attributes.set('ObjectType', objectType);

  const rec = parsed.instances.get(expressId);
  const rawSlots = rec ? parseStepRecordSlots(rec) : [];
  const schemaNames = getAttributeNamesAcrossSchemas(ifcType);
  const refAttrNames = new Set<string>();
  for (let idx = 0; idx < rawSlots.length; idx++) {
    const attrName = schemaNames[idx];
    if (attrName && refsInStepText(rawSlots[idx] ?? '').length > 0) {
      refAttrNames.add(attrName);
    }
  }

  for (const attr of extractAllEntityAttributes(store, expressId)) {
    if (SKIPPED_DIFF_ATTRS.has(attr.name) || refAttrNames.has(attr.name)) continue;
    if (attributes.has(attr.name) && attributes.get(attr.name) !== null) continue;
    attributes.set(attr.name, formatScalarValue(attr.value));
  }

  // Catch non-reference scalar/list STEP attributes omitted by `extractAllEntityAttributes`
  // (for example `IfcSite.RefLatitude` / `RefLongitude` compound plane-angle tuples or
  // schema-specific trailing attributes) so `hasExtraTrackedAttrChange` always has a detail row.
  for (let idx = 2; idx < rawSlots.length; idx++) {
    const attrName = schemaNames[idx] ?? `Attribute[${idx}]`;
    if (SKIPPED_DIFF_ATTRS.has(attrName) || refAttrNames.has(attrName)) continue;
    if (attributes.has(attrName) && attributes.get(attrName) !== null) continue;
    const raw = (rawSlots[idx] ?? '$').trim();
    if (!raw || raw === '$' || raw === '*' || refsInStepText(raw).length > 0) continue;
    attributes.set(attrName, normalizeStepToken(raw));
  }

  const propertySets = new Map<string, Map<string, PropertySnapshot>>();
  const rawPsets = isTypeObject
    ? extractTypeEntityOwnProperties(store, expressId)
    : extractPropertiesOnDemand(store, expressId);
  for (const set of rawPsets) {
    const props = propertySets.get(set.name) ?? new Map<string, PropertySnapshot>();
    for (const prop of set.properties) {
      const scaled = scaledPropertyValue(prop.value, prop.dataType, units, prop, store);
      // A number in a unit that cannot be read is compared as a text, `2.5 ?`, and shown as that.
      const shown = typeof scaled === 'string' ? scaled : prop.value;
      props.set(prop.name, {
        comparable: formatScalarValue(scaled),
        display: formatScalarValue(shown),
        unit: typeof shown === 'number' ? prop.unit ?? (prop.dataType ? units.unitForMeasure(prop.dataType)?.symbol : undefined) : undefined,
      });
    }
    propertySets.set(set.name, props);
  }

  const quantitySets = new Map<string, Map<string, number>>();
  const rawQsets = isTypeObject
    ? extractTypeEntityOwnQuantities(store, expressId)
    : extractQuantitiesOnDemand(store, expressId);
  for (const set of rawQsets) {
    const qtys = quantitySets.get(set.name) ?? new Map<string, number>();
    for (const qty of set.quantities) {
      const value = scaledQuantityValue(qty, units);
      // A text stands for a number in a unit that cannot be read.
      qtys.set(qty.name, typeof value === 'number' ? value : Number.NaN);
    }
    quantitySets.set(set.name, qtys);
  }

  const typeAssignments = store.relationships
    .getRelated(expressId, RelationshipType.DefinesByType, 'inverse')
    .map((typeId: number) => {
      const typeName = store.entities.getName(typeId) || store.entities.getGlobalId(typeId) || `#${typeId}`;
      return `${resolvedTypeName(store.entities, typeId)}:${typeName}`;
    })
    .sort();

  const materials = extractElementMaterialLabels(store, expressId);

  const classifications = extractClassificationsOnDemand(store, expressId)
    .map(classificationLabel)
    .filter((label) => label !== '')
    .sort();

  const container = spatialContainerPath(store, expressId);
  return {
    expressId,
    globalId,
    ifcType,
    name: name ?? undefined,
    container,
    attributes,
    propertySets,
    quantitySets,
    typeAssignments,
    materials,
    classifications,
  };
}

/** The value as the file has it, with its unit where the other side has another: 2.5 m against 2.5 mm. */
function shownBeside(value: PropertySnapshot, other: PropertySnapshot): string {
  return value.unit !== undefined && value.unit !== other.unit ? `${value.display} ${value.unit}` : value.display;
}

/** Build a rich per-element diff detail between base and head snapshots. */
export function diffElementSnapshots(
  baseSnap: ElementSnapshot,
  headSnap: ElementSnapshot,
  entry: DiffEntry<DiffRef>,
): ElementDiffDetail {
  const ifcTypeChange = baseSnap.ifcType !== headSnap.ifcType
    ? { from: baseSnap.ifcType, to: headSnap.ifcType }
    : undefined;

  const attributes: AttributeChange[] = [];
  const emittedAttrs = new Set<string>();
  for (const attrName of DISPLAY_ATTRIBUTE_ORDER) {
    emittedAttrs.add(attrName);
    const from = baseSnap.attributes.get(attrName) ?? null;
    const to = headSnap.attributes.get(attrName) ?? null;
    if (from !== to) attributes.push({ name: attrName, from, to });
  }
  const extraAttrs = [...new Set([...baseSnap.attributes.keys(), ...headSnap.attributes.keys()])]
    .filter((name) => !emittedAttrs.has(name))
    .sort();
  for (const attrName of extraAttrs) {
    const from = baseSnap.attributes.get(attrName) ?? null;
    const to = headSnap.attributes.get(attrName) ?? null;
    if (from !== to) attributes.push({ name: attrName, from, to });
  }

  const properties: PropertyChange[] = [];
  const allPsets = [...new Set([...baseSnap.propertySets.keys(), ...headSnap.propertySets.keys()])].sort();
  for (const setName of allPsets) {
    const bProps = baseSnap.propertySets.get(setName);
    const hProps = headSnap.propertySets.get(setName);
    const names = [...new Set([...(bProps?.keys() ?? []), ...(hProps?.keys() ?? [])])].sort();
    for (const propName of names) {
      const bVal = bProps?.get(propName);
      const hVal = hProps?.get(propName);
      if (!bVal && hVal) {
        properties.push({ set: setName, name: propName, kind: 'added', to: hVal.display });
      } else if (bVal && !hVal) {
        properties.push({ set: setName, name: propName, kind: 'removed', from: bVal.display });
      } else if (bVal && hVal && bVal.comparable !== hVal.comparable) {
        properties.push({ set: setName, name: propName, kind: 'changed', from: shownBeside(bVal, hVal), to: shownBeside(hVal, bVal) });
      }
    }
  }

  const quantities: QuantityChange[] = [];
  const allQsets = [...new Set([...baseSnap.quantitySets.keys(), ...headSnap.quantitySets.keys()])].sort();
  for (const setName of allQsets) {
    const bQtys = baseSnap.quantitySets.get(setName);
    const hQtys = headSnap.quantitySets.get(setName);
    const names = [...new Set([...(bQtys?.keys() ?? []), ...(hQtys?.keys() ?? [])])].sort();
    for (const qtyName of names) {
      const bVal = bQtys?.get(qtyName);
      const hVal = hQtys?.get(qtyName);
      if (bVal === undefined && hVal !== undefined) {
        quantities.push({ set: setName, name: qtyName, kind: 'added', to: hVal });
      } else if (bVal !== undefined && hVal === undefined) {
        quantities.push({ set: setName, name: qtyName, kind: 'removed', from: bVal });
      } else if (bVal !== undefined && hVal !== undefined && bVal !== hVal) {
        quantities.push({ set: setName, name: qtyName, kind: 'changed', from: bVal, to: hVal });
      }
    }
  }

  const bTypes = new Set(baseSnap.typeAssignments);
  const hTypes = new Set(headSnap.typeAssignments);
  const addedTypes = headSnap.typeAssignments.filter((t) => !bTypes.has(t));
  const removedTypes = baseSnap.typeAssignments.filter((t) => !hTypes.has(t));
  const typeAssignments = addedTypes.length > 0 || removedTypes.length > 0
    ? { added: addedTypes, removed: removedTypes }
    : undefined;

  const bMats = new Set(baseSnap.materials);
  const hMats = new Set(headSnap.materials);
  const addedMats = headSnap.materials.filter((m) => !bMats.has(m));
  const removedMats = baseSnap.materials.filter((m) => !hMats.has(m));
  const materials = addedMats.length > 0 || removedMats.length > 0
    ? { added: addedMats, removed: removedMats }
    : undefined;

  const bClasses = new Set(baseSnap.classifications);
  const hClasses = new Set(headSnap.classifications);
  const addedClasses = headSnap.classifications.filter((c) => !bClasses.has(c));
  const removedClasses = baseSnap.classifications.filter((c) => !hClasses.has(c));
  const classifications = addedClasses.length > 0 || removedClasses.length > 0
    ? { added: addedClasses, removed: removedClasses }
    : undefined;

  const containerChange = baseSnap.container !== headSnap.container
    ? { from: baseSnap.container ?? null, to: headSnap.container ?? null }
    : undefined;

  return {
    globalId: entry.key,
    ifcType: headSnap.ifcType,
    ifcTypeChange,
    name: headSnap.name,
    nameFrom: baseSnap.name !== headSnap.name ? baseSnap.name : undefined,
    container: headSnap.container,
    changeKinds: [...entry.changeKinds],
    changedComponents: [...(entry.changedComponents ?? [])].sort(),
    attributes,
    properties,
    quantities,
    typeAssignments,
    materials,
    classifications,
    containerChange,
    geometry: describeGeometryDiff(entry),
  };
}
