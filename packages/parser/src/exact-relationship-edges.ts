/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { exactTypeName, RelationshipType, relationshipTypeName, resolvedTypeName } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { normalizeIfcTypeName } from './ifc-schema.js';

/** One exact-class edge touching an entity (#4205). */
export interface ExactRelationshipEdge {
    relationshipId: number;
    relationshipType: string;
    direction: 'forward' | 'inverse';
    entity: { id: number; name?: string; type: string };
}

/** Structured relationship information for one entity. */
export interface EntityRelationships {
    voids: Array<{ id: number; name?: string; type: string }>;
    fills: Array<{ id: number; name?: string; type: string }>;
    groups: Array<{ id: number; name?: string; type: string }>;
    connections: Array<{ id: number; name?: string; type: string }>;
    /** Optional for consumers/backends compiled against the pre-#4205 shape. */
    relations?: ExactRelationshipEdge[];
}

/**
 * Every graph edge of `entityId` in one direction, with the exact IfcRel*
 * STEP class. Compatibility aliases such as IfcRelNests occupy two enum
 * buckets, so the result is deduplicated by relationship record and target.
 */
function* exactEdges(
    store: IfcDataStore,
    entityId: number,
    direction: 'forward' | 'inverse',
): Generator<{ relationshipId: number; relationshipType: string; target: number }> {
    const edges = direction === 'forward' ? store.relationships.forward : store.relationships.inverse;
    const touchingEdges = edges.getEdges(entityId);
    // Compatibility pairs occupy both a broad traversal bucket and an
    // exact bucket. Reserve each broad record represented by an exact
    // bucket before deduplicating by record id. This also covers server
    // payloads whose entity table omits the IfcRel* row, where the graph
    // buckets are the only source of the exact class.
    const aliasRecords = new Map<string, number>();
    for (const edge of touchingEdges) {
        const primaryType = edge.type === RelationshipType.Nests
            ? RelationshipType.Aggregates
            : edge.type === RelationshipType.AssignsToGroupByFactor
                ? RelationshipType.AssignsToGroup
                : undefined;
        if (primaryType === undefined) continue;
        for (const relationshipId of [edge.relationshipId, ...(edge.shadowedRelationshipIds ?? [])]) {
            const key = `${edge.target}:${primaryType}:${relationshipId}`;
            aliasRecords.set(key, (aliasRecords.get(key) ?? 0) + 1);
        }
    }
    const seen = new Set<string>();
    for (const edge of touchingEdges) {
        for (const relationshipId of [edge.relationshipId, ...(edge.shadowedRelationshipIds ?? [])]) {
            const aliasKey = `${edge.target}:${edge.type}:${relationshipId}`;
            const aliasesRemaining = aliasRecords.get(aliasKey) ?? 0;
            if (aliasesRemaining > 0) {
                aliasRecords.set(aliasKey, aliasesRemaining - 1);
                continue;
            }
            if (relationshipId !== 0) {
                const key = `${relationshipId}:${edge.target}`;
                if (seen.has(key)) continue;
                seen.add(key);
            }
            // IFCX numbers implicit relationships independently of entities.
            // A matching entity id belongs to an unrelated record (#14267).
            const declaredType = store.schemaVersion === 'IFC5'
                ? undefined
                : resolvedTypeName(store.entities, relationshipId);
            yield {
                relationshipId,
                relationshipType: declaredType ?? relationshipTypeName(edge.type),
                target: edge.target,
            };
        }
    }
}

/** Return every graph edge touching `entityId`, preserving the exact IfcRel* STEP class. */
export function extractExactRelationshipEdges(
    store: IfcDataStore,
    entityId: number,
): ExactRelationshipEdge[] {
    const entityInfo = (id: number): ExactRelationshipEdge['entity'] => {
        // @raw-entity-enumeration-ok graph edge already chose this target; the source index only supplies its exact STEP class fallback
        const ref = store.entityIndex.byId.get(id);
        const exactType = exactTypeName(store.entities, id);
        const type = (exactType !== 'Unknown' ? exactType : undefined)
            ?? resolvedTypeName(store.entities, id)
            ?? (ref ? normalizeIfcTypeName(ref.type) : undefined)
            ?? 'Unknown';
        const name = store.entities.getName(id);
        return { id, name: name || undefined, type };
    };
    const result: ExactRelationshipEdge[] = [];
    for (const direction of ['forward', 'inverse'] as const) {
        for (const { relationshipId, relationshipType, target } of exactEdges(store, entityId, direction)) {
            result.push({ relationshipId, relationshipType, direction, entity: entityInfo(target) });
        }
    }
    return result;
}

/** Return unique opposite-end ids for one exact EXPRESS relationship class. */
export function extractExactRelatedIds(
    store: IfcDataStore,
    entityId: number,
    relationshipType: string,
    direction: 'forward' | 'inverse',
    isDeletedRelationship: (relationshipId: number) => boolean = () => false,
): number[] {
    const result = new Set<number>();
    for (const edge of exactEdges(store, entityId, direction)) {
        if (edge.relationshipType === relationshipType && !isDeletedRelationship(edge.relationshipId)) result.add(edge.target);
    }
    return [...result];
}
