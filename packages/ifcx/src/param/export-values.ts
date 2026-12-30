/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The values of a node that an export writes as properties: inputs after defaults, the outputs of `properties` and
 * other keys with `::prop::`. Each is named and typed by the pinned definition, or by its JSON value without one.
 */

import { ATTR, type ComposedNode } from '../types.js';
import { ownKeys } from './carrier.js';
import type { EmbeddedDefinition, EmbeddedDefinitionReader } from './embedded-definitions.js';
import type { Report } from './export-meshes.js';
import type { ExportIssue, ExportValue, StandardProperty } from './export-scene-types.js';
import { kindOfExpression, type TypeNames, type ValueKind } from './expression-type.js';
import { definitionKeyOf, paramRecord } from './inputs-hash.js';
import { isQuantity, quantityLiteral } from './value-types.js';

const STORED = /^ifcxparam::(value|slot)::(.+)::([^:]+)$/;
const TYPE_NAME = 'bsi::ifc::prop::TypeName';
const PROPERTY = '::prop::';

type Scope = 'type' | 'instance';

export interface ValueContext {
  composed: ReadonlyMap<string, ComposedNode>;
  getDefinition: EmbeddedDefinitionReader;
  /** The URIs of the materials of the file by their code. */
  materialUris: () => ReadonlyMap<unknown, ReadonlySet<unknown>>;
}

export function valueContext(composed: ReadonlyMap<string, ComposedNode>, getDefinition: EmbeddedDefinitionReader): ValueContext {
  let uris: Map<unknown, Set<unknown>> | undefined;
  return { composed, getDefinition, materialUris: () => {
    if (uris) return uris;
    uris = new Map();
    for (const { attributes } of composed.values()) {
      const material = paramRecord(attributes.get(ATTR.MATERIAL));
      if (material) uris.set(material.code, (uris.get(material.code) ?? new Set()).add(material.uri));
    }
    return uris;
  } };
}

/** Whose values are read. */
export interface ValueSource {
  node: ComposedNode;
  /** The inputs it reads, by `typeInputs` or `occurrenceInputs`. */
  inputs: ReadonlyMap<string, unknown>;
  /** The type node of an occurrence. */
  type?: ComposedNode;
  /** The keys of a type that is not its own. */
  otherType?: ReadonlySet<string>;
  /** For a type node, the keys that its occurrences have from it. */
  taken?: ReadonlySet<string>;
}

export interface ReadValues {
  values: ExportValue[];
  /** Why the node may not be written. */
  fault: Pick<ExportIssue, 'code' | 'message'> | undefined;
}

const lastSegment = (key: string): string => key.slice(key.lastIndexOf('::') + 2);
const sorted = (keys: Iterable<string>): string[] => [...keys].sort();
const isParameter = (key: string): boolean => key.startsWith('ifcxparam::');

/** Whether this module reads the attribute, and so reports it when it is not written. */
export const isValueKey = (key: string): boolean => STORED.test(key) || (key.includes(PROPERTY) && key !== TYPE_NAME && !isParameter(key));

/** The expression of a `properties` entry, which can stand in an object beside `when` and `ifcProperty`. */
function expressionOf(property: unknown): unknown {
  const record = paramRecord(property);
  return record && Object.hasOwn(record, 'expr') ? record.expr : property;
}

function standardOf(source: string, declaration: unknown): StandardProperty[] {
  const { set, name } = paramRecord(paramRecord(declaration)?.ifcProperty) ?? {};
  return typeof set === 'string' && typeof name === 'string' ? [{ source, set, name }] : [];
}

/** A value as its kind holds it, `undefined` when the file has another. */
function checked(kind: ValueKind, value: unknown): ExportValue['value'] | undefined {
  if (kind === 'boolean') return typeof value === 'boolean' ? value : undefined;
  if (kind === 'string' || kind === 'enum') return typeof value === 'string' ? value : undefined;
  if (kind === 'integer') return Number.isSafeInteger(value) ? value as number : undefined;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The kind a value has without a definition to say so. */
function kindOfJson(value: unknown): ValueKind | undefined {
  if (typeof value === 'number') return 'dimensionless';
  return typeof value === 'boolean' || typeof value === 'string' ? typeof value as 'boolean' | 'string' : undefined;
}

function defaultOf(value: unknown, type: unknown): unknown {
  const record = paramRecord(value);
  if (!record) return value;
  if (Object.hasOwn(record, 'q')) return isQuantity(type) ? quantityLiteral(record, type) : undefined;
  if (Object.hasOwn(record, 'enum')) return Object.hasOwn(paramRecord(type) ?? {}, 'enum') ? record.member : undefined;
  return value;
}

class ValueReader {
  readonly values: ExportValue[] = [];
  fault: ReadValues['fault'];
  private readonly node: ComposedNode;
  /** Whether the node says it, and not its type. Of what a type node has from its own edges, only the inputs count. */
  private readonly holds: (key: string) => boolean;

  constructor({ node, type, otherType, taken, inputs }: ValueSource, private readonly context: ValueContext, private readonly report: Report) {
    this.node = node;
    const own = ownKeys(node);
    this.holds = key => own.has(key) || (STORED.test(key) ? !!taken && inputs.has(key) : !taken && !(type?.attributes.has(key) || otherType?.has(key)));
  }

  /** The keys it holds that pass the test, sorted. */
  keys(test: (key: string) => boolean): string[] {
    return sorted([...this.node.attributes.keys()].filter(key => this.holds(key) && test(key)));
  }

  attribute(key: string): unknown {
    return this.holds(key) ? this.node.attributes.get(key) : undefined;
  }

  add(source: string, kind: ExportValue['kind'], value: ExportValue['value'], names: string[], standard: StandardProperty[] = [], part?: string): void {
    this.values.push({ source, kind, value, names, standard, ...(part !== undefined && { part }) });
  }

  untyped(key: string): void {
    const value = this.attribute(key);
    const kind = kindOfJson(value);
    const read = kind && checked(kind, value);
    if (kind && read !== undefined) this.add(key, kind, read, [lastSegment(key)]);
    else this.report('value', `${key} has no IFC type`);
  }

  /** A material as its code and a slot as the definition in it. */
  reference(id: string, slot: boolean, value: unknown): string | undefined {
    const record = paramRecord(value);
    if (slot) {
      if (typeof record?.definition === 'string') return record.definition;
      this.report('value', `${id} names no definition`);
      return undefined;
    }
    const material = paramRecord((typeof record?.ref === 'string' ? this.context.composed.get(record.ref) : undefined)?.attributes.get(ATTR.MATERIAL));
    if (typeof material?.code !== 'string') {
      this.report('value', `${id} names a material that the file does not hold`);
      return undefined;
    }
    if (this.context.materialUris().get(material.code)!.size > 1) {
      this.report('value', `${id} is written as ${material.code}, and another material of the file has the same code`);
    }
    return material.code;
  }

  /** The type names of a definition, with the columns of the packages it reads. */
  names({ inputs, derived, tables }: EmbeddedDefinition): TypeNames {
    return {
      declared: name => (paramRecord(inputs[name]) ?? paramRecord(derived?.[name]))?.type,
      column: (table, column) => paramRecord(this.columnsOf(tables?.[table])?.[column])?.type,
    };
  }

  columnsOf(table: unknown): Record<string, unknown> | undefined {
    const { columns, digest, catalog } = paramRecord(table) ?? {};
    // A catalog is a package too, and the type node says which edition its row is from.
    const pin = catalog === undefined ? digest : paramRecord(this.node.attributes.get('ifcxparam::catalog'))?.digest;
    const document = typeof pin === 'string' ? this.context.getDefinition(pin)?.document : undefined;
    return paramRecord(columns) ?? (document instanceof Error ? undefined : document?.columns);
  }

  input(id: string, declaration: Record<string, unknown>, definition: EmbeddedDefinition, inputs: ValueSource['inputs'], second: string[]): string[] {
    const { type, part } = declaration;
    const slot = Object.hasOwn(paramRecord(type) ?? {}, 'slot');
    const stored = inputs.get(`ifcxparam::${slot ? 'slot' : 'value'}::${definitionKeyOf(definition.id)}::${id}`);
    const value = stored ?? defaultOf(declaration.default, type);
    if (value === undefined || value === null) {
      if (declaration.default !== undefined && declaration.default !== null) this.report('value', `The default of ${id} cannot be read`);
      return [];
    }
    if (slot || type === 'material') {
      const text = this.reference(id, slot, value);
      if (text === undefined) return [];
      const matched = second.filter(key => this.attribute(key) === text);
      this.add(id, 'reference', text, matched.length ? [...new Set(matched.map(lastSegment))] : [id]);
      return matched;
    }
    const kind = isQuantity(type) || type === 'integer' || type === 'boolean' || type === 'string' ? type
      : Object.hasOwn(paramRecord(type) ?? {}, 'enum') ? 'enum' : undefined;
    const read = kind && checked(kind, value);
    if (!kind || read === undefined) {
      this.report('value', `${id} has a value or a type that the export does not know`);
      return [];
    }
    const matched = second.filter(key => this.attribute(key) === read);
    const names = matched.length ? [...new Set(matched.map(lastSegment))] : [id];
    const standard = [...standardOf(id, declaration), ...matched.flatMap(key => standardOf(key, definition.properties?.[key]))];
    this.add(id, kind, read, names, standard, typeof part === 'string' ? part : undefined);
    return matched;
  }

  /** An output of `properties`, a property cell of a table or a key of a publisher. */
  output(key: string, definition: EmbeddedDefinition, names: TypeNames): void {
    const property = definition.properties?.[key];
    const cell = Object.values(definition.tables ?? {}).flatMap(table => Object.values(this.columnsOf(table) ?? {}))
      .map(paramRecord).find(column => column?.role === 'property' && column.property === key);
    if (property === undefined && !cell) return this.untyped(key);
    const kind = property === undefined ? kindOfExpression({ op: 'ref', args: [key] }, { ...names, declared: () => cell?.type })
      : kindOfExpression(expressionOf(property), names);
    if (typeof kind === 'object') {
      this.fault ??= { code: 'value', message: `${key} has a dimension without an IFC measure: ${JSON.stringify(kind.dimension)}` };
      return;
    }
    if (kind === undefined) {
      this.report('value', `The type of ${key} cannot be told from the definition, and is taken from its value`);
      return this.untyped(key);
    }
    const read = checked(kind, this.attribute(key));
    if (read === undefined) this.report('value', `${key} is no ${kind}`);
    else this.add(key, kind, read, [lastSegment(key)], standardOf(key, property));
  }
}

/** Read the inputs of the given scopes and the properties that the node states itself. */
export function readValues(
  source: ValueSource, definition: EmbeddedDefinition | undefined, scopes: readonly Scope[], context: ValueContext, report: Report,
): ReadValues {
  const reader = new ValueReader(source, context, report);
  const held = reader.keys(key => isValueKey(key) && !STORED.test(key));
  const stored = reader.keys(key => STORED.test(key));
  if (!definition) {
    for (const key of [...stored, ...held]) reader.untyped(key);
    return reader;
  }
  const inputs = Object.entries(definition.inputs).flatMap(([id, declaration]) => {
    const record = paramRecord(declaration);
    return record && scopes.includes((record.scope ?? 'type') as Scope) ? [[id, record] as const] : [];
  }).sort(([a], [b]) => (a < b ? -1 : 1));
  const known = new Set(inputs.map(([id]) => id));
  // A property that is one input and nothing else is a second name of that input,
  // provided its stored value matches what the input resolved to.
  const second = new Map<string, string>();
  for (const key of held) {
    const { op, args } = paramRecord(expressionOf(definition.properties?.[key])) ?? {};
    if (op === 'ref' && Array.isArray(args) && args.length === 1 && known.has(args[0])) second.set(key, args[0]);
  }
  const merged = new Set<string>();
  for (const [id, declaration] of inputs) {
    for (const key of reader.input(id, declaration, definition, source.inputs, held.filter(key => second.get(key) === id))) {
      merged.add(key);
    }
  }
  const names = reader.names(definition);
  for (const key of held) if (!merged.has(key)) reader.output(key, definition, names);

  const definitionKey = definitionKeyOf(definition.id);
  const foreign = stored.filter(key => {
    const [, , owner, id] = STORED.exec(key)!;
    // An occurrence reads its own inputs from the type node too.
    return owner !== definitionKey || !(known.has(id) || (Object.hasOwn(definition.inputs, id) && source.taken?.has(key)));
  });
  if (foreign.length) report('value', `Not written, since the definition has no such input here, or no occurrence takes it: ${foreign.join(', ')}`);
  return reader;
}
