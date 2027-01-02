/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from './columnar-parser.js';
import { getAttributeNamesForSchema, normalizeIfcTypeName } from './ifc-schema.js';
import { getRelationshipSlotPlan } from './relationship-schema-slots.js';
import { createSchemaEntityNameSnapshot, type SchemaEntityNameSnapshot } from './schema-entity-name.js';
import { getSchemaRegistryForVersion } from './generated/schema-registry-by-version.js';
import { retypedAttributes } from './effective-entity-record.js';

export interface EffectiveRelationship {
  relationshipId: number;
  relationshipType: string;
  relating: readonly number[];
  related: readonly number[];
}

interface RelationshipEntityRecord {
  readonly expressId: number;
  readonly type: string;
  readonly attributes: readonly unknown[];
}

export interface RelationshipOverlayReader {
  createdEntities(): readonly RelationshipEntityRecord[];
  mutatedEntityIds(): Iterable<number>;
  namedAttributes(expressId: number): Iterable<readonly [string, unknown]>;
  positionalAttributes(expressId: number): Iterable<readonly [number, unknown]>;
  /** Effective class after a queued `setEntityType`, when present. */
  entityType?(expressId: number): string | undefined;
  isDeleted(expressId: number): boolean;
}

export interface EffectiveRelationshipOverlay {
  relationships: readonly EffectiveRelationship[];
  /** Parsed relationship rows whose base graph edges must be suppressed. */
  supersededSourceIds: ReadonlySet<number>;
}

function refIds(value: unknown): number[] {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? [value] : [];
  if (typeof value === 'string') {
    const match = /^#(\d+)$/.exec(value.trim());
    if (!match) return [];
    const id = Number(match[1]);
    return Number.isSafeInteger(id) ? [id] : [];
  }
  return Array.isArray(value) ? value.flatMap(refIds) : [];
}

export function resolveRelationshipRecord(
  store: IfcDataStore,
  entity: RelationshipEntityRecord,
  overlay: RelationshipOverlayReader,
  snapshot: SchemaEntityNameSnapshot,
): EffectiveRelationship | null {
  const effectiveType = overlay.entityType?.(entity.expressId) ?? entity.type;
  if (!effectiveType.toUpperCase().startsWith('IFCREL') || overlay.isDeleted(entity.expressId)) return null;
  const names = getAttributeNamesForSchema(effectiveType, store.schemaVersion, snapshot);
  if (names.length === 0) return null;
  const attributes = retypedAttributes(entity.type, entity.attributes, effectiveType, names, store.schemaVersion, snapshot);
  const named = new Map(overlay.namedAttributes(entity.expressId));
  const positional = new Map(overlay.positionalAttributes(entity.expressId));
  // Match both STEP export pipelines: named edits resolve first, then a
  // positional edit to the same slot wins. Querying a pending relationship
  // must describe the file that saving that pending overlay will produce.
  for (const [name] of named) {
    const index = names.indexOf(name);
    if (index >= 0) attributes[index] = named.get(name);
  }
  for (const [index, value] of positional) attributes[index] = value;

  const plan = getRelationshipSlotPlan(effectiveType.toUpperCase(), store.schemaVersion);
  if (!plan) return null;
  const relating = refIds(attributes[4 + plan.relating.index]);
  const related = refIds(attributes[4 + plan.related.index]);
  if (!relating.length || !related.length) return null;
  return {
    relationshipId: entity.expressId,
    relationshipType: normalizeIfcTypeName(effectiveType),
    relating,
    related,
  };
}

/** Resolve created and endpoint-mutated relationship records as one effective graph. */
export function resolveEffectiveRelationshipOverlay(
  store: IfcDataStore,
  overlay: RelationshipOverlayReader,
): EffectiveRelationshipOverlay {
  const snapshot = createSchemaEntityNameSnapshot(getSchemaRegistryForVersion(store.schemaVersion === 'IFC2X3' ? 'IFC2X3' : store.schemaVersion === 'IFC4X3' || store.schemaVersion === 'IFC5' ? 'IFC4X3' : 'IFC4'));
  const relationships: EffectiveRelationship[] = [];
  const supersededSourceIds = new Set<number>();
  const createdIds = new Set<number>();
  for (const entity of overlay.createdEntities()) {
    createdIds.add(entity.expressId);
    const relation = resolveRelationshipRecord(store, entity, overlay, snapshot);
    if (relation) relationships.push(relation);
  }
  for (const expressId of new Set(overlay.mutatedEntityIds())) {
    if (createdIds.has(expressId)) continue;
    const entity = store.getEntity(expressId);
    if (!entity) continue;
    const authoredRelationship = entity.type.toUpperCase().startsWith('IFCREL');
    const effectiveType = overlay.entityType?.(expressId) ?? entity.type;
    if (!authoredRelationship && !effectiveType.toUpperCase().startsWith('IFCREL')) continue;
    if (authoredRelationship) supersededSourceIds.add(expressId);
    const relation = resolveRelationshipRecord(store, entity, overlay, snapshot);
    if (relation) relationships.push(relation);
  }
  return { relationships, supersededSourceIds };
}

interface IndexedRelationEntry {
  readonly relationshipId: number;
  readonly relationshipType: string;
  readonly upperType: string;
  readonly direction: 'forward' | 'inverse';
  readonly targets: readonly number[];
}

interface OverlayEdgeIndex {
  readonly length: number;
  readonly byNode: Map<number, IndexedRelationEntry[]>;
  readonly byNodeAndType: Map<number, Map<string, IndexedRelationEntry[]>>;
}

const overlayEdgeIndexes = new WeakMap<readonly EffectiveRelationship[], OverlayEdgeIndex>();

function appendIndexedEntry(
  byNode: Map<number, IndexedRelationEntry[]>,
  byNodeAndType: Map<number, Map<string, IndexedRelationEntry[]>>,
  nodeId: number,
  entry: IndexedRelationEntry,
): void {
  let list = byNode.get(nodeId);
  if (!list) {
    list = [];
    byNode.set(nodeId, list);
  }
  list.push(entry);
  let byType = byNodeAndType.get(nodeId);
  if (!byType) {
    byType = new Map();
    byNodeAndType.set(nodeId, byType);
  }
  let typedList = byType.get(entry.upperType);
  if (!typedList) {
    typedList = [];
    byType.set(entry.upperType, typedList);
  }
  typedList.push(entry);
}

function indexUniqueEndpoints(
  endpoints: readonly number[],
  byNode: Map<number, IndexedRelationEntry[]>,
  byNodeAndType: Map<number, Map<string, IndexedRelationEntry[]>>,
  entry: IndexedRelationEntry,
): void {
  if (endpoints.length === 1) {
    appendIndexedEntry(byNode, byNodeAndType, endpoints[0]!, entry);
    return;
  }
  const seen = new Set<number>();
  for (const nodeId of endpoints) {
    if (seen.has(nodeId)) continue;
    seen.add(nodeId);
    appendIndexedEntry(byNode, byNodeAndType, nodeId, entry);
  }
}

function getOverlayEdgeIndex(relationships: readonly EffectiveRelationship[]): OverlayEdgeIndex {
  const existing = overlayEdgeIndexes.get(relationships);
  if (existing && existing.length === relationships.length) return existing;
  const byNode = new Map<number, IndexedRelationEntry[]>();
  const byNodeAndType = new Map<number, Map<string, IndexedRelationEntry[]>>();
  for (const relation of relationships) {
    const upperType = relation.relationshipType.toUpperCase();
    indexUniqueEndpoints(relation.relating, byNode, byNodeAndType, {
      relationshipId: relation.relationshipId,
      relationshipType: relation.relationshipType,
      upperType,
      direction: 'forward',
      targets: relation.related,
    });
    indexUniqueEndpoints(relation.related, byNode, byNodeAndType, {
      relationshipId: relation.relationshipId,
      relationshipType: relation.relationshipType,
      upperType,
      direction: 'inverse',
      targets: relation.relating,
    });
  }
  const built: OverlayEdgeIndex = { length: relationships.length, byNode, byNodeAndType };
  overlayEdgeIndexes.set(relationships, built);
  return built;
}

export function effectiveRelationshipEdges(
  overlay: EffectiveRelationshipOverlay,
  isDeleted: (expressId: number) => boolean,
  expressId: number,
  relationshipType?: string,
): Array<{ relationshipId: number; relationshipType: string; direction: 'forward' | 'inverse'; targetId: number }> {
  if (overlay.relationships.length === 0) return [];
  const index = getOverlayEdgeIndex(overlay.relationships);
  const entries = relationshipType
    ? index.byNodeAndType.get(expressId)?.get(relationshipType.toUpperCase())
    : index.byNode.get(expressId);
  if (!entries || entries.length === 0) return [];
  const out: Array<{ relationshipId: number; relationshipType: string; direction: 'forward' | 'inverse'; targetId: number }> = [];
  for (const entry of entries) {
    for (const targetId of entry.targets) {
      if (!isDeleted(targetId)) {
        out.push({
          relationshipId: entry.relationshipId,
          relationshipType: entry.relationshipType,
          direction: entry.direction,
          targetId,
        });
      }
    }
  }
  return out;
}
