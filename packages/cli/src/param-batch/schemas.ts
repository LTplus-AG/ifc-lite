/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The schemas a baked file carries inline, since its `imports` are empty: the stock keys, the core
 * keys of ifcx-param (`spec/schemas/core-1.ifcx`), one key per input and one per property.
 */

import type { DataType, IfcxSchema as Schema, IfcxValueDescription } from '@ifc-lite/ifcx';

import { InputError } from '../param/json-input.js';

type Type = IfcxValueDescription;

const of = (dataType: DataType, quantityKind?: string): Schema => ({ value: { dataType, ...(quantityKind !== undefined && { quantityKind }) } });
const string: Type = { dataType: 'String' };
const real: Type = { dataType: 'Real' };
const object: Type = { dataType: 'Object' };
const optional = (type: Type): Type => ({ ...type, optional: true });
const array = (value: Type, limits: { min?: number; max?: number } = {}): Type => ({ dataType: 'Array', arrayRestrictions: { value, ...limits } });
const members = (values: Record<string, Type>): Type => ({ dataType: 'Object', objectRestrictions: { values } });
const row4 = { min: 4, max: 4 };

const INPUTS: Readonly<Record<string, Schema>> = {
  length: of('Real', 'Length'), angle: of('Real', 'Plane angle'), area: of('Real', 'Area'), volume: of('Real', 'Volume'), mass: of('Real', 'Mass'),
  power: of('Real', 'Power'), temperatureDifference: of('Real', 'Thermodynamic temperature'), dimensionless: of('Real'),
  pressure: of('Real', 'Pressure'), time: of('Real', 'Time'), volumetricFlow: of('Real'), voltage: of('Real'), current: of('Real', 'Electric current'),
  integer: of('Integer'), boolean: of('Boolean'), string: of('String'), material: { value: members({ ref: string }) },
};

// prop@v5a. Every stock descriptor is checked against the upstream fixture in batch.test.ts.
const STOCK = new Map<string, string>();
for (const [type, names] of [
  ['string', ['Name', 'Description', 'TypeName', 'UsageType']],
  ['integer', ['NumberOfStoreys']], ['boolean', ['IsExternal']], ['dimensionless', ['Station']],
  ['length', ['RefElevation', 'ElevationOfRefHeight', 'ElevationOfTerrain', 'Height', 'Width', 'Length', 'Depth']],
  ['area', ['NetArea', 'NetSideArea', 'CrossSectionArea']],
  ['volume', ['Volume', 'NetVolume']],
] as const) for (const name of names) STOCK.set(`bsi::ifc::prop::${name}`, type);

export function stockType(key: string): string | undefined {
  const type = STOCK.get(key);
  if (!type && key.startsWith('bsi::ifc::')) throw new InputError(`${key} is not a stock IFC property`);
  return type;
}

export function checkProperty(key: string, descriptor: Schema, declared?: unknown): void {
  const type = stockType(key);
  if (!type) return;
  const stock = INPUTS[type]!;
  if ((typeof declared === 'string' && declared !== type) || stock.value.dataType !== descriptor.value.dataType
    || stock.value.quantityKind !== descriptor.value.quantityKind) {
    throw new InputError(`${key} does not match a stock IFC property of this type`);
  }
}

const FIXED: Readonly<Record<string, Schema>> = {
  'bsi::ifc::class': { value: members({ code: string, uri: string }) },
  ...Object.fromEntries([...STOCK].map(([key, type]) => [key, INPUTS[type]!])),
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

export function inputSchema(type: unknown): Schema | undefined {
  if (typeof type === 'string') return Object.hasOwn(INPUTS, type) ? INPUTS[type] : undefined;
  return typeof type === 'object' && type !== null && Object.hasOwn(type, 'enum') ? of('String') : undefined;
}

/** The types with a quantity kind. */
export const QUANTITIES = Object.entries(INPUTS).filter(([, { value }]) => value.quantityKind !== undefined).map(([type]) => type);

/** The descriptor of a property by its stored value, and for a number by the type of its expression if that has a quantity kind. */
export function propertySchema(value: unknown, type: string | undefined): Schema | undefined {
  if (typeof value === 'number') return type === undefined ? of('Real') : inputSchema(type);
  if (typeof value === 'boolean') return of('Boolean');
  return typeof value === 'string' ? of('String') : undefined;
}

/** The schema of every key in `used`, in name order. `own` holds those of the inputs, the properties and the `property` columns. */
export function schemasFor(used: Iterable<string>, own: Readonly<Record<string, Schema>>): Record<string, Schema> {
  return Object.fromEntries([...new Set(used)].sort().map((key) => {
    const schema = Object.hasOwn(FIXED, key) ? FIXED[key] : Object.hasOwn(own, key) ? own[key] : undefined;
    if (schema === undefined) throw new Error(`no schema for the key ${key}`);
    return [key, schema];
  }));
}

export type { Schema };
