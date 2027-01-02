/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The schemas a writer of parametric objects states inline: the stock keys, the core keys of ifcx-param
 * (`spec/schemas/core-1.ifcx`), one key per input and one per property.
 */

import type { DataType, IfcxSchema as Schema, IfcxValueDescription } from '../../types.js';
import { ParamWriteError } from './errors.js';

type Type = IfcxValueDescription;

const of = (dataType: DataType, quantityKind?: string): Schema => ({ value: { dataType, ...(quantityKind !== undefined && { quantityKind }) } });
const string: Type = { dataType: 'String' };
const real: Type = { dataType: 'Real' };
const object: Type = { dataType: 'Object' };
const optional = (type: Type): Type => ({ ...type, optional: true });
const array = (value: Type, limits: { min?: number; max?: number } = {}): Type => ({ dataType: 'Array', arrayRestrictions: { value, ...limits } });
const members = (values: Record<string, Type>): Type => ({ dataType: 'Object', objectRestrictions: { values } });
const row4 = { min: 4, max: 4 };

const FIXED: Readonly<Record<string, Schema>> = {
  'bsi::ifc::class': { value: members({ code: string, uri: string }) },
  'bsi::ifc::prop::Name': of('String'),
  'bsi::ifc::prop::TypeName': of('String'),
  'bsi::ifc::material': { value: members({ code: string, uri: string }) },
  'usd::xformop': { value: members({ transform: array(array(real)) }) },
  'usd::usdgeom::mesh': { value: members({ faceVertexIndices: array({ dataType: 'Integer' }), points: array(array(real)) }) },
  'usd::usdgeom::visibility': { value: members({ visibility: string }) },
  'ifcxparam::ref': { value: members({ definition: string, digest: string }) },
  'ifcxparam::row': of('String'),
  'ifcxparam::catalog': {
    value: members({
      manufacturer: string, uri: string, articleNumber: optional(string), gtin: optional(string), gln: optional(string),
      status: optional({ dataType: 'Enum', enumRestrictions: { options: ['active', 'discontinued'] } }),
      successor: optional(string), validFrom: optional(string), validTo: optional(string),
      text: optional(object), disclaimer: optional(object), accessories: optional(object), package: optional(string), digest: optional(string),
    }),
  },
  'ifcxparam::classification': { value: array(members({ system: string, code: string, version: optional(string), uri: optional(string) })) },
  'ifcxparam::ifc': { value: members({ type: optional(object), occurrence: optional(object) }) },
  'ifcxparam::derived': {
    value: members({
      inputsHash: optional(string), sourceHash: string, dependencies: optional(object), outputDigest: object,
      context: optional(object), outputs: optional(object), ports: optional(object), portsDigest: optional(string), bakeProfileDigest: optional(string),
      cuts: optional(array(members({ child: string, void: string, digest: string, transform: array(array(real, row4), row4) }))),
      baseKnown: optional({ dataType: 'Boolean' }), evaluator: string, language: optional(string),
    }),
  },
  'ifcxparam::baked': { value: members({ outputDigest: string }) },
  'ifcxparam::bakeProfile': { value: members({ representations: array(string), cutHeight: optional({ dataType: 'Real', quantityKind: 'Length' }) }) },
  'ifcxparam::definition': of('String'),
};

export function fixedSchema(key: string): Schema | undefined {
  return Object.hasOwn(FIXED, key) ? FIXED[key] : undefined;
}

/** A layer can add metadata or omit the quantity kind, but two stated kinds must agree. */
export function checkSchema(key: string, existing: Schema | undefined, generated: Schema): void {
  if (existing === undefined) return;
  const prior = existing?.value;
  const next = generated.value;
  if (prior?.dataType !== next.dataType || (prior.quantityKind !== undefined && next.quantityKind !== undefined
    && prior.quantityKind !== next.quantityKind)) {
    throw new ParamWriteError(`Incompatible schema for ${key}`, 'conflict');
  }
}

/** The descriptor of an input or a `property` column by its type, as `spec/schemas/generated-1.json` gives it. */
const INPUTS: Readonly<Record<string, Schema>> = {
  length: of('Real', 'Length'), angle: of('Real', 'Plane angle'), area: of('Real', 'Area'), volume: of('Real', 'Volume'), mass: of('Real', 'Mass'),
  power: of('Real', 'Power'), temperatureDifference: of('Real', 'Thermodynamic temperature'), dimensionless: of('Real'),
  pressure: of('Real', 'Pressure'), time: of('Real', 'Time'), volumetricFlow: of('Real'), voltage: of('Real'), current: of('Real', 'Electric current'),
  integer: of('Integer'), boolean: of('Boolean'), string: of('String'), material: { value: members({ ref: string }) },
};

export function inputSchema(type: unknown): Schema | undefined {
  if (typeof type === 'string') return Object.hasOwn(INPUTS, type) ? INPUTS[type] : undefined;
  return typeof type === 'object' && type !== null && Object.hasOwn(type, 'enum') ? of('String') : undefined;
}

const KIND_OF_UNIT = new Map(Object.entries({
  Length: ['m', 'cm', 'mm', 'in', 'ft'], Area: ['m2', 'cm2', 'mm2'], Volume: ['m3', 'cm3', 'mm3', 'l'], Mass: ['kg', 'g', 't'],
  Time: ['s', 'min', 'h'], Pressure: ['Pa', 'kPa', 'mbar', 'bar'], Power: ['W', 'kW'], 'Plane angle': ['rad', 'deg'],
  'Electric current': ['A'], 'Thermodynamic temperature': ['K'],
}).flatMap(([kind, units]) => units.map((unit) => [unit, kind] as const)));

/** The descriptor of a property by its stored value. A definition gives a property no type, so the unit says what is measured. */
export function propertySchema(value: unknown, unit: unknown): Schema | undefined {
  if (typeof value === 'number') return of('Real', typeof unit === 'string' ? KIND_OF_UNIT.get(unit) : undefined);
  if (typeof value === 'boolean') return of('Boolean');
  return typeof value === 'string' ? of('String') : undefined;
}

/** The schema of every key in `used`, in name order. `own` holds those of the inputs, the properties and the `property` columns. */
export function schemasFor(used: Iterable<string>, own: Readonly<Record<string, Schema>>): Record<string, Schema> {
  return Object.fromEntries([...new Set(used)].sort().map((key) => {
    const schema = fixedSchema(key) ?? (Object.hasOwn(own, key) ? own[key] : undefined);
    if (schema === undefined) throw new Error(`no schema for the key ${key}`);
    return [key, schema];
  }));
}

export type { Schema };
