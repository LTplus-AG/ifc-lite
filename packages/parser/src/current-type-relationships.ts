/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which type an element has, and which definitions a type has, in the current
 * model, without reading every typing relationship from the source (#9192).
 * Parser stores with native edit views use incident edges and worker coverage
 * directly (#9947). The inventory below preserves partial/legacy providers.
 *
 * The parsed graph already says which relationship names which element, and
 * reading all of them from block-compressed source cost seconds on the first
 * selection of a large model. So a relationship is read in only two cases:
 *
 *   - the graph cannot vouch for it: an edit touched it, the session created
 *     it, the parser recorded no edge for it (a record the byte reader could
 *     not use, or a store whose graph is not complete yet: the early store, which
 *     refuses as still loading past LOADING_ROW_LIMIT rows), or it is a
 *     definition set naming something other than a definition (see
 *     readGraphFacts). These are read once per revision, so they keep refusing
 *     for the whole model as they always did;
 *   - a lookup needs it: it names the element or type being asked about.
 *
 * The byte reader records edges for a relationship only when its related list
 * and relating value read cleanly, so the edges a relationship has are every
 * reference it holds in those two attributes. A record it would misread (a
 * nested or typed value in the list, say) gets no edges at all and is read up
 * front (#9192).
 *
 * One more case is read only when it decides the answer: a definition relationship the graph
 * over-counts because an edit removed a definition it names (or the view cannot list deletions)
 * is read when that upper bound would cross the reference budget, so the budget stays exact.
 *
 * A source-free store has nothing to read and no relationship the graph can
 * vouch for, so every row there resolves from the view.
 */

import { directCurrentTypeRelationships } from './direct-type-relationships.js';
import { createTypeRelationshipCache } from './type-relationship-cache.js';
import {
    CurrentQuantityRefusal,
    isResourceLimitRefusal,
    RelationshipReadBudget,
    LOADING_ROW_LIMIT,
    MAX_RELATION_REFERENCES,
    MAX_RELATIONSHIPS,
} from './type-relationship-limits.js';
export { CurrentQuantityRefusal, MAX_RELATION_REFERENCES, MAX_RELATIONSHIPS } from './type-relationship-limits.js';
import { binarySearchU32, iterateEffectiveEntities, RelationshipType, type RelationshipEdges } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { strictRef } from './attribute-helpers.js';
import { relatingTypeId, relationMembers } from './relation-members.js';
import { effectiveMetadataRecord, guardedMetadataRecord, hasDefinitionTargetEdit, retypedSourceType, type MetadataReadView } from './effective-metadata-record.js';
import { propertyDefinitionsInModel } from './property-definition-members.js';
import { propertyDefinitionRefsOfValue, readSourcePropertyDefinitionValue } from './property-definition-refs.js';
import { getInheritanceChain, normalizeIfcTypeName } from './ifc-schema.js';

export function refIds(value: unknown, max = MAX_RELATION_REFERENCES, required = false, onInvalid?: () => void, allowTokens = true): number[] {
    if (value === null || (Array.isArray(value) && value.length === 0)) {
        if (required) throw new CurrentQuantityRefusal('Native required quantity references are unreadable');
        return [];
    }
    if (Array.isArray(value) && value.length > max) throw new CurrentQuantityRefusal('Native quantity references exceed the read limit', 'resource-limit');
    if (!Array.isArray(value)) throw new CurrentQuantityRefusal('Native quantity references are unreadable');
    const ids: number[] = [];
    for (const valueId of value) {
        const id = strictRef(valueId, allowTokens);
        if (id === null) {
            if (!onInvalid) throw new CurrentQuantityRefusal('Native quantity references are unreadable');
            onInvalid();
            continue;
        }
        ids.push(id);
    }
    return ids;
}

/** One relationship as this reader needs it: null when it holds nothing usable. */
export type RelationRead = { byType: boolean; members: number[]; targets: number[] } | null;

function appendUnreadableDefinitions(
    store: IfcDataStore,
    relId: number,
    target: unknown,
    view: MetadataReadView,
    targets: number[],
): number[] {
    if (!Array.isArray(target)) return targets;
    const seen = new Set(targets);
    const merged = [...targets];
    let sourceRefs: Set<number> | null | undefined;
    const isSourceRef = (id: number): boolean => {
        if (sourceRefs === undefined) {
            if (!store.source?.length || hasDefinitionTargetEdit(store, relId, view)) {
                sourceRefs = null;
            } else {
                const ref = getEntityRefFromStore(store, relId);
                const parsed = ref ? readSourcePropertyDefinitionValue(store.source, ref) : null;
                sourceRefs = parsed ? new Set(parsed.ids) : null;
            }
        }
        return sourceRefs === null || sourceRefs.has(id);
    };
    for (const id of propertyDefinitionRefsOfValue(target, strictRef)) {
        if (seen.has(id)) continue;
        seen.add(id);
        if (view.isDeleted(id)) continue;
        const type = retypedSourceType(store, id, view);
        if (type) {
            if (type.toUpperCase() !== 'IFCELEMENTQUANTITY') continue;
        } else if (!isSourceRef(id)) {
            continue;
        }
        if (!effectiveMetadataRecord(store, id, view)) merged.push(id);
    }
    return merged;
}

export function readRelation(store: IfcDataStore, expressId: number, view: MetadataReadView, sourceRecord?: Parameters<typeof effectiveMetadataRecord>[3], budget?: RelationshipReadBudget): RelationRead {
    const record = guardedMetadataRecord(store, expressId, view, sourceRecord, budget?.chargeMembers);
    if (!record) throw new CurrentQuantityRefusal('Native type relationship is unreadable');
    const target = record.attributes[5];
    const named = relationMembers(view, expressId, record), members = refIds(named, MAX_RELATION_REFERENCES, !named);
    const byType = record.type.toUpperCase() === 'IFCRELDEFINESBYTYPE';
    // RelatingPropertyDefinition may be a set of definitions (#7681); a type is always one.
    const typeId = byType ? relatingTypeId(view, expressId, record) : null;
    const targets = byType
        ? (typeId === null ? [] : [typeId])
        : appendUnreadableDefinitions(store, expressId, target, view, propertyDefinitionsInModel(store, target, view));
    // A non-empty set none of whose members is a property definition holds
    // no definition for this reader to use; it is not an unreadable record.
    if (targets.length === 0 && !byType && Array.isArray(target) && target.length > 0) return null;
    if (targets.length === 0) throw new CurrentQuantityRefusal('Native type relationship target is unreadable');
    return { byType, members, targets };
}

interface GraphFacts {
    /** Per typing relationship, the edges the parser recorded for it, repeats included. */
    counts: Map<number, number>;
    /** Definition relationships with an edge from something that is not a property definition. */
    irregular: Set<number>;
}
const graphFacts = new WeakMap<RelationshipEdges, GraphFacts>();

/**
 * What the graph can say about every typing relationship, once per graph. Reads no source.
 *
 * A definition set naming a non-definition is marked: the graph has an edge per member, but a
 * read counts only the effective property definitions (#7681), so the reference budget needs
 * the read. Such a record is then read like one with no edges.
 */
function readGraphFacts(store: IfcDataStore, edges: RelationshipEdges): GraphFacts {
    const known = graphFacts.get(edges);
    if (known) return known;
    const counts = new Map<number, number>();
    const irregular = new Set<number>();
    const { edgeTypes, edgeRelIds, shadowedEdgeIndex, shadowedGroupOffsets, shadowedRelIds } = edges;
    const shadowed = shadowedEdgeIndex && shadowedGroupOffsets && shadowedRelIds
        ? { index: shadowedEdgeIndex, offsets: shadowedGroupOffsets, ids: shadowedRelIds } : undefined;
    const eachRelationship = (edge: number, visit: (id: number) => void) => {
        visit(edgeRelIds[edge]);
        const group = shadowed ? binarySearchU32(shadowed.index, edge) : -1;
        if (!shadowed || group === -1) return;
        for (let i = shadowed.offsets[group]; i < shadowed.offsets[group + 1]; i++) visit(shadowed.ids[i]);
    };
    const count = (id: number) => { counts.set(id, (counts.get(id) ?? 0) + 1); };
    const mark = (id: number) => { irregular.add(id); };
    const classes = new Map<string, boolean>();
    for (const [source, offset] of edges.offsets) {
        const end = offset + (edges.counts.get(source) ?? 0);
        let definition: boolean | undefined;
        for (let edge = offset; edge < end; edge++) {
            const kind = edgeTypes[edge];
            if (kind === RelationshipType.DefinesByType) {
                eachRelationship(edge, count);
            } else if (kind === RelationshipType.DefinesByProperties) {
                definition ??= hasAncestor(store, source, 'IfcPropertySetDefinition', classes);
                eachRelationship(edge, definition ? count : (id) => { count(id); mark(id); });
            }
        }
    }
    const facts = { counts, irregular };
    graphFacts.set(edges, facts);
    return facts;
}

function hasAncestor(store: IfcDataStore, id: number, ancestor: string, memo: Map<string, boolean>): boolean {
    // @raw-entity-enumeration-ok the parsed class of one relating entity, before any edit; edits are applied per revision
    const type = (store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id))?.type;
    if (!type) return false;
    const key = `${type}:${ancestor}`;
    let result = memo.get(key);
    if (result === undefined) {
        result = getInheritanceChain(normalizeIfcTypeName(type)).includes(ancestor);
        memo.set(key, result);
    }
    return result;
}

interface Contribution { order: number; targets: readonly number[] }

export interface CurrentTypeRelationships {
    /** Types assigned to an element, in effective row order. */
    typesOf(entityId: number): readonly number[];
    /** Definitions a relationship attaches to a type, in effective row order, each once. */
    definitionsOf(typeId: number): readonly number[];
}

/**
 * Collect effective typing and definition rows before decoding any record, so
 * loading and total row limits take precedence over earlier malformed rows.
 * Only the parser's spatial-ready store (`relationshipsPending`) enforces
 * LOADING_ROW_LIMIT when definition relationships are present (#9192).
 */
function collectEffectiveRelationshipRows(store: IfcDataStore, view: MetadataReadView) {
    const rows: Array<{ expressId: number; type: string; overlayCreated: boolean }> = [];
    let definitions = false;
    for (const row of iterateEffectiveEntities(store, view, ['IfcRelDefinesByType', 'IfcRelDefinesByProperties'])) {
        rows.push(row);
        if (row.type === 'IFCRELDEFINESBYPROPERTIES') definitions = true;
        if (store.relationshipsPending && rows.length > LOADING_ROW_LIMIT && definitions) {
            throw new CurrentQuantityRefusal(`Native type relationships are still loading (more than ${LOADING_ROW_LIMIT} relationships)`, 'resource-limit');
        }
        if (rows.length > MAX_RELATIONSHIPS) {
            throw new CurrentQuantityRefusal(`Native type relationship inventory exceeds the read limit of ${MAX_RELATIONSHIPS} relationships`, 'resource-limit');
        }
    }
    return rows;
}

/**
 * Walk the effective rows (no source read) and read only what the graph cannot
 * vouch for. Refuses, as a whole, on what makes the model's relationships
 * unusable: too many rows, too many references, or an unreadable row of those read.
 */
export function resolveCurrentTypeRelationships(store: IfcDataStore, view: MetadataReadView): CurrentTypeRelationships {
    if (store.selectionRelationshipIndex && store.source?.length && view.getAttributeOverrideEntityIds && view.getTombstones) {
        return directCurrentTypeRelationships(store, view);
    }
    const effectiveRows = collectEffectiveRelationshipRows(store, view);
    const graph = store.relationships;
    const facts = store.source?.length && graph ? readGraphFacts(store, graph.forward) : undefined;
    const counts = facts?.counts;
    const retypes = view.getTypeMutations?.();
    // A definition deleted or retyped by an edit drops out of the sets naming it, so the graph
    // over-counts those relationships, as it does every definition relationship of a view that
    // cannot list its deletions. The graph still names every element of them.
    const tombstones = view.getTombstones?.();
    const redefined = new Set<number>();
    if (facts) {
        for (const id of [...(tombstones ?? []), ...(retypes?.keys() ?? [])]) {
            for (const edge of graph.forward.getEdges(id, RelationshipType.DefinesByProperties)) {
                for (const relationshipId of [edge.relationshipId, ...(edge.shadowedRelationshipIds ?? [])]) redefined.add(relationshipId);
            }
        }
    }
    // Cache refusals too, so each relationship is read once per revision.
    const reads = new Map<number, RelationRead | CurrentQuantityRefusal>();
    const inventory = new RelationshipReadBudget();
    const readOnce = (id: number, budget?: RelationshipReadBudget): RelationRead => {
        let value = reads.get(id);
        if (value === undefined && !reads.has(id)) {
            try { value = readRelation(store, id, view, undefined, budget); } catch (error) {
                if (!(error instanceof CurrentQuantityRefusal)) throw error;
                value = error;
            }
            reads.set(id, value);
        }
        if (value instanceof CurrentQuantityRefusal) throw value;
        return value ?? null;
    };
    const vouched = new Map<number, number>();
    // Over-counted rows enter the budget at their graph count, an upper bound of what a read
    // counts, and are read only when that bound would cross the budget.
    const uncertain: Array<{ id: number; bound: number }> = [];
    let uncertainIndex = 0;
    let uncertainBound = 0;
    const editedTypes = new Map<number, Contribution[]>();
    const editedSets = new Map<number, Contribution[]>();
    let firstMalformed: CurrentQuantityRefusal | undefined;
    let relationshipCount = 0;
    let referenceCount = 0;
    for (const row of effectiveRows) {
        const order = ++relationshipCount;
        const touched = row.overlayCreated || retypes?.has(row.expressId)
            || view.getPositionalMutationsForEntity(row.expressId) !== null
            || view.getAttributeMutationsForEntity(row.expressId).length > 0
            || facts?.irregular.has(row.expressId);
        const edges = touched ? undefined : counts?.get(row.expressId);
        if (edges !== undefined) {
            if (!firstMalformed) vouched.set(row.expressId, order);
            if (row.type === 'IFCRELDEFINESBYPROPERTIES' && (!tombstones || redefined.has(row.expressId))) {
                uncertain.push({ id: row.expressId, bound: edges });
                uncertainBound += edges;
            } else {
                referenceCount += edges;
            }
        } else {
            let relation: RelationRead = null;
            try { relation = readRelation(store, row.expressId, view, undefined, inventory); } catch (error) {
                if (error instanceof CurrentQuantityRefusal && !isResourceLimitRefusal(error)) {
                    firstMalformed ??= error;
                    continue;
                }
                throw error;
            }
            if (!relation) continue;
            // Both sides count: a set of N definitions on M objects is N x M edges.
            referenceCount += relation.members.length * relation.targets.length;
            if (!firstMalformed) {
                const map = relation.byType ? editedTypes : editedSets;
                for (const member of new Set(relation.members)) {
                    const rows = map.get(member);
                    if (rows) rows.push({ order, targets: relation.targets });
                    else map.set(member, [{ order, targets: relation.targets }]);
                }
            }
        }
        while (referenceCount + uncertainBound > MAX_RELATION_REFERENCES && uncertainIndex < uncertain.length) {
            const next = uncertain[uncertainIndex++];
            uncertainBound -= next.bound;
            try {
                const relation = readOnce(next.id, inventory);
                if (relation) referenceCount += relation.members.length * relation.targets.length;
            } catch (error) {
                if (error instanceof CurrentQuantityRefusal && !isResourceLimitRefusal(error)) {
                    firstMalformed ??= error;
                } else throw error;
            }
        }
        if (referenceCount > MAX_RELATION_REFERENCES) throw new CurrentQuantityRefusal(`Native type relationship references exceed the read limit of ${MAX_RELATION_REFERENCES} references`, 'resource-limit');
    }
    if (firstMalformed) throw firstMalformed;

    const lookup = (edited: Map<number, Contribution[]>, type: RelationshipType) => {
        const memo = new Map<number, readonly number[] | CurrentQuantityRefusal>();
        return (id: number): readonly number[] => {
            const known = memo.get(id);
            if (known instanceof CurrentQuantityRefusal) throw known;
            if (known) return known;
            try {
                const rows = [...(edited.get(id) ?? [])];
                if (counts) {
                    for (const edge of graph.inverse.getEdges(id, type)) {
                        for (const relationshipId of [edge.relationshipId, ...(edge.shadowedRelationshipIds ?? [])]) {
                            const order = vouched.get(relationshipId);
                            const targets = order === undefined ? undefined : readOnce(relationshipId)?.targets;
                            if (order !== undefined && targets) rows.push({ order, targets });
                        }
                    }
                }
                const ids = [...new Set(rows.sort((a, b) => a.order - b.order).flatMap(row => row.targets))];
                memo.set(id, ids);
                return ids;
            } catch (error) {
                if (error instanceof CurrentQuantityRefusal) memo.set(id, error);
                throw error;
            }
        };
    };
    return {
        typesOf: lookup(editedTypes, RelationshipType.DefinesByType),
        definitionsOf: lookup(editedSets, RelationshipType.DefinesByProperties),
    };
}

const typeRelationshipCache = createTypeRelationshipCache(
    resolveCurrentTypeRelationships,
    (error): error is CurrentQuantityRefusal => error instanceof CurrentQuantityRefusal,
    (error): CurrentTypeRelationships => {
        const refuse = () => { throw error; };
        return { typesOf: refuse, definitionsOf: refuse };
    },
    isResourceLimitRefusal,
);

/** Revision-cached effective type/definition relationships shared across live readers. */
export function currentTypeRelationships(store: IfcDataStore, view: MetadataReadView): CurrentTypeRelationships {
    return typeRelationshipCache.currentTypeRelationships(store, view);
}

/**
 * First effective `IfcRelDefinesByType` target ID without skipping deleted targets.
 * Returns `null` if deleted/untyped, or `undefined` if this entity's relationship read
 * was refused while sibling occurrences on the same type may still resolve quantities.
 * With `{ propertiesOnly: true }`, uses the bounded lenient property fallback when a
 * non-resource-limit refusal blocks strict quantities.
 */
export function resolveCurrentTypeId(store: IfcDataStore, entityId: number, view: MetadataReadView, options: { propertiesOnly: true }): number | null;
export function resolveCurrentTypeId(store: IfcDataStore, entityId: number, view: MetadataReadView, options?: { propertiesOnly?: boolean }): number | null | undefined;
export function resolveCurrentTypeId(store: IfcDataStore, entityId: number, view: MetadataReadView, options?: { propertiesOnly?: boolean }): number | null | undefined {
    return options?.propertiesOnly
        ? typeRelationshipCache.resolveCurrentTypeIdForProperties(store, entityId, view)
        : typeRelationshipCache.resolveCurrentTypeId(store, entityId, view);
}

/** Internal property-reader entry point sharing the same canonical index on per-entity refusals. */
export function resolveCurrentTypeIdForProperties(store: IfcDataStore, entityId: number, view: MetadataReadView): number | null {
    return typeRelationshipCache.resolveCurrentTypeIdForProperties(store, entityId, view);
}
