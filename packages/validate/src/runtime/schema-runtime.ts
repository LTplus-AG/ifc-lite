/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Resolves the emitted schema tables into lookups the validator runs on. */

import type {
  AttributeMeta, CompiledRule, CompiledRules, DerivedFn, EntityMeta, EntityRuleFn, InverseMeta, SchemaMeta, TypeMeta, TypeRef, TypeRuleFn,
} from './schema-meta.js';

export interface ResolvedAttribute extends AttributeMeta {
  declaredBy: string;
  /** True when this entity (or a supertype of it) redeclares the attribute as DERIVE. */
  derived: boolean;
}

export type AttributeSlot =
  | { k: 'explicit'; index: number; attribute: ResolvedAttribute }
  | { k: 'derived'; fn: DerivedFn | undefined; owner: string }
  | { k: 'inverse'; inverse: InverseMeta };

export interface ResolvedEntityRule {
  declaredBy: string;
  rule: CompiledRule<EntityRuleFn>;
}

export class ResolvedEntity {
  readonly upper: string;
  readonly supertypes: ResolvedEntity[] = [];
  readonly subtypes: ResolvedEntity[] = [];
  chain: ResolvedEntity[] = [];
  attributes: ResolvedAttribute[] = [];
  inverses: Array<InverseMeta & { declaredBy: string }> = [];
  rules: ResolvedEntityRule[] = [];
  readonly slots = new Map<string, AttributeSlot>();
  readonly ancestors = new Set<string>();
  typeofNames: string[] = [];
  private descendantCache?: ResolvedEntity[];

  constructor(readonly meta: EntityMeta) {
    this.upper = meta.name.toUpperCase();
  }

  get name(): string {
    return this.meta.name;
  }

  slot(name: string, group?: string): AttributeSlot | undefined {
    return (group && this.slots.get(`${group}.${name}`)) || this.slots.get(name);
  }

  isA(upperName: string): boolean {
    return this.ancestors.has(upperName);
  }

  /** This entity and every subtype, depth first. */
  descendants(): ResolvedEntity[] {
    if (!this.descendantCache) {
      const out: ResolvedEntity[] = [];
      const seen = new Set<ResolvedEntity>();
      const stack: ResolvedEntity[] = [this];
      while (stack.length) {
        const e = stack.pop()!;
        if (seen.has(e)) continue;
        seen.add(e);
        out.push(e);
        stack.push(...e.subtypes);
      }
      this.descendantCache = out;
    }
    return this.descendantCache;
  }
}

export interface ResolvedTypeRule {
  declaredBy: string;
  rule: CompiledRule<TypeRuleFn>;
}

export function underlyingType(schema: Pick<SchemaRuntime, 'type'>, type: TypeRef | undefined): TypeRef | undefined {
  const seen = new Set<string>();
  while (type?.k === 'named') {
    const name = type.name.toUpperCase();
    if (seen.has(name)) return undefined;
    seen.add(name);
    const decl = schema.type(name);
    if (decl?.kind !== 'defined') break;
    type = decl.underlying;
  }
  return type;
}

export class SchemaRuntime {
  readonly name: string;
  readonly upperName: string;
  readonly typePrefix: string;
  readonly entities = new Map<string, ResolvedEntity>();
  readonly types = new Map<string, TypeMeta>();
  /** Type rules per defined type, including those inherited from the type it is based on. */
  readonly typeRules = new Map<string, ResolvedTypeRule[]>();
  private readonly selectLeaves = new Map<string, Set<string>>();

  constructor(readonly meta: SchemaMeta, readonly rules: CompiledRules) {
    this.name = meta.name;
    this.upperName = meta.name.toUpperCase();
    this.typePrefix = (meta.typePrefix ?? meta.name).toUpperCase();
    for (const t of meta.types) this.types.set(t.name.toUpperCase(), t);
    for (const e of meta.entities) this.entities.set(e.name.toUpperCase(), new ResolvedEntity(e));
    for (const e of this.entities.values()) {
      for (const name of e.meta.supertypes ?? (e.meta.supertype ? [e.meta.supertype] : [])) {
        const parent = this.entity(name);
        if (!parent) continue;
        e.supertypes.push(parent);
        parent.subtypes.push(e);
      }
    }
    for (const e of this.entities.values()) this.resolveEntity(e);
    for (const t of meta.types) this.typeRules.set(t.name.toUpperCase(), this.collectTypeRules(t.name));
  }

  entity(name: string): ResolvedEntity | undefined {
    return this.entities.get(name.toUpperCase());
  }

  type(name: string): TypeMeta | undefined {
    return this.types.get(name.toUpperCase());
  }

  underlyingType(type: TypeRef | undefined): TypeRef | undefined {
    return underlyingType(this, type);
  }

  aggregateType(type: TypeRef | undefined): Extract<TypeRef, { k: 'aggregate' }> | undefined {
    const underlying = this.underlyingType(type);
    return underlying?.k === 'aggregate' ? underlying : undefined;
  }

  /** Canonical spelling of an entity or type name, as declared. */
  canonicalName(name: string): string | undefined {
    const upper = name.toUpperCase();
    return this.entities.get(upper)?.name ?? this.types.get(upper)?.name;
  }

  /** Entity and type names a value of `select` may carry, expanding nested selects and entity subtypes. */
  selectMembers(select: string): Set<string> {
    const key = select.toUpperCase();
    let leaves = this.selectLeaves.get(key);
    if (leaves) return leaves;
    leaves = new Set<string>();
    const visit = (name: string, seen: Set<string>) => {
      const upper = name.toUpperCase();
      if (seen.has(upper)) return;
      seen.add(upper);
      const t = this.types.get(upper);
      if (t?.kind === 'select') {
        for (const item of t.items) visit(item, seen);
        return;
      }
      const e = this.entities.get(upper);
      if (e) for (const d of e.descendants()) leaves!.add(d.upper);
      else leaves!.add(upper);
    };
    visit(select, new Set());
    this.selectLeaves.set(key, leaves);
    return leaves;
  }

  private collectTypeRules(name: string): ResolvedTypeRule[] {
    const out: ResolvedTypeRule[] = [];
    const seen = new Set<string>();
    let current: TypeMeta | undefined = this.type(name);
    while (current && !seen.has(current.name)) {
      seen.add(current.name);
      for (const rule of this.rules.type[current.name] ?? []) out.push({ declaredBy: current.name, rule });
      current = current.kind === 'defined' && current.underlying.k === 'named' ? this.type(current.underlying.name) : undefined;
    }
    return out;
  }

  private resolveEntity(e: ResolvedEntity): void {
    const chain: ResolvedEntity[] = [];
    const seen = new Set<string>();
    const visit = (level: ResolvedEntity) => {
      if (seen.has(level.upper)) return;
      seen.add(level.upper);
      for (const parent of level.supertypes) visit(parent);
      chain.push(level);
    };
    visit(e);
    e.chain = chain;
    // Origins identify physical roles. Each group keeps its own view of inherited names and aliases.
    const groups = new Map<string, Map<string, string>>();
    type Role = Exclude<AttributeSlot, { k: 'inverse' }> | { k: 'inverse'; inverse: InverseMeta & { declaredBy: string } };
    const roles = new Map<string, Role>();
    for (const level of chain) {
      e.ancestors.add(level.upper);
      const visible = new Map<string, string>();
      for (const parent of level.supertypes) {
        for (const [name, origin] of groups.get(parent.upper)!) visible.set(name, origin);
      }
      const originOf = (name: string, inherited?: string): string => {
        const target = level.meta.redeclares?.[name];
        if (target) {
          const [group, attribute] = target.toUpperCase().split('.');
          return groups.get(group)?.get(attribute) ?? target.toUpperCase();
        }
        // Older generated tables recorded the inherited name alone.
        return (inherited && visible.get(inherited.toUpperCase())) || `${level.upper}.${name.toUpperCase()}`;
      };
      for (const attr of level.meta.attributes) {
        const origin = originOf(attr.name);
        const attribute = { ...attr, declaredBy: level.name, derived: false };
        roles.set(origin, { k: 'explicit', index: e.attributes.length, attribute });
        visible.set(attr.name.toUpperCase(), origin);
        e.attributes.push(attribute);
      }
      for (const [previous, attr] of Object.entries(level.meta.retyped ?? {})) {
        const origin = originOf(attr.name, previous);
        const slot = roles.get(origin);
        if (slot?.k !== 'explicit') continue;
        Object.assign(slot.attribute, attr);
        visible.set(attr.name.toUpperCase(), origin);
      }
      for (const inv of level.meta.inverse ?? []) {
        const origin = originOf(inv.name, inv.name);
        roles.set(origin, { k: 'inverse', inverse: { ...inv, declaredBy: level.name } });
        visible.set(inv.name.toUpperCase(), origin);
      }
      const redeclared = level.meta.derivedRedeclarations ?? [];
      for (const name of [...(level.meta.derived ?? []), ...redeclared]) {
        const origin = originOf(name, redeclared.includes(name) ? name : undefined);
        const previous = roles.get(origin);
        if (previous?.k === 'explicit') previous.attribute.derived = true;
        roles.set(origin, { k: 'derived', fn: this.rules.derived[`${level.name}.${name}`], owner: level.name });
        visible.set(name.toUpperCase(), origin);
      }
      groups.set(level.upper, visible);
      for (const rule of this.rules.entity[level.name] ?? []) e.rules.push({ declaredBy: level.name, rule });
    }
    const visible = groups.get(e.upper)!;
    for (const [name, origin] of visible) e.slots.set(name, roles.get(origin)!);
    for (const [group, names] of groups) {
      for (const [name, origin] of names) {
        if (visible.get(name) !== origin) e.slots.set(`${group}.${name}`, roles.get(origin)!);
      }
    }
    for (const slot of roles.values()) if (slot.k === 'inverse') e.inverses.push(slot.inverse);
    e.typeofNames = chain.map((c) => `${this.typePrefix}.${c.upper}`);
  }
}
