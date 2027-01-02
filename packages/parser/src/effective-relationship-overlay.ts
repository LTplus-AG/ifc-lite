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

function parseStepRef(token: string): number | null {
  const match = /^#(\d+)$/.exec(token);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) ? id : null;
}

function refIds(value: unknown, allowList = false): number[] {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? [value] : [];
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const single = parseStepRef(trimmed);
    if (single !== null) return [single];
    if (!allowList || !trimmed.startsWith('(') || !trimmed.endsWith(')')) return [];
    const inner = trimmed.slice(1, -1).trim();
    if (inner === '') return [];
    const ids: number[] = [];
    for (const part of inner.split(',')) {
      const id = parseStepRef(part.trim());
      if (id === null) return [];
      ids.push(id);
    }
    return ids;
  }
  return Array.isArray(value) ? value.flatMap((item) => refIds(item)) : [];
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
  // positional edit to the same slot wins. Only a winning named edit on a list
  // slot may parse bracketed text `(#1,#2)` as refs; positional strings are
  // written quoted by the exporter.
  const namedSlots = new Set<number>();
  for (const [name] of named) {
    const index = names.indexOf(name);
    if (index >= 0) {
      attributes[index] = named.get(name);
      namedSlots.add(index);
    }
  }
  for (const [index, value] of positional) {
    attributes[index] = value;
    namedSlots.delete(index);
  }

  const plan = getRelationshipSlotPlan(effectiveType.toUpperCase(), store.schemaVersion);
  if (!plan) return null;
  const relatingIdx = 4 + plan.relating.index;
  const relatedIdx = 4 + plan.related.index;
  const relating = refIds(attributes[relatingIdx], plan.relating.isList && namedSlots.has(relatingIdx));
  const related = refIds(attributes[relatedIdx], plan.related.isList && namedSlots.has(relatedIdx));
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

const endpointIndexCache = new WeakMap<
  EffectiveRelationshipOverlay,
  Map<number, EffectiveRelationship[]>
>();

function getEndpointIndex(overlay: EffectiveRelationshipOverlay): Map<number, EffectiveRelationship[]> {
  const cached = endpointIndexCache.get(overlay);
  if (cached) return cached;
  const index = new Map<number, EffectiveRelationship[]>();
  for (const relation of overlay.relationships) {
    const seen = new Set<number>();
    for (const id of relation.relating) {
      if (seen.has(id)) continue;
      seen.add(id);
      let list = index.get(id);
      if (!list) {
        list = [];
        index.set(id, list);
      }
      list.push(relation);
    }
    for (const id of relation.related) {
      if (seen.has(id)) continue;
      seen.add(id);
      let list = index.get(id);
      if (!list) {
        list = [];
        index.set(id, list);
      }
      list.push(relation);
    }
  }
  endpointIndexCache.set(overlay, index);
  return index;
}

export function effectiveRelationshipEdges(
  overlay: EffectiveRelationshipOverlay,
  isDeleted: (expressId: number) => boolean,
  expressId: number,
  relationshipType?: string,
): Array<{ relationshipId: number; relationshipType: string; direction: 'forward' | 'inverse'; targetId: number }> {
  if (overlay.relationships.length === 0) return [];
  const incident = getEndpointIndex(overlay).get(expressId);
  if (!incident) return [];
  const upper = relationshipType?.toUpperCase();
  const out: Array<{ relationshipId: number; relationshipType: string; direction: 'forward' | 'inverse'; targetId: number }> = [];
  for (const relation of incident) {
    if (upper && relation.relationshipType.toUpperCase() !== upper) continue;
    if (relation.relating.includes(expressId)) {
      for (const targetId of relation.related) if (!isDeleted(targetId)) out.push({
        relationshipId: relation.relationshipId,
        relationshipType: relation.relationshipType,
        direction: 'forward',
        targetId,
      });
    }
    if (relation.related.includes(expressId)) {
      for (const targetId of relation.relating) if (!isDeleted(targetId)) out.push({
        relationshipId: relation.relationshipId,
        relationshipType: relation.relationshipType,
        direction: 'inverse',
        targetId,
      });
    }
  }
  return out;
}
