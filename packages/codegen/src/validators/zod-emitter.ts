/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Emits zod 4 schemas for the authoring form of every type and entity:
 * attributes by EXPRESS name, entity references as `{ ref }`, enumerations
 * as their item, defined-type values in a SELECT as `{ typed: { type, value } }`
 * (the `@ifc-lite/data` convention), aggregates as arrays. Defined types carry
 * their WHERE rules and entities the WHERE rules decidable from their own
 * attributes, as refinements.
 */

import type { EntityDecl, TypeDecl, TypeSpec } from '../express/ast.js';
import { isLocalRule } from './local-rules.js';
import { literalInt, toTypeRef } from './meta-emitter.js';
import type { SchemaIndex } from './schema-index.js';

interface SelectLeaves {
  entities: boolean;
  values: string[];
  complete: boolean;
}

class ZodWriter {
  private readonly selects = new Map<string, SelectLeaves>();
  private readonly deferred = new Set<string>();

  constructor(readonly index: SchemaIndex) {}

  /** Dependency ordering and schema emission both need the same first-seen leaf order. */
  private selectLeaves(name: string, seen = new Set<string>()): SelectLeaves {
    const cached = this.selects.get(name);
    if (cached) return cached;

    const decl = this.index.type(name);
    if (!decl || decl.spec.k !== 'select' || seen.has(decl.name)) {
      return { entities: false, values: [], complete: false };
    }
    seen.add(decl.name);
    const values = new Set<string>();
    let entities = false;
    let complete = true;
    for (const item of decl.spec.items) {
      if (this.index.entity(item)) entities = true;
      const t = this.index.type(item);
      if (!t) continue;
      if (t.spec.k === 'select') {
        const inner = this.selectLeaves(t.name, seen);
        entities ||= inner.entities;
        complete &&= inner.complete;
        for (const value of inner.values) values.add(value);
      } else {
        values.add(t.name);
      }
    }
    // A back edge cuts the walk short. Its result and all callers on that
    // path depend on the starting SELECT, so never reuse them for another root.
    const leaves = { entities, values: [...values], complete };
    if (complete) this.selects.set(name, leaves);
    return leaves;
  }

  spec(spec: TypeSpec): string {
    switch (spec.k) {
      case 'simple': {
        const width = literalInt(spec.width, this.index.constant);
        switch (spec.name) {
          case 'REAL': case 'NUMBER': return 'z.number()';
          case 'INTEGER': return 'z.number().int()';
          case 'BOOLEAN': return 'z.boolean()';
          case 'LOGICAL': return "z.union([z.boolean(), z.literal('UNKNOWN')])";
          default: {
            if (spec.name === 'STRING' && width === undefined) return 'z.string()';
            return `z.string().refine(value => r.conformsText('${spec.name}', value, ${width}, ${!!spec.fixed}), 'invalid ${spec.name} value')`;
          }
        }
      }
      case 'named': {
        if (this.index.entity(spec.name)) return '$EntityRef';
        const t = this.index.type(spec.name);
        return t ? t.name : 'z.unknown()';
      }
      case 'aggregate': {
        const low = literalInt(spec.low, this.index.constant);
        const high = literalInt(spec.high, this.index.constant);
        let inner = this.spec(spec.of);
        if (spec.optional) inner += '.nullable()';
        let out = `z.array(${inner})`;
        if (spec.kind === 'ARRAY') {
          if (low !== undefined && high !== undefined) out += `.length(${high - low + 1})`;
        } else {
          if (low !== undefined && low > 0) out += `.min(${low})`;
          if (high !== undefined) out += `.max(${high})`;
        }
        if (spec.kind === 'SET' || spec.unique) {
          // Entity references are unique by id alone. Other members can need their
          // declared type for ordering, SELECT payloads or scalar normalization.
          const check = spec.of.k === 'named' && this.index.entity(spec.of.name)
            ? 'r.uniqueItems'
            : `items => r.uniqueItems(items, SCHEMA, ${JSON.stringify(toTypeRef(spec.of, this.index, 'unique member'))})`;
          out += `.refine(${check}, 'aggregate items must be unique')`;
        }
        return out;
      }
      default:
        return 'z.unknown()';
    }
  }

  private baseType(t: TypeDecl): string {
    if (t.spec.k === 'enumeration') return `z.enum(${JSON.stringify(t.spec.items.map((i) => i.toUpperCase()))})`;
    if (t.spec.k === 'select') {
      const leaves = this.selectLeaves(t.name);
      const members = leaves.values.map((v) => `$typed(${JSON.stringify(v)}, ${v})`);
      if (leaves.entities) members.unshift('$EntityRef');
      return members.length === 1 ? members[0] : `z.union([${members.join(', ')}])`;
    }
    return this.spec(t.spec);
  }

  typeDecl(t: TypeDecl): string {
    const base = this.baseType(t);
    const schema = t.where.length ? `${base}.superRefine(r.typeRuleRefinement(SCHEMA, ${JSON.stringify(t.name)}))` : base;
    return this.deferred.has(t.name)
      ? `export const ${t.name}: z.ZodType = z.lazy(() => ${schema});`
      : `export const ${t.name} = ${schema};`;
  }

  /** Type declarations ordered so each schema is defined before it is referenced. */
  orderedTypes(): TypeDecl[] {
    const out: TypeDecl[] = [];
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (t: TypeDecl) => {
      if (state.get(t.name)) return;
      state.set(t.name, 'visiting');
      for (const dep of this.dependencies(t)) {
        const d = this.index.type(dep);
        if (!d) continue;
        if (state.get(d.name) === 'visiting') this.deferred.add(t.name);
        else visit(d);
      }
      state.set(t.name, 'done');
      out.push(t);
    };
    for (const t of this.index.schema.types) visit(t);
    return out;
  }

  private dependencies(t: TypeDecl): string[] {
    if (t.spec.k === 'select') return this.selectLeaves(t.name).values;
    const deps: string[] = [];
    const walk = (s: TypeSpec) => {
      if (s.k === 'named') deps.push(s.name);
      else if (s.k === 'aggregate') walk(s.of);
    };
    walk(t.spec);
    return deps;
  }

  entity(e: EntityDecl): { schema: string; localRules: string[] } {
    const chain = this.index.chain(e);
    const explicit = [...this.index.attributesOf(e).roles].flatMap(([origin, { attribute }]) =>
      'optional' in attribute ? [{ origin, attribute }] : []);
    const names = new Set<string>(), collisions = new Set<string>();
    for (const { attribute } of explicit) {
      const name = attribute.name.toUpperCase();
      if (names.has(name)) collisions.add(name);
      names.add(name);
    }
    const fields = explicit.map(({ origin, attribute: a }) => {
      const key = collisions.has(a.name.toUpperCase()) ? JSON.stringify(`SELF\\${origin}`) : a.name;
      return `  ${key}: ${this.spec(a.type)}${a.optional ? '.nullish()' : ''},`;
    });
    const localRules = chain.flatMap((level) => level.where
      // Attribute kinds come from the concrete entity: a subtype may redeclare an explicit attribute as DERIVE.
      .filter((w) => isLocalRule(w.expr, level, e, this.index))
      .map((w) => `${level.name}.${w.label}`));
    let schema = `z.strictObject({\n${fields.join('\n')}\n})`;
    if (localRules.length) schema += `.superRefine(r.localRuleRefinement(SCHEMA, ${JSON.stringify(e.name)}, ${JSON.stringify(localRules)}))`;
    return { schema, localRules };
  }
}

export function emitZodSchemas(index: SchemaIndex, header: string, runtimeImport: string, zodImport: string): string {
  const w = new ZodWriter(index);
  const types = w.orderedTypes().map((t) => w.typeDecl(t));
  const entities = index.schema.entities.map((e) => `export const ${e.name} = ${w.entity(e).schema};`);
  return `${header}
import { z } from ${JSON.stringify(zodImport)};
import * as r from ${JSON.stringify(runtimeImport)};
import { SCHEMA } from './index.js';

const $EntityRef = z.strictObject({ ref: z.number().int().positive() });

${index.canonical('EntityRef') ? '' : 'export { $EntityRef as EntityRef };'}

function $typed<T extends string, S extends z.ZodType>(type: T, value: S) {
  return z.strictObject({ typed: z.strictObject({ type: z.literal(type), value }) });
}

${types.join('\n')}

${entities.join('\n')}
`;
}
