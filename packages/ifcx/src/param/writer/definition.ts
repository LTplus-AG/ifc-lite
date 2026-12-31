/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a writer reads of a definition, from its canonical form, and what it cannot write yet. */

import { definitionKeyOf, paramRecord } from '../inputs-hash.js';
import { inputSchema, type Schema } from './schemas.js';
import { ParamWriteError } from './errors.js';
import { storedLiteral } from './values.js';

type Members = Readonly<Record<string, unknown>>;

export interface WritableInput {
  id: string;
  /** The key a node holds its value under. */
  key: string;
  type: unknown;
  scope: 'type' | 'instance';
  /** The default in stored form; `{uri}` for a material. */
  fallback?: unknown;
}

export interface WritableDefinition {
  /** `<id>@<version>` */
  name: string;
  language: string;
  class: string;
  inputs: ReadonlyMap<string, WritableInput>;
  /** The unit each property key is shown in. */
  propertyUnits: ReadonlyMap<string, unknown>;
  /** Whether any expression reads `handedness`. Then the record of an occurrence states it. */
  readsHandedness: boolean;
  /** The canonical document. */
  doc: Members;
}

const LANGUAGE = 'ifcx-param/1.0';

const members = (value: unknown): [string, unknown][] => Object.entries(paramRecord(value) ?? {});

/** Every object with an `op`, also those inside another. */
function* ops(value: unknown): Generator<Members> {
  const open = [value];
  while (open.length) {
    const next = open.pop();
    const record = paramRecord(next);
    if (typeof record?.op === 'string') yield record;
    if (typeof next === 'object' && next !== null) for (const inner of Object.values(next)) open.push(inner);
  }
}

const refName = ({ op, args }: Members): unknown => (op === 'ref' && Array.isArray(args) ? args[0] : undefined);

function readsHandedness(doc: Members): boolean {
  for (const op of ops({ ...doc, flex: undefined })) if (refName(op) === 'handedness') return true;
  return false;
}

/** Reads a canonical definition, and refuses by name what this writer cannot write. */
export function writableDefinition(canonical: string): WritableDefinition {
  const doc = paramRecord(JSON.parse(canonical)) ?? {};
  const { id, version, language, class: ifcClass } = doc;
  const refuse = (what: string): never => {
    throw new ParamWriteError(`The definition ${typeof id === 'string' ? id : ''} ${what}, which cannot be written yet`, 'unsupported');
  };
  if (typeof id !== 'string' || typeof version !== 'string' || typeof ifcClass !== 'string' || !/^Ifc[A-Z]/.test(ifcClass)) return refuse('has no id, version or class');
  if (language !== LANGUAGE) return refuse(`is written in ${String(language)}`);
  if (members(doc.context).length > 0) refuse('reads a context, such as its host');
  for (const { op } of ops(doc.representations)) {
    if (op === 'use') refuse('places another product');
    if (op === 'mesh') refuse('places a supplied mesh');
  }
  const inputs = new Map<string, WritableInput>();
  for (const [input, value] of members(doc.inputs)) {
    const { type, scope, default: standard } = paramRecord(value) ?? {};
    if (inputSchema(type) === undefined) refuse(`has the input ${input}, which is a slot or of an unknown type`);
    const fallback = standard === undefined ? undefined : storedLiteral(type, standard);
    inputs.set(input, {
      id: input, key: `ifcxparam::value::${definitionKeyOf(id)}::${input}`, type,
      scope: scope === 'instance' ? 'instance' : 'type', ...(fallback === undefined ? {} : { fallback }),
    });
  }
  return {
    name: `${id}@${version}`, language, class: ifcClass, inputs, doc,
    propertyUnits: new Map(members(doc.properties).map(([key, property]) => [key, paramRecord(property)?.displayUnit])),
    readsHandedness: readsHandedness(doc),
  };
}

/** The properties that read `handedness`, directly or through derived values: they belong to each occurrence. */
export function occurrenceProperties({ doc }: WritableDefinition): Set<string> {
  const derived = new Map(members(doc.derived));
  const reads = (value: unknown): boolean => {
    const work = new Set([value]);
    for (const next of work) for (const op of ops(next)) {
      const name = refName(op);
      if (name === 'handedness') return true;
      if (typeof name === 'string' && derived.has(name)) work.add(derived.get(name));
    }
    return false;
  };
  return new Set(members(doc.properties).filter(([, property]) => reads(property)).map(([key]) => key));
}

/**
 * The value of `ifcxparam::ifc` for a type node or an occurrence. An evaluation does not return these attributes, so
 * only a fixed value and a plain reference to an input or a derived value can be written.
 */
export function ifcAttributes(
  definition: WritableDefinition, member: 'type' | 'occurrence', values: Members, derived: Members,
): Record<string, unknown> | undefined {
  const declared = paramRecord(paramRecord(definition.doc.ifc)?.[member]);
  if (!declared) return undefined;
  return Object.fromEntries(Object.entries(declared).filter(([name]) => name !== 'label' && name !== 'description').map(([name, expression]) => {
    const node = paramRecord(expression);
    const ref = node && refName(node);
    const value = node?.op === 'lit' && Array.isArray(node.args) ? node.args[0]
      : typeof ref !== 'string' ? undefined
      : Object.hasOwn(derived, ref) ? derived[ref] : values[ref] ?? definition.inputs.get(ref)?.fallback;
    if (!['string', 'number', 'boolean'].includes(typeof value)) {
      throw new ParamWriteError(`The definition ${definition.name} computes ifc.${member}.${name}, which cannot be written yet`, 'unsupported');
    }
    return [name, value];
  }));
}

export type { Schema };
