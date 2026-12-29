/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The standard property sets of a schema, and which value goes into which of their properties. */

import { getPropertySets, type IfcPropertySetInfo } from '@ifc-lite/data';
import type { ExportValue, StandardProperty } from '@ifc-lite/ifcx';
import type { PropertyRule, SetCorrection } from '../generated/standard-set-corrections.js';
import { TAKES } from './measures.js';
import { bounded, enumerated, single, type Property } from './properties.js';
import type { TargetSchema } from './schema.js';
import { isTooLong, type Member } from './settable-attributes.js';
import type { StepToken } from './step-records.js';

/** The entity that a set is for. */
export interface SetTarget {
  /** The class of an occurrence, also for its type. */
  className: string;
  member: Member;
  /** The predefined type that is written, on the entity or on its type. */
  predefinedType: StepToken | undefined;
  /** The user-defined object/element type name when `predefinedType` is `.USERDEFINED.`. */
  objectType?: string;
}

export class StandardSets {
  private constructor(
    private readonly schema: TargetSchema,
    private readonly sets: ReadonlyMap<string, IfcPropertySetInfo>,
    private readonly corrections: Readonly<Record<string, SetCorrection>>,
  ) {}

  static async load(schema: TargetSchema): Promise<StandardSets> {
    const [sets, { STANDARD_SET_CORRECTIONS }] = await Promise.all([
      getPropertySets(schema.name), import('../generated/standard-set-corrections.js')]);
    return new StandardSets(schema, new Map(sets.map(set => [set.name, set])), STANDARD_SET_CORRECTIONS[schema.name]);
  }

  /** The property to write a value as, or why the standard one does not take it. */
  fit({ kind, value, part }: ExportValue, { set, name }: StandardProperty, { className, member, predefinedType, objectType }: SetTarget): Property | string {
    const { schema } = this;
    const known = this.sets.get(set);
    const correction = Object.hasOwn(this.corrections, set) ? this.corrections[set] : undefined;
    const rule = this.ruleOf(known, correction, name);
    if (rule === undefined) return `${schema.name} has no such property`;
    const classes = correction?.applies ?? known?.applicableEntities ?? [];
    const applies = classes.some(entry => {
      const [entity, predefined] = entry.split('/');
      if (!schema.isA(className, entity.replace(/Type$/, ''))) return false;
      if (predefined === undefined) return true;
      return /^[A-Z0-9_]+$/.test(predefined)
        ? predefinedType === `.${predefined}.`
        : predefinedType === '.USERDEFINED.' && objectType === predefined;
    });
    if (!applies) return `the set is not for ${className}${predefinedType ? ` with the predefined type ${predefinedType.slice(1, -1)}` : ''}`;
    if (correction?.only && correction.only !== member) return `the set is not for ${member === 'type' ? 'a type' : 'an occurrence'}`;
    if (rule?.[0] === 'enumeration') {
      const isMember = (kind === 'enum' || kind === 'string') && typeof value === 'string' && rule[1].includes(value);
      return isMember ? enumerated(name, value) : `${String(value)} is none of its values`;
    }
    const takes = rule && TAKES[kind as keyof typeof TAKES]?.[rule[1]];
    if (!takes) return 'its type does not take the value';
    if (typeof value === 'number' && !takes(value)) return `its type ${rule[1]} does not take ${value}`;
    if (typeof value === 'string' && rule[1] !== 'IfcText' && isTooLong(value)) return 'the value has more than 255 characters';
    if (rule[0] === 'single') return single(name, rule[1], value);
    return part === undefined ? bounded(name, rule[1], value) : `it has a range, and the value is its ${part} alone`;
  }

  /** `null` for a property that takes no value of the export, `undefined` for none. */
  private ruleOf(set: IfcPropertySetInfo | undefined, correction: SetCorrection | undefined, name: string): PropertyRule | undefined {
    const corrected = correction?.properties;
    if (corrected && Object.hasOwn(corrected, name)) return corrected[name];
    const property = set?.properties.find(entry => entry.name === name);
    if (!property) return undefined;
    const { kind, enumeration, dataType } = property;
    if (kind === 'enumeration' && enumeration) return ['enumeration', enumeration];
    return kind === 'single' && dataType ? ['single', dataType] : null;
  }
}
