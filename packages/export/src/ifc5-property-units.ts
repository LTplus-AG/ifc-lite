/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Units of the properties in an IFCX file (#14990), the same rule as for the
 * quantities in `ifc5-quantities.ts`: IFCX has no project units and its readers
 * take a length as metres, so a measure of a STEP file is written in SI units.
 *
 * A value whose unit was named in an edit keeps that unit, and one of an IFCX
 * file is passed on as it is.
 */

import { extractPropertiesOnDemand, extractTypeEntityOwnProperties, measureUnit, unitSiOffset, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { Property } from '@ifc-lite/data';
import { isTypedPropertyValue } from '@ifc-lite/ifcx';
import { isIfcxStore } from './ifc5-ifcx-compose.js';
import { Ifc5ProjectUnits, type ProjectUnit } from './ifc5-project-units.js';
import { isStepTypeObject } from './ifc5-pset-properties.js';
import { asMetadataReadView } from './step-overlay-property-base.js';
import { unroundedPropertyValue } from './unrounded-property-value.js';

/** A property that is missing in the exported file. Names IFC5 has no official property for are not listed here. */
export interface Ifc5LeftOutProperty {
  entityId: number;
  setName: string;
  propertyName: string;
  /**
   * `unknown-unit`: its unit is not known. The file declares one that cannot be read, or several projects with different
   * ones and does not say which of them it belongs to, or the model no longer has its source to look it up.
   * `not-writable`: the value is a table, a text, range or group that would lose a unit or a bound, or no finite number.
   * `other-meaning`: only official names were asked for, and this one stands for something else there, such as an area
   * or a plain number called `Length`, or for a number in SI units, which an edited value in another unit is not.
   */
  reason: 'unknown-unit' | 'not-writable' | 'other-meaning';
}

export type UnitProperty = Pick<Property, 'name' | 'value'> & Partial<Omit<Property, 'name' | 'value'>>;
/** What only the parser says about a list of mixed types or a group of properties. */
interface SourceProperty extends UnitProperty { expressId?: number; valueDataTypes?: Array<string | undefined>; members?: SourceProperty[] }
interface SourceSet { name: string; properties: SourceProperty[] }

/** How a number becomes the one in the file. Without `scale` it stays as it is and belongs to `unit`. */
interface Conversion { scale?: number; offset?: number; unit?: string }

const NUMBER = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`;
/** The texts the parser makes of a list (`1, 2`) and of a range (`1 [0 – 2]`). */
const NUMBERS_ONLY = new RegExp(String.raw`^\s*(?:${NUMBER}(?:\s*,\s*${NUMBER})*|${NUMBER} \[${NUMBER} – ${NUMBER}\])\s*$`);

const RANGE = new RegExp(String.raw`^${NUMBER} \[${NUMBER} – ${NUMBER}\]$`);

/** How the parser writes a unit it could not read. */
const UNREAD_UNIT = /^#\d+$/;

/** The unit the official names of measures stand for. A reader knows only the name and takes the unit from it. */
const OFFICIAL_UNITS = new Map<string, { symbol: string; unitType: string }>([
  ...['Height', 'Width', 'Length', 'Depth', 'RefElevation', 'ElevationOfRefHeight', 'ElevationOfTerrain', 'Station'].map((name) => [name, { symbol: 'm', unitType: 'LENGTHUNIT' }] as const),
  ...['NetArea', 'NetSideArea', 'CrossSectionArea'].map((name) => [name, { symbol: 'm²', unitType: 'AREAUNIT' }] as const),
  ...['Volume', 'NetVolume'].map((name) => [name, { symbol: 'm³', unitType: 'VOLUMEUNIT' }] as const),
]);
/** The other official names, by what the schema wants there. */
const OFFICIAL_KINDS = new Map<string, 'count' | 'boolean' | 'string'>([['NumberOfStoreys', 'count'], ['IsExternal', 'boolean'], ['TypeName', 'string'], ['UsageType', 'string']]);
const COUNT_TYPES: ReadonlySet<string | undefined> = new Set([undefined, 'IFCINTEGER', 'IFCPOSITIVEINTEGER', 'IFCCOUNTMEASURE', 'IFCREAL', 'IFCNUMERICMEASURE']);

const changesNumbers = (conversion: Conversion): boolean =>
  conversion.scale !== undefined && (conversion.scale !== 1 || conversion.offset !== undefined);
const numbersIn = (text: string): number[] => (text.match(new RegExp(NUMBER, 'g')) ?? []).map(Number);
/** The numbers of a value that is one number or the text of a range (#14649); none for any other value. */
const numbersOf = (value: unknown): number[] => typeof value === 'number' ? [value] : typeof value === 'string' && RANGE.test(value) ? numbersIn(value.replace('–', ' ')) : [];
/** The text of a range shows one bound only together with the other one. */
const losesBound = ({ structure, value, values }: UnitProperty): boolean =>
  structure === 'bounded' && values !== undefined && !values.every((bound) => numbersIn(String(value)).includes(Number(bound)));

export class Ifc5PropertyUnits {
  private readonly fromIfcx: boolean;
  private readonly units: Ifc5ProjectUnits;
  private lastRead?: [number, SourceSet[]];

  constructor(private readonly store: IfcDataStore, private readonly view: MutablePropertyView | null, parentOf: ReadonlyMap<number, number>) {
    this.fromIfcx = isIfcxStore(store);
    this.units = new Ifc5ProjectUnits(store, view, parentOf);
  }

  /** `undefined` for a value without a unit, `null` for a unit that is not known. */
  private conversionOf(property: UnitProperty, entityId: number): Conversion | null | undefined {
    if (this.fromIfcx) return property.unit === undefined ? undefined : { unit: property.unit };
    const { dataType, unit, unitSiScale, unitSiOffset } = property;
    const measure = dataType ? measureUnit(dataType) : undefined;
    if (unit !== undefined) {
      // Any other name without a size is the one an edit gave.
      if (unitSiScale === undefined) return UNREAD_UNIT.test(unit) ? null : { unit };
      return measure?.kind === 'typed' ? toSi(measure, { symbol: unit, siScale: unitSiScale, siOffset: unitSiOffset }) : { unit };
    }
    if (measure?.kind === 'monetary') {
      const currency = this.units.currencyOf(entityId);
      return currency === null ? null : { unit: currency };
    }
    if (measure?.kind !== 'typed') return undefined;
    const convert = (declared: ProjectUnit): Conversion => toSi(measure, { ...declared, symbol: declared.symbol ?? measure.defaultSymbol });
    const declared = this.units.unitOf(entityId, measure.unitType, convert);
    return declared && convert(declared);
  }

  /** The sets of an entity as the records of the file state them, with the edits of these records. */
  private stated(entityId: number): SourceSet[] {
    if (!this.store.source?.length) return [];
    if (this.lastRead?.[0] !== entityId) {
      const view = this.rereads ? asMetadataReadView(this.view) : undefined;
      const sets = isStepTypeObject(this.store, this.view, entityId)
        ? extractTypeEntityOwnProperties(this.store, entityId, view)
        : extractPropertiesOnDemand(this.store, entityId, view);
      this.lastRead = [entityId, sets as SourceSet[]];
    }
    return this.lastRead[1];
  }

  private get rereads(): boolean {
    return !this.fromIfcx && (this.units.edited || this.units.propertiesEdited);
  }

  /** A view may know a property only as the opened file states it. If the session edited such records, it is read once more. */
  current<T extends UnitProperty>(property: T, entityId: number, setName: string): T {
    const { expressId, unit, unitSiScale } = property as T & { expressId?: number };
    // The unit named in an edit of the value itself stays.
    if (!this.rereads || (unit !== undefined && unitSiScale === undefined && !UNREAD_UNIT.test(unit))) return property;
    const sets = this.stated(entityId);
    const record = expressId === undefined ? undefined : sets.flatMap(({ properties }) => properties).find((row) => row.expressId === expressId);
    // The value too: with the old number and the new unit it would be neither.
    if (record) {
      const read = { ...property, dataType: undefined, unit: undefined, unitSiScale: undefined, unitSiOffset: undefined, ...record };
      // The reader rounds an integer beyond 2^53.
      return { ...read, value: unroundedPropertyValue(this.store, this.view, entityId, setName, read) };
    }
    const same = expressId === undefined ? sets.filter((set) => set.name === setName).flatMap(({ properties }) => properties).filter(({ name }) => name === property.name) : [];
    if (same.length === 1) return { ...property, unit: same[0].unit, unitSiScale: same[0].unitSiScale, unitSiOffset: same[0].unitSiOffset };
    return unit === undefined ? property : { ...property, unit: '#0', unitSiScale: undefined };
  }

  /** The value for the file with its unit, or why it cannot be written. */
  convert(property: UnitProperty, value: unknown, entityId: number, setName: string): { value: unknown; unit?: string } | Ifc5LeftOutProperty['reason'] {
    if (this.fromIfcx) return typeof value === 'number' && !Number.isFinite(value) ? 'not-writable' : { value, unit: property.unit };
    // Its text names only the number of rows.
    if (property.structure === 'table') return 'not-writable';
    if (typeof value === 'string' && property.structure !== undefined && !property.dataType && this.losesUnits(property, entityId, setName)) return 'not-writable';
    if (losesBound(property)) return 'not-writable';

    const isNumber = typeof value === 'number', isText = typeof value === 'string';
    if (isNumber && !Number.isFinite(value)) return 'not-writable';
    if (!isNumber && !isText) return { value };
    const conversion = this.conversionOf(property, entityId);
    if (conversion === null) return 'unknown-unit';
    if (conversion === undefined) return { value };
    const { scale, offset = 0, unit } = conversion;
    if (scale === undefined) return { value, unit };
    // 2.7 rather than the 2.7000000000000002 that a factor of 0.001 leaves.
    const si = (n: number): number => changesNumbers(conversion) ? Number((n * scale + offset).toPrecision(15)) : n;
    if (isNumber) return Number.isFinite(si(value)) ? { value: si(value), unit } : 'not-writable';
    if (!NUMBERS_ONLY.test(value)) return changesNumbers(conversion) ? 'not-writable' : { value };
    const text = value.replace(new RegExp(NUMBER, 'g'), (n) => String(si(Number(n))));
    return text.includes('Infinity') ? 'not-writable' : { value: text, unit };
  }

  /** Whether the value is what the official name stands for: the flat key says neither a type nor a unit. */
  fitsOfficialName({ name, dataType }: UnitProperty, value: unknown, unit: string | undefined, entityId: number, setName: string): boolean {
    if (value === null) return true;
    // In an IFCX file the value without a type is the one that was under the official name.
    if (this.fromIfcx && dataType === undefined && unit === undefined && this.store.properties.getForEntity(entityId).some((set) => set.name === setName
      && set.properties.some((saved) => saved.name === name && saved.dataType === undefined && saved.unit === undefined))) return true;
    const kind = OFFICIAL_KINDS.get(name);
    const numbers = numbersOf(value);
    if (kind === 'count') return ((numbers.length > 0 && numbers.every(Number.isInteger)) || (isTypedPropertyValue(value) && value.type === 'IfcInteger')) && unit === undefined && COUNT_TYPES.has(dataType?.toUpperCase());
    if (kind) return typeof value === kind;
    const official = OFFICIAL_UNITS.get(name), measure = dataType ? measureUnit(dataType) : undefined;
    if (official === undefined) return true;
    if (numbers.length === 0 || (measure && (measure.kind !== 'typed' || measure.unitType !== official.unitType))) return false;
    return unit === official.symbol || (this.fromIfcx && typeof value === 'number' && unit === undefined && measure !== undefined);
  }

  /** Whether the text of a list or a group holds numbers whose unit or bounds it does not say. */
  private losesUnits(property: SourceProperty, entityId: number, setName: string): boolean {
    let source: SourceProperty = property;
    // An edit view passes on only what `Property` has.
    if (!source.members && !source.valueDataTypes) {
      const found = this.stated(entityId).filter((set) => set.name === setName).flatMap(({ properties }) => properties)
        .find(({ name, value }) => name === property.name && value === property.value);
      // Nothing says what the numbers in the text are, such as in a set that was renamed.
      if (!found) return numbersIn(String(property.value)).length > 0;
      source = found;
    }
    const loses = (part: SourceProperty, stated?: string): boolean => {
      if (part.structure === 'table' || losesBound(part)) return true;
      if (part.members) return part.members.some((member) => loses(member));
      return (part.valueDataTypes ?? [part.dataType]).some((dataType) => {
        const conversion = this.conversionOf({ ...part, dataType }, entityId);
        if (!conversion) return conversion === null;
        return changesNumbers(conversion) || (conversion.scale === undefined && conversion.unit !== undefined && conversion.unit !== stated);
      });
    };
    return loses(source, property.unit);
  }
}

function toSi(measure: { unitType: string; defaultSymbol: string }, { symbol, siScale, siOffset }: { symbol: string; siScale: number; siOffset?: number }): Conversion {
  // A temperature needs its zero point. The parser says none for a °F the file declares without.
  if (measure.unitType === 'THERMODYNAMICTEMPERATUREUNIT' && siOffset === undefined && !symbol.endsWith('K')) {
    const offset = unitSiOffset({ symbol }, measure.unitType);
    return offset !== 0 ? { scale: siScale, offset, unit: measure.defaultSymbol } : { unit: symbol };
  }
  return { scale: siScale, ...(siOffset ? { offset: siOffset } : {}), unit: measure.defaultSymbol };
}
