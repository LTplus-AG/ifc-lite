/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Emits the schema tables (`SchemaMeta` in `@ifc-lite/validate`) the validator runtime resolves. */

import type { EntityDecl, Expr, TypeDecl, TypeSpec } from '../express/ast.js';
import type { SchemaIndex } from './schema-index.js';

export type MetaTypeRef =
  | { k: 'simple'; name: string; width?: number; fixed?: boolean }
  | { k: 'named'; name: string }
  | { k: 'aggregate'; kind: 'LIST' | 'SET' | 'BAG' | 'ARRAY'; low?: number; high?: number; unique: boolean; optional: boolean; of: MetaTypeRef }
  | { k: 'generic' };

/** An integer literal bound or width (`2`, `-1`); undefined for `?` or an expression. */
export function literalInt(e: Expr | undefined, constant?: (name: string) => number | undefined): number | undefined {
  if (!e) return undefined;
  if (e.k === 'id') return constant?.(e.name.toUpperCase());
  if (e.k === 'num' && e.int && Number.isSafeInteger(e.value)) return e.value;
  if (e.k === 'indeterminate') return undefined;
  if (e.k === 'unary' && (e.op === '-' || e.op === '+')) {
    const n = literalInt(e.operand, constant);
    if (n !== undefined) return e.op === '-' ? -n : n;
  }
  if (e.k === 'binary') {
    const a = literalInt(e.left, constant), b = literalInt(e.right, constant);
    if (a !== undefined && b !== undefined) {
      const n = e.op === '+' ? a + b : e.op === '-' ? a - b : e.op === '*' ? a * b : NaN;
      if (Number.isSafeInteger(n)) return n;
    }
  }
  return undefined;
}

function schemaBound(expr: Expr | undefined, index: SchemaIndex, label: string): number | undefined {
  const value = literalInt(expr, index.constant);
  if (value === undefined && expr && expr.k !== 'indeterminate') index.unsupportedBounds.add(label);
  return value;
}

export function toTypeRef(spec: TypeSpec, index: SchemaIndex, owner: string): MetaTypeRef {
  switch (spec.k) {
    case 'simple': {
      const width = schemaBound(spec.width, index, owner + ' width');
      return { k: 'simple', name: spec.name, ...(width !== undefined ? { width } : {}), ...(spec.fixed ? { fixed: true } : {}) };
    }
    case 'named': return { k: 'named', name: index.canonical(spec.name) ?? spec.name };
    case 'aggregate': {
      const high = schemaBound(spec.high, index, owner + ' upper bound');
      return {
        k: 'aggregate',
        kind: spec.kind === 'AGGREGATE' ? 'BAG' : spec.kind,
        low: spec.low ? schemaBound(spec.low, index, owner + ' lower bound') : 0,
        ...(high !== undefined ? { high } : {}),
        unique: spec.kind === 'SET' || spec.unique,
        optional: spec.optional,
        of: toTypeRef(spec.of, index, owner),
      };
    }
    default: return { k: 'generic' };
  }
}

function entityMeta(e: EntityDecl, index: SchemaIndex): Record<string, unknown> {
  const own = e.explicit.filter((a) => !a.redeclares);
  const retyped = e.explicit.filter((a) => a.redeclares);
  const derivedRedeclarations = e.derived.filter((d) => d.redeclares && isInheritedExplicit(d.redeclares.entity, d.redeclares.attribute, index));
  const derived = e.derived.filter((d) => !derivedRedeclarations.includes(d));
  const meta: Record<string, unknown> = {
    name: e.name,
    abstract: e.abstract,
    attributes: own.map((a) => ({ name: a.name, type: toTypeRef(a.type, index, `${e.name}.${a.name}`), optional: a.optional })),
  };
  if (e.supertypes.length > 1) meta.supertypes = e.supertypes.map(name => index.canonical(name) ?? name);
  else if (e.supertypes[0]) meta.supertype = index.canonical(e.supertypes[0]) ?? e.supertypes[0];
  const redeclarations = [...retyped, ...e.derived, ...e.inverse].flatMap(a =>
    a.redeclares ? [[a.name, `${a.redeclares.entity}.${a.redeclares.attribute}`]] : []);
  if (redeclarations.length) meta.redeclares = Object.fromEntries(redeclarations);
  if (retyped.length) {
    meta.retyped = Object.fromEntries(retyped.map((a) => [a.name, { name: a.name, type: toTypeRef(a.type, index, `${e.name}.${a.name}`), optional: a.optional }]));
  }
  if (derivedRedeclarations.length) meta.derivedRedeclarations = derivedRedeclarations.map((d) => d.name);
  if (derived.length) meta.derived = derived.map((d) => d.name);
  if (e.inverse.length) {
    meta.inverse = e.inverse.map((i) => ({
      name: i.name,
      entity: index.canonical(i.entity) ?? i.entity,
      forAttribute: i.forAttribute,
      ...(i.forGroup ? { forGroup: index.canonical(i.forGroup) ?? i.forGroup } : {}),
      ...(i.aggregate ? { aggregate: i.aggregate } : {}),
      low: i.aggregate ? schemaBound(i.low, index, `${e.name}.${i.name} lower bound`) ?? 0 : 1,
      ...(i.aggregate ? (schemaBound(i.high, index, `${e.name}.${i.name} upper bound`) !== undefined ? { high: schemaBound(i.high, index, `${e.name}.${i.name} upper bound`) } : {}) : { high: 1 }),
    }));
  }
  if (e.unique.length) meta.unique = e.unique.map((u) => ({ label: u.label, attributes: u.attributes.map(a => a.entity ? `SELF\\${index.canonical(a.entity) ?? a.entity}.${a.name}` : a.name) }));
  return meta;
}

function isInheritedExplicit(group: string, attribute: string, index: SchemaIndex): boolean {
  const entity = index.entity(group);
  return !!entity && index.chain(entity).some((level) => level.explicit.some((a) => a.name.toUpperCase() === attribute.toUpperCase()));
}

function typeMeta(t: TypeDecl, index: SchemaIndex): Record<string, unknown> {
  if (t.spec.k === 'enumeration') return { kind: 'enum', name: t.name, items: t.spec.items.map((i) => i.toUpperCase()) };
  if (t.spec.k === 'select') return { kind: 'select', name: t.name, items: t.spec.items.map((i) => index.canonical(i) ?? i) };
  return { kind: 'defined', name: t.name, underlying: toTypeRef(t.spec, index, t.name) };
}

export function emitSchemaMeta(index: SchemaIndex, header: string, runtimeImport: string): string {
  const meta = {
    name: index.schema.name,
    typePrefix: index.typePrefix,
    entities: index.schema.entities.map((e) => entityMeta(e, index)),
    types: index.schema.types.map((t) => typeMeta(t, index)),
  };
  return `${header}
import type { SchemaMeta } from ${JSON.stringify(runtimeImport)};

export const META: SchemaMeta = ${JSON.stringify(meta, null, 1)};
`;
}
