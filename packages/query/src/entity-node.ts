/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Entity node for graph traversal
 */

import type { IfcStoreBase as IfcDataStore, IfcEntity, IfcAttributeValue, PropertySet, QuantitySet, PropertyValue } from '@ifc-lite/data';
import { getRawNamedAttributes, extractRootAttributesFromEntity } from '@ifc-lite/parser';
import { resolveEntityTypeName } from './resolve-type-name.js';
import { RelationshipType } from '@ifc-lite/data';

function coerceRaw(raw: IfcAttributeValue): string | number | boolean | null {
  if (typeof raw === 'string') {
    if (raw === '.U.' || raw === '.X.') return null;
    if (raw === '.T.') return true;
    if (raw === '.F.') return false;
    return raw.startsWith('.') && raw.endsWith('.') ? raw.slice(1, -1) : raw;
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') return raw;
  // A typed value is `[keyword, value]`. Two strings are one only under an IFC keyword, otherwise a list.
  if (Array.isArray(raw) && raw.length === 2 && typeof raw[0] === 'string'
    && (typeof raw[1] !== 'string' || /^IFC[A-Z0-9_]+$/i.test(raw[0]))) {
    const tag = raw[0].toUpperCase();
    const inner = raw[1];
    if (tag.includes('BOOLEAN')) return inner === '.T.' || inner === true;
    if (tag.includes('LOGICAL')) {
      if (inner === '.U.' || inner === '.X.') return null;
      return inner === '.T.' || inner === true;
    }
    if (typeof inner === 'number' || typeof inner === 'boolean') return inner;
    if (typeof inner === 'string' && inner) {
      return inner.startsWith('.') && inner.endsWith('.') ? inner.slice(1, -1) : inner;
    }
  }
  return null;
}

function extractAllEntityAttributesFromEntity(
  entity: IfcEntity,
  schemaVersion?: IfcDataStore['schemaVersion'],
): Array<{ name: string; value: string | number | boolean }> {
  const result: Array<{ name: string; value: string | number | boolean }> = [];
  const registeredVersion = schemaVersion === 'IFC5' ? undefined : schemaVersion;
  for (const { name, raw } of getRawNamedAttributes(entity, registeredVersion)) {
    const value = coerceRaw(raw);
    if (value !== null) result.push({ name, value });
  }
  return result;
}

export class EntityNode {
  private store: IfcDataStore;
  readonly expressId: number;
  private _cachedAttributes: { globalId: string; name: string; description: string; objectType: string; tag: string } | null = null;

  constructor(store: IfcDataStore, expressId: number) {
    this.store = store;
    this.expressId = expressId;
  }

  /**
   * Get on-demand extracted attributes (cached for performance)
   * Only extracts if stored values are empty and source buffer is available
   */
  private getOnDemandAttributes(): { globalId: string; name: string; description: string; objectType: string; tag: string } {
    if (this._cachedAttributes) return this._cachedAttributes;
    const entity = this.store.getEntity(this.expressId);
    // Map by schema attribute name, not fixed index: `attrs[7]` is Tag only for
    // IfcElement — for an IfcSite it is LongName, and for an IfcMaterial
    // `attrs[0]` is Name rather than GlobalId. See extractRootAttributesFromEntity.
    const result = entity
      ? extractRootAttributesFromEntity(entity)
      : { globalId: '', name: '', description: '', objectType: '', tag: '' };
    this._cachedAttributes = result;
    return result;
  }

  get globalId(): string {
    // Try stored value first (fast path for spatial entities)
    const stored = this.store.entities.getGlobalId(this.expressId);
    if (stored) return stored;
    // Fall back to on-demand extraction for other entities
    return this.getOnDemandAttributes().globalId;
  }

  get name(): string {
    // Try stored value first (fast path for spatial entities)
    const stored = this.store.entities.getName(this.expressId);
    if (stored) return stored;
    // Fall back to on-demand extraction for other entities
    return this.getOnDemandAttributes().name;
  }

  get description(): string {
    // Try stored value first
    const stored = this.store.entities.getDescription(this.expressId);
    if (stored) return stored;
    // Fall back to on-demand extraction
    return this.getOnDemandAttributes().description;
  }

  get objectType(): string {
    // Try stored value first
    const stored = this.store.entities.getObjectType(this.expressId);
    if (stored) return stored;
    // Fall back to on-demand extraction
    return this.getOnDemandAttributes().objectType;
  }

  get tag(): string {
    // Tag is only stored on-demand (not in entity table)
    return this.getOnDemandAttributes().tag;
  }

  /**
   * Get all named string/enum attributes for this entity.
   * Uses the IFC schema to determine attribute names per entity type.
   * Skips GlobalId (shown separately), OwnerHistory, and geometry references.
   */
  allAttributes(): Array<{ name: string; value: string | number | boolean }> {
    const entity = this.store.getEntity(this.expressId);
    if (entity) {
      return extractAllEntityAttributesFromEntity(entity, this.store.schemaVersion);
    }

    // Fallback: return individually known attributes
    const attrs: Array<{ name: string; value: string | number | boolean }> = [];
    if (this.name) attrs.push({ name: 'Name', value: this.name });
    if (this.description) attrs.push({ name: 'Description', value: this.description });
    if (this.objectType) attrs.push({ name: 'ObjectType', value: this.objectType });
    if (this.tag) attrs.push({ name: 'Tag', value: this.tag });
    return attrs;
  }

  get type(): string {
    return resolveEntityTypeName(this.store, this.expressId);
  }


  // Spatial containment
  contains(): EntityNode[] {
    return this.getRelated(RelationshipType.ContainsElements, 'forward');
  }
  
  containedIn(): EntityNode | null {
    const candidates = this.store.relationships.getRelated(this.expressId, RelationshipType.ContainsElements, 'inverse');
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return new EntityNode(this.store, candidates[0]);
    // #4314: more than one candidate - a malformed file naming this element
    // in more than one IfcRelContainedInSpatialStructure edge (#4311).
    // First-declared still wins, but only among containers that are actually
    // reachable from IfcProject: a container with no IfcRelAggregates edge
    // back to the project is a node `SpatialHierarchyBuilder.buildNode`
    // never visits, so `elementToStorey` never lets it win a tie either
    // (#4310) - returning it here is a dangling answer no caller can walk
    // anywhere from, and one `elementToStorey` disagrees with.
    //
    // The set is not recomputed here: `SpatialHierarchyBuilder.build()`
    // already runs `computeReachableSpatialNodes` once per parse and
    // publishes the result on the hierarchy, and this reads THAT set - the
    // one `elementToStorey`'s own tie-break was resolved against - so the
    // two answers cannot drift apart. A store with no spatial hierarchy has
    // no reachability information (and no `elementToStorey` to disagree
    // with), and one where no candidate is reachable has no better answer;
    // both fall back to the first-declared candidate, so this never turns a
    // present answer into null.
    const reachable = this.store.spatialHierarchy?.reachableSpatialNodes;
    const id = reachable ? candidates.find(candidate => reachable.has(candidate)) : undefined;
    return new EntityNode(this.store, id ?? candidates[0]);
  }

  /**
   * True when this element has more than one direct
   * `IfcRelContainedInSpatialStructure` edge, i.e. `containedIn()`'s answer
   * (first-declared wins) was a tie-break rather than the only candidate the
   * source file declared (#4311). Duplicate edges naming the SAME structure
   * collapse to one before either method ever sees them (relationship-graph
   * dedupe), so this only fires on genuinely different candidates.
   */
  containedInAmbiguous(): boolean {
    return this.store.relationships.getRelated(this.expressId, RelationshipType.ContainsElements, 'inverse').length > 1;
  }

  // Aggregation
  decomposes(): EntityNode[] {
    return this.getRelated(RelationshipType.Aggregates, 'forward');
  }
  
  decomposedBy(): EntityNode | null {
    return this.firstInverse(RelationshipType.Aggregates);
  }
  
  // Types
  /**
   * The type object defining this occurrence.
   *
   * `IfcRelDefinesByType` has the type as its relating object, and the parser
   * stores edges relating -> related, so the type is the source and each
   * occurrence the target. Reaching the type from an occurrence is therefore
   * an inverse traversal — matching the element -> type lookups in
   * `on-demand-extractors.ts`.
   */
  definingType(): EntityNode | null {
    return this.firstInverse(RelationshipType.DefinesByType);
  }
  
  /** The occurrences defined by this type — forward, from the type source. */
  instances(): EntityNode[] {
    return this.getRelated(RelationshipType.DefinesByType, 'forward');
  }
  
  // Openings
  voids(): EntityNode[] {
    return this.getRelated(RelationshipType.VoidsElement, 'forward');
  }
  
  /**
   * The elements filling this opening (doors, windows).
   *
   * `IfcRelFillsElement` is (RelatingOpeningElement, RelatedBuildingElement),
   * so the opening is the relating object and the filler the related one —
   * reaching the filler from the opening is a forward traversal, the same
   * orientation `voids()` uses to reach the opening from its host.
   */
  filledBy(): EntityNode[] {
    return this.getRelated(RelationshipType.FillsElement, 'forward');
  }

  // Multi-hop traversal
  traverse(relType: RelationshipType, depth: number, direction: 'forward' | 'inverse' = 'forward'): EntityNode[] {
    // Track the minimum depth at which each node was reached so a node first
    // discovered via a longer path is re-expanded when later found shallower.
    // Without this, descendants within `depth` along the shorter route are missed.
    const bestDepth = new Map<number, number>();
    const result: EntityNode[] = [];

    const visit = (nodeId: number, currentDepth: number) => {
      if (currentDepth > depth) return;
      const prev = bestDepth.get(nodeId);
      if (prev !== undefined && prev <= currentDepth) return;
      const firstVisit = prev === undefined;
      bestDepth.set(nodeId, currentDepth);
      // Guard so each node is added to the result only once, even when re-expanded.
      if (firstVisit && nodeId !== this.expressId) {
        result.push(new EntityNode(this.store, nodeId));
      }

      const edges = direction === 'forward'
        ? this.store.relationships.forward.getEdges(nodeId, relType)
        : this.store.relationships.inverse.getEdges(nodeId, relType);
      for (const edge of edges) {
        visit(edge.target, currentDepth + 1);
      }
    };

    visit(this.expressId, 0);
    return result;
  }

  // Spatial shortcuts
  building(): EntityNode | null {
    let current: EntityNode | null = this;
    const visited = new Set<number>();
    
    while (current && !visited.has(current.expressId)) {
      visited.add(current.expressId);
      if (current.type === 'IfcBuilding') return current;
      current = current.containedIn() ?? current.decomposedBy();
    }
    return null;
  }
  
  storey(): EntityNode | null {
    let current: EntityNode | null = this;
    const visited = new Set<number>();
    
    while (current && !visited.has(current.expressId)) {
      visited.add(current.expressId);
      if (current.type === 'IfcBuildingStorey') return current;
      current = current.containedIn() ?? current.decomposedBy();
    }
    return null;
  }

  // Data access - delegates to IfcDataStore interface methods
  properties(): PropertySet[] {
    return this.store.getProperties(this.expressId);
  }

  property(psetName: string, propName: string): PropertyValue | null {
    // Two distinct IfcPropertySet entities sharing the same Name is a
    // legitimate model shape, and the on-demand extraction path returns one
    // array entry per underlying set rather than merging them. `.find()`
    // would stop at the first same-named set and miss a property that only
    // lives on a later one with that name (the same defect fixed in
    // `PropertyTable.getProperty`, #2907) — so every same-named set is
    // checked here instead.
    for (const pset of this.store.getProperties(this.expressId)) {
      if (pset.name !== psetName) continue;
      const prop = pset.properties.find(p => p.name === propName);
      if (prop) return prop.value;
    }
    return null;
  }

  quantities(): QuantitySet[] {
    return this.store.getQuantities(this.expressId);
  }

  quantity(qsetName: string, quantityName: string): number | null {
    // Mirrors property() above: check every same-named quantity set rather
    // than stopping at the first one.
    for (const qset of this.store.getQuantities(this.expressId)) {
      if (qset.name !== qsetName) continue;
      const quantity = qset.quantities.find(q => q.name === quantityName);
      if (quantity) return quantity.value;
    }
    return null;
  }

  private firstInverse(relType: RelationshipType): EntityNode | null {
    const ids = this.store.relationships.getRelated(this.expressId, relType, 'inverse');
    return ids.length ? new EntityNode(this.store, ids[0]) : null;
  }

  private getRelated(relType: RelationshipType, direction: 'forward' | 'inverse'): EntityNode[] {
    const targets = this.store.relationships.getRelated(this.expressId, relType, direction);
    return targets.map((id: number) => new EntityNode(this.store, id));
  }
}
