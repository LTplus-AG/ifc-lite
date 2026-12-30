/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Property-set properties as IFCX attributes (#5376).
 *
 * The official IFC5 property schema (`prop@v5a.ifcx`) defines a FLAT key per
 * property name, `bsi::ifc::prop::<Name>`, with no pset component, and only
 * for a short list of names ({@link IFC5_KNOWN_PROP_NAMES}). Written as the
 * only key, two psets on one entity that share a property name wrote the same
 * key and the last one silently won. On import, every flat key landed in one
 * catch-all set, so which pset a property came from was never recoverable.
 *
 * Two keys, each where it belongs:
 *  - `bsi::ifc::prop::<Name>` for names the official schema defines, because a
 *    standard IFCX consumer looks the property up there. When two psets
 *    disagree on that one value, the collision is REPORTED
 *    ({@link PropertyCollision}), since the flat key can hold only one.
 *  - `bsi::ifc::v5a::<Pset>::<Name>` with a typed value, for every property
 *    when the caller asked for full fidelity (`onlyKnownProperties: false`).
 *    This is the pset-qualified form the collab snapshots and MCP draft ops
 *    already write and every IFCX reader here already parses, so nothing is
 *    lost and import restores the pset. It says the type and the unit of a
 *    measure, which is in SI units (`ifc5-property-units.ts`). It has no official schema, which is
 *    why the default (`onlyKnownProperties: true`, official keys only) does
 *    not write it. The one exception is the set of a parametric object's
 *    stored inputs, when the file has the object without its parametric data: it
 *    must not claim that reserved name and gets the `user::` form `IfcxWriter` writes.
 *
 * An integer beyond 2^53 keeps every digit under both keys (#14585): as text in
 * the typed record, and as a bare JSON number under the flat and `user::` keys,
 * which hold bare values. The bare form is REPORTED ({@link RoundedInteger}),
 * since a reader that parses JSON numbers as doubles rounds it.
 */

import { IFC_ENTITY_NAMES, PropertyValueType, StringTable, type Property, type PropertySet, type PropertyValue } from '@ifc-lite/data';
import {
  extractPropertiesOnDemand, extractTypeEntityOwnProperties, getInheritanceChainAcrossSchemas, measureUnit, type IfcDataStore,
} from '@ifc-lite/parser';
import { PARAMETER_VALUES_SET, type MutablePropertyView } from '@ifc-lite/mutations';
import {
  EXPORTED_VALUES_PREFIX, PROPERTY_TYPE_NAMES, V5A_ATTR_PREFIX, extractProperties, ifcxPropertyValue, integerRounding, isTypedPropertyValue,
  type ComposedNode, type RoundedInteger, type TypedPropertyValue,
} from '@ifc-lite/ifcx';
import type { Ifc5LeftOutProperty, Ifc5PropertyUnits, UnitProperty } from './ifc5-property-units.js';
import { IFC5_KNOWN_PROP_NAMES, recordIfEmptyPset, setMemberKey, type UnrepresentedPropertySet } from './ifc5-export-helpers.js';
import { isIfcxStore, isStepBackedStore } from './ifc5-ifcx-compose.js';
import { ifcxOwnsRootProperty, isIfcxRootText } from './ifc5-effective-rows.js';
import { asMetadataReadView, copySetIdentity, refuseBlindSetEdits, storePropertyBase } from './step-overlay-property-base.js';
import { unroundedPropertyValue } from './unrounded-property-value.js';

/** A flat official-schema key two psets on one entity disagreed on (#5376). */
export interface PropertyCollision {
  entityId: number;
  /** The property name, i.e. the `bsi::ifc::prop::<Name>` suffix. */
  propertyName: string;
  /** The psets that wrote it, in write order; the last one's value is in the flat key. */
  psetNames: string[];
  /**
   * True when a value is missing from the file: only the flat key was written
   * (`onlyKnownProperties: true`). False when every pset's value also went
   * out under its `bsi::ifc::v5a::<Pset>::<Name>` key.
   */
  valueLost: boolean;
}

interface PsetLike {
  name: string;
  properties: ReadonlyArray<UnitProperty & { type: PropertyValueType }>;
}

/** Sinks this pass reports into, shared across the whole export. */
export interface PsetPropertySinks {
  unrepresentedPropertySets: UnrepresentedPropertySet[];
  propertyCollisions: PropertyCollision[];
  roundedIntegers: RoundedInteger[];
  propertiesLeftOut: Ifc5LeftOutProperty[];
}

const isNumeric = (type: PropertyValueType): boolean => type === PropertyValueType.Real || type === PropertyValueType.Integer;

/**
 * The type a value is written as. A bounded value reads as its display text,
 * `9 [1 – 9]`, under the type of its bounds. As a number that is `NaN`, which
 * JSON writes as `null`, so text that is no number goes out as text (#14649).
 */
function writtenType({ value, type }: PsetLike['properties'][number]): PropertyValueType {
  if (!isNumeric(type) || typeof value !== 'string') return type;
  if (ifcxPropertyValue(value, type) !== value) return type;
  return Number.isFinite(Number(value)) ? type : PropertyValueType.Text;
}

/** IFCX uses native JSON types rather than IFC wrapped types, except for an integer beyond 2^53. */
function toIfcxValue(value: PropertyValue, type: PropertyValueType, dataType?: string): PropertyValue | TypedPropertyValue {
  if (value === null || value === undefined) return null;
  // Blank text states no number, but `Number('')` is 0.
  if (isNumeric(type) && typeof value === 'string' && value.trim() === '') return null;
  const exact = ifcxPropertyValue(value, type);
  if (exact !== value) return exact;
  switch (type) {
    case PropertyValueType.Real:
    case PropertyValueType.Integer: {
      const number = Number(value);
      // IFC4 allows a count of 2.5.
      return type === PropertyValueType.Integer && dataType?.toUpperCase() !== 'IFCCOUNTMEASURE' ? Math.round(number) : number;
    }
    case PropertyValueType.Boolean:
    case PropertyValueType.Logical:
      return Boolean(value);
    default:
      return value;
  }
}

/** A typed record carries a scalar; a list or object value rides as JSON text. */
function typedScalar(value: unknown): string | number | boolean | null {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  return JSON.stringify(value);
}

/** The IFC type of a value: a measure keeps its own, so that its unit makes sense. */
function typeNameOf(type: PropertyValueType, dataType: string | undefined, value: unknown): string {
  if (typeof value === 'number' && dataType && measureUnit(dataType)) return IFC_ENTITY_NAMES[dataType.toUpperCase()] ?? dataType;
  return PROPERTY_TYPE_NAMES[type] ?? 'IfcLabel';
}

const IFCX_PROJECTED_SET = 'IFC Properties';
const IFCX_ROOT_PROP_NAMES: ReadonlySet<string> = new Set(['Name', 'Description', 'ObjectType', 'ElementType', 'Tag', 'LongName', 'PredefinedType']);
const TYPED_VALUE_TYPES: Readonly<Record<string, PropertyValueType>> = {
  IFCLABEL: PropertyValueType.Label,
  IFCIDENTIFIER: PropertyValueType.Identifier,
  IFCTEXT: PropertyValueType.Text,
  IFCREAL: PropertyValueType.Real,
  IFCINTEGER: PropertyValueType.Integer,
  IFCBOOLEAN: PropertyValueType.Boolean,
  IFCLOGICAL: PropertyValueType.Logical,
};

/**
 * Decode an authored `bsi::ifc::v5a::IFC Properties::<name>` directly from the composed
 * IFCX node so a later flat `bsi::ifc::prop::<name>` (in the same or a higher layer)
 * cannot overwrite its value, dataType, or unit (#15115).
 * Returns `null` when the qualified attribute routes to quantities instead of properties.
 */
function qualifiedIfcxProperty(name: string, v5aKey: string, raw: unknown): (UnitProperty & { type: PropertyValueType }) | null {
  const probe: ComposedNode = { path: '', attributes: new Map([[v5aKey, raw]]), children: new Map() };
  const extracted = extractProperties(new Map([['', probe]]), new Map([['', 1]]), new StringTable())
    .getForEntity(1)[0]?.properties[0];
  if (!extracted) return null;
  if (!isTypedPropertyValue(raw)) return extracted;
  const upper = raw.type.toUpperCase();
  const value: PropertyValue = raw.value === null ? null : extracted.value;
  const explicitType = TYPED_VALUE_TYPES[upper];
  const isBoolType = explicitType === PropertyValueType.Boolean || explicitType === PropertyValueType.Logical;
  const type = explicitType !== undefined && (!isBoolType || typeof value === 'boolean' || value === null)
    ? explicitType
    : (typeof value === 'number' && measureUnit(upper) ? PropertyValueType.Real : extracted.type);
  return {
    ...extracted,
    name,
    value,
    type,
    dataType: upper,
    ...(raw.unit !== undefined ? { unit: raw.unit } : {}),
  };
}

/**
 * Strip root attributes (`Name`, `Description`, `ObjectType`, `ElementType`, `Tag`, `LongName`, `PredefinedType`) that the
 * IFCX reader projected from flat `bsi::ifc::prop::*` keys into the synthetic `IFC Properties`
 * set, while restoring any independently authored `bsi::ifc::v5a::IFC Properties::*` value,
 * type, and unit directly from the composed source node regardless of key/layer order (#15115).
 */
export function filterProjectedIfcxRootPsets(
  dataStore: IfcDataStore,
  view: MutablePropertyView | null,
  entityId: number,
  psets: readonly PsetLike[],
  ifcxNodeOf?: (id: number) => ComposedNode | undefined,
): PsetLike[] {
  if (!isIfcxStore(dataStore)) return [...psets];
  const ifcxNode = ifcxNodeOf?.(entityId);
  const authoredSet = view && typeof view.getForEntity === 'function'
    ? view.getForEntity(entityId, () => []).find((set) => set.name === IFCX_PROJECTED_SET)
    : undefined;
  const authoredNames = new Set(authoredSet?.properties.map((prop) => prop.name) ?? []);
  const result: PsetLike[] = [];
  for (const pset of psets) {
    if (pset.name !== IFCX_PROJECTED_SET || pset.properties.length === 0) {
      result.push(pset);
      continue;
    }
    const kept: Array<UnitProperty & { type: PropertyValueType }> = [];
    for (const prop of pset.properties) {
      const v5aKey = `${V5A_ATTR_PREFIX}${IFCX_PROJECTED_SET}::${prop.name}`;
      const projectedFlat = Boolean(ifcxNode && IFCX_ROOT_PROP_NAMES.has(prop.name)
        && !ifcxOwnsRootProperty(ifcxNode, prop.name)
        && isIfcxRootText(ifcxNode, prop.name));
      if (projectedFlat) continue;
      if (!IFCX_ROOT_PROP_NAMES.has(prop.name) || authoredNames.has(prop.name)) {
        kept.push(prop);
        continue;
      }
      const mut = view?.getPropertyMutation?.(entityId, IFCX_PROJECTED_SET, prop.name);
      if (mut?.operation === 'SET') {
        if (ifcxNode?.attributes.has(v5aKey) && (mut.unit === undefined || mut.dataType === undefined) && typeof prop.value === 'number') {
          const qualified = qualifiedIfcxProperty(prop.name, v5aKey, ifcxNode.attributes.get(v5aKey));
          if (qualified && typeof qualified.value === 'number') {
            kept.push({
              ...prop,
              ...(mut.dataType === undefined && prop.dataType === undefined && qualified.dataType !== undefined ? { dataType: qualified.dataType } : {}),
              ...(mut.unit === undefined && prop.unit === undefined && qualified.unit !== undefined ? { unit: qualified.unit } : {}),
            });
            continue;
          }
        }
        kept.push(prop);
        continue;
      }
      if (ifcxNode) {
        if (ifcxOwnsRootProperty(ifcxNode, prop.name)) {
          const qualified = qualifiedIfcxProperty(prop.name, v5aKey, ifcxNode.attributes.get(v5aKey));
          if (qualified) kept.push(qualified);
          continue;
        }
        if (isIfcxRootText(ifcxNode, prop.name)) {
          continue;
        }
        kept.push(prop);
        continue;
      }
      if (prop.dataType !== undefined || prop.unit !== undefined) kept.push(prop);
    }
    if (kept.length > 0) result.push({ ...pset, properties: kept });
  }
  return result;
}

/** Read an entity's effective psets, falling back to on-demand extraction when the parser deferred properties. */
export function readPsetsForIfc5(
  dataStore: IfcDataStore,
  mutationView: MutablePropertyView | null,
  entityId: number,
  applyMutations: boolean,
  ifcxNodeOf?: (id: number) => ComposedNode | undefined,
): readonly PsetLike[] {
  const view = applyMutations ? mutationView : null;
  const sets = filterProjectedIfcxRootPsets(dataStore, view, entityId, effectivePsets(dataStore, view, entityId), ifcxNodeOf);
  return sets.map((pset) => ({
    name: pset.name,
    properties: pset.properties.map((prop) => {
      const value = unroundedPropertyValue(dataStore, view, entityId, pset.name, prop);
      if (value === prop.value) return prop;
      const expressId = (prop as { expressId?: number }).expressId;
      return expressId === undefined ? { ...prop, value } : { ...prop, value, expressId };
    }),
  }));
}

const typeClassCache = new Map<string, boolean>();

/** True when `entityId` is a STEP-backed `IfcTypeObject` subtype that may own sets via `HasPropertySets` (#15115). */
export function isStepTypeObject(dataStore: IfcDataStore, view: MutablePropertyView | null, entityId: number): boolean {
  if (!isStepBackedStore(dataStore)) return false;
  const type = (view?.getEntityTypeMutation?.(entityId)?.newType
    ?? view?.readNewEntity?.(entityId)?.type
    ?? view?.getNewEntity?.(entityId)?.type
    ?? dataStore.entities.getTypeName(entityId)) || '';
  if (!type || type === 'Unknown') return false;
  let isType = typeClassCache.get(type);
  if (isType === undefined) {
    isType = getInheritanceChainAcrossSchemas(type).includes('IfcTypeObject');
    typeClassCache.set(type, isType);
  }
  return isType;
}

function normalizeTypePsets(sets: ReturnType<typeof extractTypeEntityOwnProperties>): PropertySet[] {
  return sets.map((set) => copySetIdentity(set, {
    name: set.name,
    globalId: set.globalId ?? '',
    properties: set.properties as Property[],
    ...(set.predefined ? { predefined: true as const } : {}),
  }));
}

function effectivePsets(dataStore: IfcDataStore, view: MutablePropertyView | null, entityId: number): readonly PsetLike[] {
  if (isStepTypeObject(dataStore, view, entityId)) {
    if (view) {
      const metadataView = asMetadataReadView(view);
      return view.getForEntity(entityId, (baseId) => {
        // Validate against the same HasPropertySets definitions that will be written (#14977, #15115).
        const own = normalizeTypePsets(extractTypeEntityOwnProperties(dataStore, baseId, metadataView));
        refuseBlindSetEdits(dataStore, view, entityId, view.hasPropertyBase?.() ? () => own : own);
        return own;
      });
    }
    const own = extractTypeEntityOwnProperties(dataStore, entityId);
    return own.length > 0 ? own : (dataStore.properties?.getForEntity(entityId) ?? []);
  }
  if (view) {
    const base = storePropertyBase(dataStore, view, entityId);
    refuseBlindSetEdits(dataStore, view, entityId, base);
    return view.getForEntity(entityId, base && (() => base));
  }
  const eager = dataStore.properties?.getForEntity(entityId) ?? [];
  return eager.length > 0 ? eager : (dataStore.onDemandPropertyMap?.has(entityId) ? extractPropertiesOnDemand(dataStore, entityId) : eager);
}

/**
 * Write one entity's psets into `attributes`. Returns how many property
 * values it wrote (a property written under both keys counts once).
 */
export function writePsetProperties(
  attributes: Record<string, unknown>,
  entityId: number,
  psets: readonly PsetLike[],
  onlyKnownProperties: boolean,
  units: Ifc5PropertyUnits,
  sinks: PsetPropertySinks,
): number {
  let written = 0;
  const flatWriters = new Map<string, { psets: string[]; value: unknown; conflict: boolean }>();
  for (const pset of psets) {
    if (recordIfEmptyPset(pset, entityId, sinks.unrepresentedPropertySets)) continue;
    for (const read of pset.properties) {
      const prop = units.current(read, entityId, pset.name);
      const named = IFC5_KNOWN_PROP_NAMES.has(prop.name);
      if (onlyKnownProperties && !named) continue;
      const type = writtenType(prop);
      const stated = toIfcxValue(prop.value, type, prop.dataType);
      // The inputs of a parametric object are plain numbers in the units of its script.
      const isInput = !onlyKnownProperties && pset.name === PARAMETER_VALUES_SET;
      const converted = isInput ? { value: stated } : units.convert(prop, stated, entityId, pset.name);
      const known = named && typeof converted !== 'string' && (isInput || units.fitsOfficialName(prop, converted.value, converted.unit, entityId, pset.name));
      if (typeof converted === 'string' || (onlyKnownProperties && !known)) {
        sinks.propertiesLeftOut.push({ entityId, setName: pset.name, propertyName: prop.name, reason: typeof converted === 'string' ? converted : 'other-meaning' });
        continue;
      }
      const { value, unit } = converted;
      if (isInput) {
        attributes[`${EXPORTED_VALUES_PREFIX}${prop.name}`] = value;
      } else if (!onlyKnownProperties) {
        const typed: TypedPropertyValue = isTypedPropertyValue(value) ? value : { type: typeNameOf(type, prop.dataType, value), value: typedScalar(value), ...(unit ? { unit } : {}) };
        attributes[setMemberKey(pset.name, prop.name)] = typed;
      }
      if (known) {
        const flatKey = `bsi::ifc::prop::${prop.name}`;
        const seen = flatWriters.get(flatKey);
        if (seen) {
          seen.psets.push(pset.name);
          if (JSON.stringify(seen.value) !== JSON.stringify(value)) seen.conflict = true;
          seen.value = value;
        } else {
          flatWriters.set(flatKey, { psets: [pset.name], value, conflict: false });
        }
        attributes[flatKey] = value;
      }
      const rounding = integerRounding(prop.value, type, known || pset.name === PARAMETER_VALUES_SET);
      if (rounding) sinks.roundedIntegers.push({ entityId, psetName: pset.name, propertyName: prop.name, ...rounding });
      written++;
    }
  }
  for (const [flatKey, writer] of flatWriters) {
    if (!writer.conflict) continue;
    sinks.propertyCollisions.push({
      entityId,
      propertyName: flatKey.slice('bsi::ifc::prop::'.length),
      psetNames: writer.psets,
      valueLost: onlyKnownProperties,
    });
  }
  return written;
}
