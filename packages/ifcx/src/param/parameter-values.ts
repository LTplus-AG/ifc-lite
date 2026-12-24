/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The stored input values of a parametric node, as properties.
 *
 * Every other `ifcxparam::` key is a carrier for evaluators and exporters (the
 * pin, row, catalog, derived record, bake marks) and is no property. Values are
 * read from the composed node, so an occurrence shows its type's values with
 * its own over them. Set and property names follow the ifcx-param IFC export
 * mapping ("Values and properties").
 */

import { PropertyValueType } from '@ifc-lite/data';
import { PARAMETER_VALUES_SET } from '@ifc-lite/mutations';
import { ATTR, V5A_ATTR_PREFIX, type ComposedNode } from '../types.js';
import { definitionKeyOf, PARAM_REF, paramRecord } from './inputs-hash.js';
import { embeddedDefinitionReader } from './embedded-definitions.js';

export const PARAM_PREFIX = 'ifcxparam::';
/** `user::<Set>::<Name>`: a property of a set that has no official key. */
export const USER_PREFIX = 'user::';

/**
 * Where an export without parametric data puts the values, so that its file
 * reopens with an ordinary set and does not claim the reserved name.
 */
export const EXPORTED_VALUES_PREFIX = `${USER_PREFIX}${PARAMETER_VALUES_SET}::`;
const STATED_VALUES = `${V5A_ATTR_PREFIX}${PARAMETER_VALUES_SET}::`;
const INPUT_KEY = /^ifcxparam::(?:value|slot)::(.+)::([^:]+)$/;
/** `<definition id>@<version>`, as the ifcx-param common schema spells a pin. */
const PIN = /^([a-z0-9-]+(?:\.[a-z0-9-]+)*(?:\/[a-z0-9][a-z0-9-]*)+)@\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;
const INT32_MAX = 0x7fffffff;

/**
 * Stored quantities are SI numbers; the measure says which unit a reader shows.
 * `temperatureDifference` has none: IFC's temperature measure is absolute, so a
 * reader showing Celsius would shift a difference by 273.15.
 */
const MEASURES: Readonly<Record<string, string>> = {
  length: 'IFCLENGTHMEASURE',
  angle: 'IFCPLANEANGLEMEASURE',
  area: 'IFCAREAMEASURE',
  volume: 'IFCVOLUMEMEASURE',
  mass: 'IFCMASSMEASURE',
  power: 'IFCPOWERMEASURE',
};

export interface ParameterValue {
  propName: string;
  propType: PropertyValueType;
  value: string | number | boolean;
  dataType?: string;
}

/**
 * The attributes properties and quantities are read from. On a node with stored
 * inputs, what a layer states under the name of their set is left out, whatever
 * its shape: the stored inputs are what the object is evaluated from.
 */
export function withoutStatedValues(attributes: Map<string, unknown>): Map<string, unknown> {
  const keys = [...attributes.keys()];
  if (!keys.some((key) => key.startsWith(STATED_VALUES)) || !keys.some((key) => INPUT_KEY.test(key))) return attributes;
  return new Map([...attributes].filter(([key]) => !key.startsWith(STATED_VALUES)));
}

export function parameterValueReader(
  composed: ReadonlyMap<string, ComposedNode>,
  getDefinition = embeddedDefinitionReader(composed),
): (node: ComposedNode) => ParameterValue[] {
  const typed = (propName: string, value: unknown, inputType: unknown): ParameterValue => {
    if (typeof value === 'number') {
      const integer = inputType === 'integer' && Number.isInteger(value) && Math.abs(value) <= INT32_MAX;
      const dataType = typeof inputType === 'string' && Object.hasOwn(MEASURES, inputType) ? MEASURES[inputType] : undefined;
      return { propName, propType: integer ? PropertyValueType.Integer : PropertyValueType.Real, value, ...(dataType ? { dataType } : {}) };
    }
    if (typeof value === 'boolean') return { propName, propType: PropertyValueType.Boolean, value };
    if (typeof value === 'string') return { propName, propType: PropertyValueType.String, value };
    // A material names its node, whose code is the material's name; a slot names the definition it holds.
    const record = paramRecord(value);
    const material = typeof record?.ref === 'string'
      ? paramRecord(composed.get(record.ref)?.attributes.get(ATTR.MATERIAL))?.code : undefined;
    const text = [material, record?.ref, record?.definition].find((part) => typeof part === 'string');
    return { propName, propType: PropertyValueType.String, value: typeof text === 'string' ? text : JSON.stringify(value) };
  };

  return (node) => {
    const ref = paramRecord(node.attributes.get(PARAM_REF));
    const [pin, id] = (typeof ref?.definition === 'string' && PIN.exec(ref.definition)) || [];
    const definitionKey = id === undefined ? undefined : definitionKeyOf(id);
    const out = new Map<string, ParameterValue>();
    let inputs: Record<string, unknown> | undefined;
    let lookedUp = false;
    for (const [key, value] of node.attributes) {
      const match = INPUT_KEY.exec(key);
      // Value resolution reads only the pinned definition's keys. Without a usable pin every stored value shows.
      if (!match || (definitionKey !== undefined && match[1] !== definitionKey)) continue;
      const name = out.has(match[2]) ? `${match[1]}::${match[2]}` : match[2];
      if (!lookedUp && pin !== undefined && typeof ref?.digest === 'string') {
        const doc = getDefinition(ref.digest)?.document;
        if (doc && !(doc instanceof Error) && `${doc.id}@${doc.version}` === pin) inputs = doc.inputs;
        lookedUp = true;
      }
      const input = inputs && Object.hasOwn(inputs, match[2]) ? paramRecord(inputs[match[2]]) : undefined;
      out.set(name, typed(name, value, input?.type));
    }
    return [...out.values()];
  };
}
