/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the batch command can write of a definition, read from its canonical form. The rest is refused before any row. */

import { bakeProfileDigest } from '@ifc-lite/ifcx';
import { plain, shown } from '../param/finding.js';
import { InputError, isObject, own } from '../param/json-input.js';
import { inputSchema, type Schema } from './schemas.js';

type Members = Record<string, unknown>;

const LANGUAGE = 'ifcx-param/1.0';

export interface BatchDefinition {
  id: string;
  version: string;
  language: string;
  class: string;
  classification?: unknown;
  /** The canonical text and its digest. */
  text: string;
  digest: string;
  /** The key of each input on a type node, with its schema. */
  inputKeys: ReadonlyMap<string, Schema>;
  /** Each material input, with the dictionary URI of its default. */
  materials: ReadonlyMap<string, string | undefined>;
  /** The properties that read `handedness`: they belong to each occurrence and not to its type. */
  occurrenceProperties: ReadonlySet<string>;
  /** Whether any expression reads `handedness`. Then the record of an occurrence states it. */
  readsHandedness: boolean;
  hasPorts: boolean;
  /** `ifcxparam::ifc` of the type node and of the occurrence. */
  ifc: { type?: Members; occurrence?: Members };
  /** What is baked: every representation, and the clearances when there are any. */
  profile: string[];
  bakeProfileDigest: string;
}

/** `example.org/heating/vessel` gives `org.example::heating.vessel`. */
export function definitionKey(id: string): string {
  const [domain = '', ...path] = id.split('/');
  return `${domain.split('.').reverse().join('.')}::${path.join('.')}`;
}

const members = (value: unknown): [string, unknown][] => (isObject(value) ? Object.entries(value) : []);

/** The evaluator does not return the evaluated `ifc` attributes, so only fixed values can be written. */
function fixedAttributes(ifc: unknown, member: 'type' | 'occurrence'): Members | undefined {
  const declared = isObject(ifc) ? own(ifc, member) : undefined;
  if (declared === undefined) return undefined;
  return Object.fromEntries(members(declared).filter(([name]) => name !== 'label' && name !== 'description').map(([name, expression]) => {
    const args = isObject(expression) && own(expression, 'op') === 'lit' ? own(expression, 'args') : undefined;
    const value: unknown = Array.isArray(args) ? args[0] : undefined;
    if (!['string', 'number', 'boolean'].includes(typeof value)) {
      throw new InputError(`the definition computes ifc.${member}.${plain(name)}. This version writes only fixed values there`);
    }
    return [name, value];
  }));
}

function refuser(name: string): (what: string) => never {
  return (what) => { throw new InputError(`${name} ${plain(what)}. This version of the batch command does not support that`); };
}

/**
 * Refuses by name what this command cannot write. It reads the document before the evaluator does, in
 * source or canonical form, since a nested product or a table of another package would not load.
 */
export function checkSupported(doc: Readonly<Members>, name: string): void {
  const refuse = refuser(name);
  if (doc.language !== LANGUAGE) refuse(`is written in ${shown(doc.language)}`);
  if (members(doc.context).length > 0) refuse('reads a context, such as its host');
  for (const [table, value] of members(doc.tables)) if (isObject(value) && own(value, 'package') !== undefined) refuse(`looks up values in the package ${shown(own(value, 'package'))} (table ${table})`);
  for (const [input, declaration] of members(doc.inputs)) {
    if (!isObject(declaration)) continue;
    if (own(declaration, 'scope') === 'instance') refuse(`has the input ${input}, which each occurrence sets`);
    if (inputSchema(own(declaration, 'type')) === undefined) refuse(`has the input ${input}, which is a slot or of an unknown type`);
  }
  for (const op of ops(doc.representations)) {
    if (op.op === 'use') refuse(`places the nested product ${shown(own(op, 'ref') ?? own(op, 'slot'))} (op ${shown(op.id)})`);
    if (op.op === 'mesh') refuse(`places a supplied mesh (op ${shown(op.id)})`);
  }
}

/** Every object with an `op`, also those inside another. */
function* ops(value: unknown): Generator<Members> {
  if (isObject(value) && typeof value.op === 'string') yield value;
  if (typeof value === 'object' && value !== null) for (const inner of Object.values(value)) yield* ops(inner);
}

const named = ({ op, args }: Members): unknown => (op === 'ref' && Array.isArray(args) ? args[0] : undefined);

/** The properties whose value or `when` reads `handedness`, directly or through derived values. */
function handedProperties(doc: Members): Set<string> {
  const derived = new Map(members(doc.derived));
  const reads = (value: unknown, seen: Set<string>): boolean => {
    for (const op of ops(value)) {
      const name = named(op);
      if (name === 'handedness') return true;
      if (typeof name !== 'string' || seen.has(name) || !derived.has(name)) continue;
      seen.add(name);
      if (reads(derived.get(name), seen)) return true;
    }
    return false;
  };
  return new Set(members(doc.properties).filter(([, property]) => reads(property, new Set())).map(([key]) => key));
}

export function readBatchDefinition(canonical: string, digest: string, name: string): BatchDefinition {
  const doc = JSON.parse(canonical) as Members;
  checkSupported(doc, name);
  const { id, version, class: ifcClass } = doc;
  if (typeof id !== 'string' || typeof version !== 'string' || typeof ifcClass !== 'string') return refuser(name)('has no id, version or class');

  const key = definitionKey(id);
  const inputKeys = new Map<string, Schema>();
  const materials = new Map<string, string | undefined>();
  for (const [input, declaration] of members(doc.inputs)) {
    if (!isObject(declaration)) continue;
    inputKeys.set(`ifcxparam::value::${key}::${input}`, inputSchema(declaration.type)!);
    if (declaration.type !== 'material') continue;
    const standard = own(declaration, 'default');
    materials.set(input, isObject(standard) && typeof standard.uri === 'string' ? standard.uri : undefined);
  }
  const representations = (Array.isArray(doc.representations) ? doc.representations : [])
    .flatMap((r: unknown) => (isObject(r) && typeof r.identifier === 'string' ? [r.identifier] : []));
  const surroundings = isObject(doc.interface) ? doc.interface : {};
  const clearances = members(surroundings.envelopes).length > 0 ? ['Clearance'] : [];
  const profile = [...new Set([...representations, ...clearances])];
  return {
    id, version, language: LANGUAGE, class: ifcClass, classification: doc.classification, text: canonical, digest, inputKeys, materials,
    occurrenceProperties: handedProperties(doc),
    readsHandedness: [...ops({ ...doc, flex: undefined })].some((op) => named(op) === 'handedness'),
    hasPorts: own(surroundings, 'ports') !== undefined,
    ifc: { type: fixedAttributes(doc.ifc, 'type'), occurrence: fixedAttributes(doc.ifc, 'occurrence') },
    profile, bakeProfileDigest: bakeProfileDigest(doc, { representations: profile }),
  };
}
