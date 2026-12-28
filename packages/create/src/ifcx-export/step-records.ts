/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { escapeStepString, formatStepReal } from '@ifc-lite/data';
import type { TargetSchema } from './schema.js';

declare const token: unique symbol;
/** An attribute value that is already STEP text, so no string of a file can reach the output unencoded. */
export type StepToken = string & { readonly [token]: true };

const asToken = (text: string): StepToken => text as StepToken;

/** `*`, for an attribute that a subtype derives. */
export const DERIVED = asToken('*');

/** A string in NFC, encoded as ISO 10303-21 asks. */
export const str = (value: string): StepToken => asToken(`'${escapeStepString(value.normalize('NFC'))}'`);
export const enumeration = (member: string): StepToken => asToken(`.${member}.`);
export const bool = (value: boolean): StepToken => asToken(value ? '.T.' : '.F.');
export const list = (items: readonly StepToken[]): StepToken => asToken(`(${items.join(',')})`);

/** A value with its data type, as a select of several types needs it. */
export const typed = (type: string, value: StepToken): StepToken => asToken(`${type.toUpperCase()}(${value})`);

export function real(value: number): StepToken {
  if (!Number.isFinite(value)) throw new RangeError(`${value} cannot be written as a STEP REAL`);
  return asToken(formatStepReal(value));
}

export function int(value: number): StepToken {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${value} cannot be written as a STEP INTEGER`);
  return asToken(String(value));
}

type Attributes = Readonly<Record<string, StepToken | undefined>>;

/** The records of a STEP file. Attributes are given by name and written in the order of the target schema. */
export class StepRecords {
  private readonly lines: string[] = [];
  private readonly guids = new Set<StepToken>();

  constructor(readonly schema: TargetSchema) {}

  get count(): number {
    return this.lines.length;
  }

  /** Write one entity and return the reference to it. An attribute that is not given is `$`. */
  add(name: string, attributes: Attributes): StepToken {
    const { reference, write } = this.reserve(name);
    write(attributes);
    return reference;
  }

  /** Keep a place for an entity that others refer to before its attributes are known. */
  reserve(name: string): { reference: StepToken; write: (attributes: Attributes) => void } {
    const at = this.lines.push('') - 1;
    const reference = asToken(`#${at + 1}`);
    return { reference, write: attributes => { this.lines[at] = this.line(reference, name, attributes); } };
  }

  private line(reference: StepToken, name: string, attributes: Attributes): string {
    const entity = this.schema.entity(name);
    if (!entity || entity.abstract) throw new Error(`${name} cannot be written in ${this.schema.name}`);
    for (const key of Object.keys(attributes)) {
      if (!entity.attributes.includes(key)) throw new Error(`${name} has no attribute ${key} in ${this.schema.name}`);
    }
    const { GlobalId } = attributes;
    if (GlobalId !== undefined) {
      // The path of a node that is a GlobalId is kept, and can be the one that a UUID path of the same file gives.
      if (this.guids.has(GlobalId)) throw new Error(`Two entities of the output have the GlobalId ${GlobalId}`);
      this.guids.add(GlobalId);
    }
    return `${reference}=${name.toUpperCase()}(${entity.attributes.map(key => attributes[key] ?? '$').join(',')});`;
  }

  data(): string {
    return this.lines.join('\n');
  }
}
