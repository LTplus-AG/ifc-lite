/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The relationship members of the `extract*OnDemand` family: an element's
 * voids, fills, groups and path connections, and a group's members.
 */

import { RelationshipType, resolvedTypeName } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { extractExactRelationshipEdges, type EntityRelationships } from './exact-relationship-edges.js';

/**
 * Extract structural relationships for a single entity ON-DEMAND.
 * Finds openings (VoidsElement), fills (FillsElement), groups (AssignsToGroup),
 * and path connections (ConnectsPathElements).
 */
export function extractRelationshipsOnDemand(
    store: IfcDataStore,
    entityId: number
): EntityRelationships {
    const result: EntityRelationships = {
        voids: [],
        fills: [],
        groups: [],
        connections: [],
        relations: [],
    };

    if (!store.relationships) return result;
    result.relations = extractExactRelationshipEdges(store, entityId);

    const getEntityInfo = (id: number): { name?: string; type: string } => {
        // @raw-entity-enumeration-ok graph already selected this related id; source index supplies its STEP class only
        const ref = store.entityIndex.byId.get(id);
        // Canonical IfcPascalCase (e.g. "IfcZone") for display + case-sensitive
        // consumers; `ref.type` is the raw STEP token ("IFCZONE"). Groups now
        // live in the EntityTable so getTypeName resolves them too. (#1075)
        // IFCX stores ingest with an EMPTY entityIndex.byId (no STEP byte
        // spans exist), so when byId misses the EntityTable is the authority
        // for name/type instead of reporting Unknown (#1622 IFCX follow-up).
        const tableType = store.entities && resolvedTypeName(store.entities, id);
        if (!ref && !tableType) return { type: 'Unknown' };
        const name = store.entities?.getName(id);
        const type = tableType || ref?.type || 'Unknown';
        return { name: name || undefined, type };
    };

    // VoidsElement: openings that void this element
    const voidsIds = store.relationships.getRelated(entityId, RelationshipType.VoidsElement, 'forward');
    for (const id of voidsIds) {
        const info = getEntityInfo(id);
        result.voids.push({ id, ...info });
    }

    // FillsElement: this element fills an opening
    const fillsIds = store.relationships.getRelated(entityId, RelationshipType.FillsElement, 'inverse');
    for (const id of fillsIds) {
        const info = getEntityInfo(id);
        result.fills.push({ id, ...info });
    }

    // AssignsToGroup: groups (IfcZone / IfcGroup / IfcSystem) this element belongs to
    const groupIds = store.relationships.getRelated(entityId, RelationshipType.AssignsToGroup, 'inverse');
    for (const id of groupIds) {
        const info = getEntityInfo(id);
        result.groups.push({ id, ...info });
    }

    // ConnectsPathElements: connected walls
    const connectedIds = store.relationships.getRelated(entityId, RelationshipType.ConnectsPathElements, 'forward');
    const connectedInverseIds = store.relationships.getRelated(entityId, RelationshipType.ConnectsPathElements, 'inverse');
    const allConnected = new Set([...connectedIds, ...connectedInverseIds]);
    allConnected.delete(entityId);
    for (const id of allConnected) {
        const info = getEntityInfo(id);
        result.connections.push({ id, ...info });
    }

    return result;
}

/** A member object of an IfcZone / IfcGroup (the RelatedObjects of its
 *  IfcRelAssignsToGroup). */
export interface GroupMember {
    id: number;
    name?: string;
    type: string;
}

/**
 * Enumerate the member objects of a group/zone ON-DEMAND — the inverse of the
 * `groups` field in {@link extractRelationshipsOnDemand}. Resolves the
 * RelatedObjects of the group's IfcRelAssignsToGroup (forward direction:
 * group → members). For an IfcZone this returns the IfcSpace / IfcSpatialZone
 * members so the UI can select/isolate everything in a dwelling, house number,
 * fire compartment, etc. (#1075).
 */
export function extractGroupMembersOnDemand(
    store: IfcDataStore,
    groupId: number
): GroupMember[] {
    if (!store.relationships) return [];
    const memberIds = store.relationships.getRelated(groupId, RelationshipType.AssignsToGroup, 'forward');
    const members: GroupMember[] = [];
    for (const id of memberIds) {
        // @raw-entity-enumeration-ok graph already selected this group member id; source index supplies its STEP class only
        const ref = store.entityIndex.byId.get(id);
        // Canonical IfcPascalCase (e.g. "IfcSpace") — `ref.type` is the raw STEP
        // token ("IFCSPACE"), which would break case-sensitive class checks in
        // consumers (member-isolation toggles, lens zone matching). (#1075)
        const tableType = store.entities && resolvedTypeName(store.entities, id);
        // IFCX stores ingest with an EMPTY entityIndex.byId (no STEP byte spans
        // exist), so existence rides the EntityTable there: keep a member when
        // EITHER source knows the id. STEP stores keep byId as the primary gate
        // and resolve identically to before (#1622 IFCX follow-up).
        if (!ref && !tableType) continue;
        const name = store.entities?.getName(id);
        const type = tableType || ref?.type || 'Unknown';
        members.push({ id, name: name || undefined, type });
    }
    return members;
}
