/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Property sets that are settled before anything is written, since a name or a value can keep its entity out. */

import type { ExportAccessory, ExportCatalog, ExportIssue, ExportValue } from '@ifc-lite/ifcx';
import { append } from './append.js';
import { propertySetRole, roleGuid } from './identity.js';
import { MEASURES, type ValueKind } from './measures.js';
import type { ExportSchemaName } from './schema.js';
import { isTooLong } from './settable-attributes.js';
import type { SetTarget, StandardSets } from './standard-sets.js';
import { bool, int, list, real, str, typed, type StepRecords, type StepToken } from './step-records.js';
import type { Units } from './units.js';

/** Why an entity may not be written. */
export type Fault = Pick<ExportIssue, 'code' | 'message'>;

export interface Property {
  name: string;
  entity: 'IfcPropertySingleValue' | 'IfcPropertyBoundedValue' | 'IfcPropertyEnumeratedValue' | 'IfcPropertyListValue' | 'IfcPropertyTableValue';
  attributes: Readonly<Record<string, StepToken>>;
  /** Data type of its number, which can need a unit. */
  measure?: string;
}

export interface PropertySet {
  name: string;
  properties: Property[];
}

export const VALUES_SET = 'IfcxParam_Values';
const CATALOG_SET = 'IfcxParam_Catalog';
const MANUFACTURER_SET = 'Pset_ManufacturerTypeInformation';

const INTEGERS = new Set(['IfcInteger', 'IfcCountMeasure']);

function measureOf(type: string, value: ExportValue['value']): StepToken {
  if (typeof value === 'boolean') return typed(type, bool(value));
  if (typeof value === 'number') return typed(type, INTEGERS.has(type) ? int(value) : real(value));
  // Every string type but this one has a limit, or a reader that expects one.
  return typed(isTooLong(value) ? 'IfcText' : type, str(value));
}

/** The members of a list have one type, so a single long one makes all of them texts. */
function listOf(type: string, values: readonly string[]): StepToken {
  return list(values.map(value => typed(values.some(isTooLong) ? 'IfcText' : type, str(value))));
}

export const single = (name: string, type: string, value: ExportValue['value']): Property =>
  ({ name, entity: 'IfcPropertySingleValue', attributes: { NominalValue: measureOf(type, value) }, measure: type });
/** One value and no range. */
export const bounded = (name: string, type: string, value: ExportValue['value']): Property =>
  ({ name, entity: 'IfcPropertyBoundedValue', attributes: { SetPointValue: measureOf(type, value) }, measure: type });
export const enumerated = (name: string, value: string): Property =>
  ({ name, entity: 'IfcPropertyEnumeratedValue', attributes: { EnumerationValues: listOf('IfcLabel', [value]) } });
export const listed = (name: string, type: string, values: readonly string[]): Property =>
  ({ name, entity: 'IfcPropertyListValue', attributes: { ListValues: listOf(type, values) } });
/** Texts by language tag. */
const localised = (name: string, texts: ExportAccessory['text']): Property => ({
  name, entity: 'IfcPropertyTableValue', attributes: {
    DefiningValues: listOf('IfcLabel', texts.map(([tag]) => tag)), DefinedValues: listOf('IfcText', texts.map(([, text]) => text)),
  },
});

/** `IfcURIReference` is a value of a property in IFC4.3 alone. */
export const uriType = (schema: ExportSchemaName): string => (schema === 'IFC4' ? 'IfcLabel' : 'IfcURIReference');

/** The catalog fields of a type or an accessory, without the sets that would be empty. */
export function catalogSets(
  catalog: Partial<Omit<ExportCatalog, 'accessories'>>, row: string | undefined, schema: ExportSchemaName, report: (message: string) => void,
): PropertySet[] {
  const { manufacturer, uri, articleNumber, gtin, gln, status, successor, validFrom, validTo, text = [], disclaimer = [] } = catalog;
  const fields = (entries: [name: string, type: string, value: string | undefined][]): Property[] =>
    entries.flatMap(([name, type, value]) => (value === undefined ? [] : [single(name, type, value)]));
  const standard = (name: string, value: string | undefined): string | undefined => {
    if (value === undefined || !isTooLong(value)) return value;
    report(`${MANUFACTURER_SET}.${name} exceeds 255 characters and is kept only in ${CATALOG_SET}`);
    return undefined;
  };
  return [
    { name: CATALOG_SET, properties: [
      ...fields([
        ['Manufacturer', 'IfcLabel', manufacturer], ['DefinitionURI', uriType(schema), uri], ['ArticleNumber', 'IfcIdentifier', articleNumber],
        ['GTIN', 'IfcIdentifier', gtin], ['GLN', 'IfcIdentifier', gln], ['Status', 'IfcLabel', status], ['Successor', 'IfcLabel', successor],
        ['ModelLabel', 'IfcText', row !== undefined && isTooLong(row) ? row : undefined],
        ['ValidFrom', 'IfcDate', validFrom], ['ValidTo', 'IfcDate', validTo],
      ]),
      ...(text.length ? [localised('CatalogText', text)] : []), ...(disclaimer.length ? [localised('Disclaimer', disclaimer)] : []),
    ] },
    { name: MANUFACTURER_SET, properties: fields([
      ['Manufacturer', 'IfcLabel', standard('Manufacturer', manufacturer)], ['ArticleNumber', 'IfcIdentifier', standard('ArticleNumber', articleNumber)],
      ['GlobalTradeItemNumber', 'IfcIdentifier', standard('GlobalTradeItemNumber', gtin)], ['ModelLabel', 'IfcLabel', standard('ModelLabel', row)],
    ]) },
  ].filter(({ properties }) => properties.length);
}

export interface SettledValues {
  sets: PropertySet[];
  fault: Fault | undefined;
  /** Why a value is not in the standard property that its definition names. It is in the set of the export then. */
  unfit: string[];
}

/**
 * Put each value into the standard properties that take it, else into the set of the export under its own names. Names
 * are compared as they are written, in NFC.
 */
export function settleValues(
  values: readonly ExportValue[], catalog: readonly PropertySet[], target: SetTarget, standards: StandardSets,
): SettledValues {
  const sets = new Map<string, Property[]>(catalog.map(({ name, properties }) => [name, [...properties]]));
  const own: { source: string; property: Property }[] = [];
  const unfit: string[] = [];
  for (const value of values) {
    let isStandard = false;
    for (const standard of value.standard) {
      const { source, set, name } = standard;
      const property = sets.get(set)?.some(other => other.name === name) ? 'another value has it' : standards.fit(value, standard, target);
      if (typeof property === 'string') unfit.push(`${source} is not written as ${set}.${name}: ${property}`);
      else {
        append(sets, set, property);
        isStandard = true;
      }
    }
    if (!isStandard) for (const name of value.names) own.push({ source: value.source, property: single(name.normalize('NFC'), MEASURES[value.kind as ValueKind], value.value) });
  }
  own.sort(({ property: a }, { property: b }) => (a.name < b.name ? -1 : Number(a.name > b.name)));
  const clash = own.findIndex(({ property }, i) => i > 0 && property.name === own[i - 1].property.name);
  const long = own.find(({ property }) => isTooLong(property.name));
  return {
    sets: [...own.length ? [{ name: VALUES_SET, properties: own.map(({ property }) => property) }] : [],
      ...[...sets].map(([name, properties]) => ({ name, properties }))],
    fault: clash > 0 ? { code: 'value', message: `${own[clash - 1].source} and ${own[clash].source} are both named ${own[clash].property.name}` }
      : long && { code: 'stringLength', message: `The name of a property has more than 255 characters: ${long.source}` },
    unfit,
  };
}

/** Write the sets of an anchor and return them by name. `prefix` is the role of the entity they belong to, when that is no node. */
export function writeSets(
  records: StepRecords, units: Units, anchor: string, sets: readonly PropertySet[], prefix?: `#accessory/${string}` | `#port/${string}`,
): { name: string; entity: StepToken }[] {
  return sets.map(({ name, properties }) => ({ name, entity: records.add('IfcPropertySet', {
    GlobalId: roleGuid(anchor, propertySetRole(name, prefix)), Name: str(name),
    HasProperties: list(properties.map(property => {
      if (property.measure) units.use(property.measure);
      return records.add(property.entity, { ...property.attributes, Name: str(property.name) });
    })),
  }) }));
}
