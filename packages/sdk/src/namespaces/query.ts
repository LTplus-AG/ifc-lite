/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IfcTypeEnum, IfcTypeEnumFromString, isSpatialStructureType } from '@ifc-lite/data';
import { selectorToQueryDescriptor } from '@ifc-lite/query';
import { SpatialReachResolver } from './query-spatial-reach.js';
import type {
  BimBackend,
  EntityRef,
  EntityData,
  EntityAttributeData,
  PropertySetData,
  QuantitySetData,
  ClassificationData,
  MaterialData,
  TypePropertiesData,
  DocumentData,
  EntityRelationshipsData,
  QueryDescriptor,
  QueryFilter,
  ComparisonOp,
} from '../types.js';

const QUERY_DECOMPOSITION_SYMBOL = Symbol.for('ifc-lite.query.decompositionRelated');
const QUERY_READ_SCOPE_SYMBOL = Symbol.for('ifc-lite.query.readScope');

/**
 * Chainable query builder — collects filters, executes on terminal call.
 *
 * Usage:
 *   bim.query().byType('IfcWall').where('Pset_WallCommon', 'IsExternal', '=', true).toArray()
 */
export class QueryBuilder {
  private descriptor: QueryDescriptor = {};
  private backend: Pick<BimBackend, 'query'>;

  constructor(backend: Pick<BimBackend, 'query'>);
  constructor(backend: BimBackend);
  constructor(backend: Pick<BimBackend, 'query'>) {
    this.backend = backend;
  }

  /** Scope query to a specific model */
  model(modelId: string): this {
    this.descriptor.modelId = modelId;
    return this;
  }

  /** Filter by IFC class type(s) */
  byType(...types: string[]): this {
    this.descriptor.types = [...(this.descriptor.types ?? []), ...types];
    return this;
  }

  /**
   * Filter by IfcOpenShell-style selector text — `IfcWall, Pset_WallCommon.
   * FireRating=2HR`, `Qto_WallBaseQuantities.NetVolume>1`, etc. Parses via
   * `@ifc-lite/query`'s `parseSelector` and translates the AST to this
   * builder's own `byType`/`where` shape (`selectorToQueryDescriptor` — see
   * its doc comment for the exact lossless subset), so `.select()` cannot
   * read a selector string differently than the CLI's `--select` flag or the
   * MCP `query_entities` tool's `selector` param, which both call this same
   * method rather than re-parsing.
   *
   * Appends into the same lists `.byType()`/`.where()` already append to, in
   * either order — a selector's classes join `descriptor.types` (OR'd
   * together by `entities()`, exactly like two `.byType()` calls: `.byType
   * ('IfcDoor').select('IfcWall')` matches doors OR walls, not their
   * intersection). The base class names remain unexpanded until execution,
   * when each backend expands them against each model's own schema. Property
   * comparisons join `descriptor.filters` (AND'd together, exactly like two
   * `.where()` calls).
   *
   * Throws `SelectorUnsupportedError` (re-exported from this package) for
   * any construct with no lossless target in `QueryDescriptor` — a regex
   * pset/property name, `!*=`, `!` class negation, `+` group unions,
   * `parent=`, `query:`, an entity-attribute comparison, `material=`,
   * `classification=`, `location=` — rather than silently running a partial
   * or empty filter (the #4091 defect class). Also throws on a selector that
   * fails to parse.
   */
  select(text: string): this {
    const { types, filters } = selectorToQueryDescriptor(text);
    if (types.length > 0) this.descriptor.types = [...(this.descriptor.types ?? []), ...types];
    if (filters.length > 0) {
      this.descriptor.filters = [...(this.descriptor.filters ?? []), ...(filters as QueryFilter[])];
    }
    return this;
  }

  /** Filter by property value */
  where(psetName: string, propName: string, operator?: ComparisonOp, value?: string | number | boolean): this {
    const filter: QueryFilter = {
      psetName,
      propName,
      operator: operator ?? 'exists',
      value,
    };
    this.descriptor.filters = [...(this.descriptor.filters ?? []), filter];
    return this;
  }

  /** Limit result count */
  limit(n: number): this {
    this.descriptor.limit = n;
    return this;
  }

  /** Skip first n results */
  offset(n: number): this {
    this.descriptor.offset = n;
    return this;
  }

  // ── Terminal operations ────────────────────────────────────

  /** Execute and return EntityData array */
  toArray(): EntityData[] {
    return this.backend.query.entities(this.descriptor);
  }

  /** Execute and return first match or null */
  first(): EntityData | null {
    const result = this.backend.query.entities({ ...this.descriptor, limit: 1 });
    return result[0] ?? null;
  }

  /** Execute and return count */
  count(): number {
    return this.backend.query.entities(this.descriptor).length;
  }

  /** Execute and return just EntityRef[] (no property data) */
  refs(): EntityRef[] {
    return this.backend.query.entities(this.descriptor).map(e => e.ref);
  }
}

/**
 * Everything of `bim.query` but the two readers that take name patterns: those
 * need `@ifc-lite/lists`, which a read-only command should not have to load.
 */
export class QueryReader {
  private readonly spatialReach: SpatialReachResolver;

  constructor(protected readonly backend: Pick<BimBackend, 'query'>) {
    this.spatialReach = new SpatialReachResolver(
      backend.query,
      (ref) => this.decompositionRefs(ref, 'inverse'),
    );
  }

  /** Start a new query chain */
  create(): QueryBuilder {
    return new QueryBuilder(this.backend);
  }

  /**
   * Entities matching the host's active advanced filter, or `null` when no
   * filter is active. Use for "export only the current filtered view" flows.
   */
  matchingActiveFilter(): EntityData[] | null {
    return this.backend.query.entitiesMatchingActiveFilter();
  }

  /** Get a single entity by ref */
  entity(ref: EntityRef): EntityData | null {
    return this.backend.query.entityData(ref);
  }

  /** Get all property sets for an entity */
  attributes(ref: EntityRef): EntityAttributeData[] {
    return this.backend.query.attributes(ref);
  }

  /** Get all property sets for an entity */
  properties(ref: EntityRef): PropertySetData[] {
    return this.backend.query.properties(ref);
  }

  /** Get all quantity sets for an entity */
  quantities(ref: EntityRef): QuantitySetData[] {
    return this.backend.query.quantities(ref);
  }

  /** Get all classifications for an entity */
  classifications(ref: EntityRef): ClassificationData[] {
    return this.backend.query.classifications(ref);
  }

  /** Get material assignment for an entity */
  materials(ref: EntityRef): MaterialData | null {
    return this.backend.query.materials(ref);
  }

  /** Get type-level property sets for an entity */
  typeProperties(ref: EntityRef): TypePropertiesData | null {
    return this.backend.query.typeProperties(ref);
  }

  /** Get linked documents for an entity */
  documents(ref: EntityRef): DocumentData[] {
    return this.backend.query.documents(ref);
  }

  /** Get structural relationship summary for an entity */
  relationships(ref: EntityRef): EntityRelationshipsData {
    return this.backend.query.relationships(ref);
  }

  /** Get related entities by IFC relationship type */
  related(ref: EntityRef, relType: string, direction: 'forward' | 'inverse'): EntityData[] {
    return this.withReadScope(() => {
      const refs = this.backend.query.related(ref, relType, direction);
      const result: EntityData[] = [];
      for (const r of refs) {
        const data = this.backend.query.entityData(r);
        if (data) result.push(data);
      }
      return result;
    });
  }

  private withReadScope<T>(fn: () => T): T {
    const scope: unknown = Reflect.get(this.backend.query, QUERY_READ_SCOPE_SYMBOL);
    return typeof scope === 'function' ? (scope as <R>(run: () => R) => R)(fn) : fn();
  }

  private decompositionRefs(ref: EntityRef, direction: 'forward' | 'inverse'): EntityRef[] {
    const combined: unknown = Reflect.get(this.backend.query, QUERY_DECOMPOSITION_SYMBOL);
    if (typeof combined === 'function') {
      return combined(ref, direction) as EntityRef[];
    }
    const agg = this.backend.query.related(ref, 'IfcRelAggregates', direction);
    const nests = this.backend.query.related(ref, 'IfcRelNests', direction);
    if (agg.length > 0 && nests.length > 0 && typeof this.backend.query.relationships === 'function') {
      const relations = this.backend.query.relationships(ref).relations;
      if (relations && relations.length > 0) {
        const byKey = new Map<string, EntityRef>();
        for (const item of [...agg, ...nests]) {
          const key = `${item.modelId}:${item.expressId}`;
          if (!byKey.has(key)) byKey.set(key, item);
        }
        const ordered: EntityRef[] = [];
        const seen = new Set<string>();
        for (const edge of relations) {
          if (edge.direction !== direction) continue;
          if (edge.relationshipType !== 'IfcRelAggregates' && edge.relationshipType !== 'IfcRelNests') continue;
          const key = `${ref.modelId}:${edge.entity.id}`;
          const matched = byKey.get(key);
          if (!matched || seen.has(key)) continue;
          seen.add(key);
          ordered.push(matched);
        }
        for (const [key, item] of byKey) {
          if (!seen.has(key)) ordered.push(item);
        }
        return ordered;
      }
    }
    const result: EntityRef[] = [];
    const seen = new Set<string>();
    for (const related of [...agg, ...nests]) {
      const key = `${related.modelId}:${related.expressId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(related);
    }
    return result;
  }

  /** IfcRelContainedInSpatialStructure (inverse) — what spatial element contains this entity */
  containedIn(ref: EntityRef): EntityData | null {
    return this.withReadScope(() => {
      const refs = this.backend.query.related(ref, 'IfcRelContainedInSpatialStructure', 'inverse');
      return this.spatialReach.pickPreferredRef(ref, refs, 'containedIn');
    });
  }

  /** IfcRelContainedInSpatialStructure (forward) — elements contained in this spatial element */
  contains(ref: EntityRef): EntityData[] {
    return this.related(ref, 'IfcRelContainedInSpatialStructure', 'forward');
  }

  /** IfcRelAggregates / IfcRelNests (inverse) — the whole that this entity is a part of */
  decomposedBy(ref: EntityRef): EntityData | null {
    return this.withReadScope(() => {
      const refs = this.decompositionRefs(ref, 'inverse');
      return this.spatialReach.pickPreferredRef(ref, refs, 'decomposedBy');
    });
  }

  /** IfcRelAggregates / IfcRelNests (forward) — parts of this entity */
  decomposes(ref: EntityRef): EntityData[] {
    return this.withReadScope(() => {
      const result: EntityData[] = [];
      for (const related of this.decompositionRefs(ref, 'forward')) {
        const data = this.backend.query.entityData(related);
        if (data) result.push(data);
      }
      return result;
    });
  }

  /** Canonical upward parent: spatial structures follow decomposition before containment (`spatial-hierarchy-canonical-parent.ts`); `IfcProject` is terminal. */
  private parentOf(entity: EntityData): EntityData | null {
    const typeEnum = IfcTypeEnumFromString(entity.type);
    if (typeEnum === IfcTypeEnum.IfcProject) return null;
    if (isSpatialStructureType(typeEnum)) {
      return this.decomposedBy(entity.ref) ?? this.containedIn(entity.ref);
    }
    return this.containedIn(entity.ref) ?? this.decomposedBy(entity.ref);
  }

  /** Navigate up to the building storey */
  storey(ref: EntityRef): EntityData | null {
    return this.withReadScope(() => {
      let current = this.entity(ref);
      const visited = new Set<string>();
      while (current) {
        const key = `${current.ref.modelId}:${current.ref.expressId}`;
        if (visited.has(key)) break;
        visited.add(key);
        if (current.type === 'IfcBuildingStorey') return current;
        current = this.parentOf(current);
      }
      return null;
    });
  }

  /** Walk the spatial/aggregation chain from an entity up to the root */
  path(ref: EntityRef): EntityData[] {
    return this.withReadScope(() => {
      const result: EntityData[] = [];
      let current = this.entity(ref);
      const visited = new Set<string>();
      while (current) {
        const key = `${current.ref.modelId}:${current.ref.expressId}`;
        if (visited.has(key)) break;
        visited.add(key);
        result.push(current);
        current = this.parentOf(current);
      }
      return result.reverse();
    });
  }

  /** Get all storeys across the current model scope */
  storeys(): EntityData[] {
    return this.create().byType('IfcBuildingStorey').toArray();
  }
}
