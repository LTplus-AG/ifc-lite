/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Case-insensitive symbol tables over a parsed EXPRESS schema (identifiers are case-insensitive in EXPRESS). */

import { literalInt } from './meta-emitter.js';
import type { EntityDecl, ExpressRuleSchema, FunctionDecl, TypeDecl } from '../express/ast.js';

type Attribute = EntityDecl['explicit' | 'derived' | 'inverse'][number];
export interface AttributeRole { owner: EntityDecl; attribute: Attribute }
interface AttributeIndex {
  roles: Map<string, AttributeRole>;
  names: Map<string, string>;
}

export class SchemaIndex {
  private readonly constants = new Map<string, number | undefined>();

  readonly constant = (name: string): number | undefined => {
    const expr = this.schema.integerConstants?.get(name);
    if (!expr || this.constants.has(name)) return this.constants.get(name);
    this.constants.set(name, undefined);
    const value = literalInt(expr, this.constant);
    this.constants.set(name, value);
    return value;
  };
  readonly unsupportedBounds = new Set<string>();
  readonly entities = new Map<string, EntityDecl>();
  readonly types = new Map<string, TypeDecl>();
  readonly functions = new Map<string, FunctionDecl>();
  /** Enumeration item (upper) -> enumeration type names that declare it. */
  readonly enumItems = new Map<string, string[]>();
  /** Every attribute name (upper) declared anywhere, for typo detection. */
  readonly attributeNames = new Set<string>();
  private readonly attributeCache = new Map<string, AttributeIndex>();
  /** Schema qualifier TYPEOF results carry, as the rules spell it (`IFC4`, not the file's `IFC4_ADD2_TC1`). */
  typePrefix: string;

  constructor(readonly schema: ExpressRuleSchema) {
    // IFC4 ADD2 TC1 declares IFC4_ADD2_TC1 but uses IFC4 in its type names.
    this.typePrefix = schema.name.toUpperCase() === 'IFC4_ADD2_TC1' ? 'IFC4' : schema.name.toUpperCase();
    for (const e of schema.entities) {
      this.entities.set(e.name.toUpperCase(), e);
      for (const a of [...e.explicit, ...e.derived, ...e.inverse]) this.attributeNames.add(a.name.toUpperCase());
    }
    for (const t of schema.types) this.types.set(t.name.toUpperCase(), t);
    const domains = new Map<string, string[]>();
    for (const t of schema.types) {
      const spec = t.spec;
      if (spec.k !== 'enumeration' && spec.k !== 'select') continue;
      const parts = [spec.items];
      const seen = new Set([t.name.toUpperCase()]);
      let base = spec.basedOn;
      while (base) {
        const parent = this.type(base);
        if (!parent || parent.spec.k !== spec.k || seen.has(base.toUpperCase())) {
          throw new Error(`Invalid ${spec.k} BASED_ON chain for ${t.name} at ${base}`);
        }
        seen.add(base.toUpperCase());
        parts.unshift(parent.spec.items);
        if (parent.spec.extensible) {
          const members = domains.get(parent.name) ?? [];
          members.push(...spec.items);
          domains.set(parent.name, members);
        }
        base = parent.spec.basedOn;
      }
      domains.set(t.name, [...parts.flat(), ...(domains.get(t.name) ?? [])]);
    }
    for (const t of schema.types) {
      if (t.spec.k === 'enumeration' || t.spec.k === 'select') t.spec.items = [...new Set(domains.get(t.name))];
      if (t.spec.k === 'enumeration') {
        for (const item of t.spec.items) {
          const list = this.enumItems.get(item.toUpperCase()) ?? [];
          list.push(t.name);
          this.enumItems.set(item.toUpperCase(), list);
        }
      }
    }
    for (const f of schema.functions) this.functions.set(f.name.toUpperCase(), f);
  }

  entity(name: string): EntityDecl | undefined {
    return this.entities.get(name.toUpperCase());
  }

  type(name: string): TypeDecl | undefined {
    return this.types.get(name.toUpperCase());
  }

  function(name: string): FunctionDecl | undefined {
    return this.functions.get(name.toUpperCase());
  }

  canonical(name: string): string | undefined {
    return this.entity(name)?.name ?? this.type(name)?.name ?? this.function(name)?.name;
  }

  /** Supertype chain from the root down to `entity`. */
  chain(entity: EntityDecl): EntityDecl[] {
    const out: EntityDecl[] = [];
    const seen = new Set<string>();
    const visit = (e: EntityDecl) => {
      if (seen.has(e.name)) return;
      seen.add(e.name);
      for (const s of e.supertypes) {
        const parent = this.entity(s);
        if (parent) visit(parent);
      }
      out.push(e);
    };
    visit(entity);
    return out;
  }

  /** Keep each physical role separate from the spellings visible through each supertype. */
  attributesOf(entity: EntityDecl): AttributeIndex {
    const cached = this.attributeCache.get(entity.name);
    if (cached) return cached;
    const roles = new Map<string, AttributeRole>();
    const names = new Map<string, string>();
    const groups = new Map<string, Map<string, string>>();
    for (const level of this.chain(entity)) {
      const visible = new Map<string, string>();
      for (const parent of level.supertypes) {
        for (const [name, origin] of groups.get(parent.toUpperCase()) ?? []) visible.set(name, origin);
      }
      for (const attribute of [...level.explicit, ...level.derived, ...level.inverse]) {
        const target = attribute.redeclares;
        const origin = (target && groups.get(target.entity.toUpperCase())?.get(target.attribute.toUpperCase()))
          ?? `${level.name}.${attribute.name}`;
        roles.set(origin, { owner: level, attribute });
        visible.set(attribute.name.toUpperCase(), origin);
      }
      groups.set(level.name.toUpperCase(), visible);
      for (const [name, origin] of visible) {
        names.set(`${level.name.toUpperCase()}.${name}`, origin);
        if (level === entity) names.set(name, origin);
      }
    }
    const index = { roles, names };
    this.attributeCache.set(entity.name, index);
    return index;
  }

  attribute(entity: EntityDecl, name: string, group?: string): AttributeRole | undefined {
    const { roles, names } = this.attributesOf(entity);
    const key = group ? `${group}.${name}` : name;
    const origin = names.get(key.toUpperCase());
    return origin ? roles.get(origin) : undefined;
  }

  private qualifiedAccess?: Set<string>;

  /** Only emit an extra group argument where a concrete subtype can shadow this binding. */
  accessGroup(owner: EntityDecl, name: string): string | undefined {
    if (!this.qualifiedAccess) {
      this.qualifiedAccess = new Set();
      if (this.schema.entities.some(e => e.supertypes.length > 1)) {
        for (const entity of this.schema.entities) {
          const { names } = this.attributesOf(entity);
          for (const [binding, origin] of names) {
            const dot = binding.indexOf('.');
            if (dot >= 0 && names.get(binding.slice(dot + 1)) !== origin) this.qualifiedAccess.add(binding);
          }
        }
      }
    }
    return this.qualifiedAccess.has(`${owner.name}.${name}`.toUpperCase()) ? owner.name : undefined;
  }


}
