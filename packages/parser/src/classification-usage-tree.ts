/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Model-wide classification tree: classification, its references as nested by
 * `ReferencedSource`, and the elements associated with each (#14504). Which
 * references apply to an element is `associatedClassificationIds`' answer, the
 * one `extractClassificationsOnDemand` gives per element.
 */

import { iterateEffectiveEntities, RelationshipType } from '@ifc-lite/data';
import { getReference } from './attribute-helpers.js';
import { classificationEdges, classificationRecord, type ClassificationReadView } from './classification-overlay.js';
import { associatedClassificationIds, readClassifications } from './classification-resolver.js';
import type { IfcDataStore } from './columnar-parser.js';

/** `IfcClassification.Source` and `.Edition` of one merged classification. */
export interface ClassificationEdition {
    Source?: string;
    Edition?: string;
}

/**
 * One row of the usage tree. `system` and `reference` stand for every
 * `IfcClassification` / `IfcClassificationReference` that says the same thing:
 * exporters write one reference per element. `no-system` holds references that
 * end without a classification, `unresolved` those whose chain is broken.
 */
export interface ClassificationUsageNode {
    kind: 'system' | 'reference' | 'no-system' | 'unresolved';
    /** Unique in the tree, and the same for the same model content. */
    key: string;
    /** The merged entities; empty when the store cannot name them. */
    expressIds: number[];
    Name?: string;
    /** `ItemReference` in IFC2X3. */
    Identification?: string;
    Location?: string;
    /** Distinct editions merged into a `system`; an entity naming neither is `{}`. */
    editions: ClassificationEdition[];
    children: ClassificationUsageNode[];
    /** Entities associated with this very node, without its children's. By default a type
     *  is represented by its occurrences, or by itself when it has none. */
    elementIds: number[];
}

const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() ? value.trim() : undefined;

class TreeBuilder {
    readonly roots = new Map<string, ClassificationUsageNode>();
    private readonly children = new Map<ClassificationUsageNode, Map<string, ClassificationUsageNode>>();
    private readonly elements = new Map<ClassificationUsageNode, Set<number>>();

    private node(within: Map<string, ClassificationUsageNode>, identity: string, create: () => Partial<ClassificationUsageNode> & Pick<ClassificationUsageNode, 'kind' | 'key'>): ClassificationUsageNode {
        let node = within.get(identity);
        if (!node) {
            node = { expressIds: [], editions: [], children: [], elementIds: [], ...create() };
            within.set(identity, node);
        }
        return node;
    }

    special(kind: 'no-system' | 'unresolved'): ClassificationUsageNode {
        return this.node(this.roots, kind, () => ({ kind, key: kind }));
    }

    /** Same Name, ignoring case and outer spaces, is the same system, as in Lists (#14403). */
    system(name: string | undefined, edition: ClassificationEdition, expressId?: number): ClassificationUsageNode {
        const label = name ?? edition.Source;
        const identity = label ? `name:${label.toLowerCase()}` : `id:${expressId}`;
        const node = this.node(this.roots, identity, () => ({
            kind: 'system', key: expressId === undefined ? identity : `#${expressId}`, Name: name,
        }));
        if (expressId !== undefined) {
            node.expressIds.push(expressId);
            if (!node.editions.some(e => e.Source === edition.Source && e.Edition === edition.Edition)) node.editions.push(edition);
        }
        return node;
    }

    /** Merged only when both code and name agree; one code under two names stays two rows. */
    reference(parent: ClassificationUsageNode, fields: Pick<ClassificationUsageNode, 'Identification' | 'Name' | 'Location'>, expressId?: number): ClassificationUsageNode {
        const { Identification, Name, Location } = fields;
        const identity = JSON.stringify(Identification || Name ? [Identification, Name] : ['', '', Location]);
        let siblings = this.children.get(parent);
        if (!siblings) this.children.set(parent, siblings = new Map());
        const node = this.node(siblings, identity, () => ({
            kind: 'reference', key: expressId === undefined ? `${parent.key}/${identity}` : `#${expressId}`, ...fields,
        }));
        if (expressId !== undefined) node.expressIds.push(expressId);
        return node;
    }

    associate(node: ClassificationUsageNode, elementId: number): void {
        const ids = this.elements.get(node);
        if (ids) ids.add(elementId);
        else this.elements.set(node, new Set([elementId]));
    }

    finish(): ClassificationUsageNode[] {
        for (const [node, siblings] of this.children) node.children = [...siblings.values()];
        for (const [node, ids] of this.elements) node.elementIds = [...ids];
        return [...this.roots.values()];
    }
}

/** Resolves an association target to its row. Every entity is read once,
 *  however many chains run through it, and a cycle ends as unresolved. */
function createPlacer(store: IfcDataStore, view: ClassificationReadView | undefined, tree: TreeBuilder) {
    const placed = new Map<number, ClassificationUsageNode>();
    return (targetId: number): ClassificationUsageNode => {
        const pending: { id: number; attributes: readonly unknown[] }[] = [];
        const onPath = new Set<number>();
        let parent: ClassificationUsageNode | undefined;
        let cursor: number | undefined = targetId;
        while (!parent) {
            if (cursor === undefined) { parent = tree.special('no-system'); break; }
            parent = placed.get(cursor);
            if (parent) break;
            const record = onPath.has(cursor) ? null : classificationRecord(store, cursor, view);
            const type = record?.type.toUpperCase();
            const attributes: readonly unknown[] = record?.attributes ?? [];
            if (type === 'IFCCLASSIFICATION') {
                parent = tree.system(text(attributes[3]), { Source: text(attributes[0]), Edition: text(attributes[1]) }, cursor);
                placed.set(cursor, parent);
            } else if (type === 'IFCCLASSIFICATIONREFERENCE') {
                onPath.add(cursor);
                pending.push({ id: cursor, attributes });
                cursor = getReference(attributes[3]);
            } else {
                parent = tree.special('unresolved');
            }
        }
        for (let entry = pending.pop(); entry; entry = pending.pop()) {
            const { id, attributes } = entry;
            parent = tree.reference(parent, {
                Location: text(attributes[0]), Identification: text(attributes[1]), Name: text(attributes[2]),
            }, id);
            placed.set(id, parent);
        }
        return parent;
    };
}

interface Candidates {
    /** Every entity an association can apply to, in model order where known. */
    subjects: Set<number>;
    hasOccurrences(typeId: number): boolean;
}

function candidates(store: IfcDataStore, view: ClassificationReadView | undefined, includeTypes: boolean): Candidates {
    const subjects = new Set<number>();
    const typed = new Set<number>();
    const add = (subjectIds: Iterable<number>, occurrences: (id: number) => Iterable<number>) => {
        for (const id of subjectIds) {
            subjects.add(id);
            if (!includeTypes) continue;
            for (const occurrence of occurrences(id)) {
                if (view?.isDeleted(occurrence)) continue;
                typed.add(id);
                subjects.add(occurrence);
            }
        }
    };
    const parsedOccurrences = (id: number) => store.relationships?.getRelated(id, RelationshipType.DefinesByType, 'forward') ?? [];
    const edges = view ? classificationEdges(store, view) : undefined;
    if (edges) {
        const occurrencesOf = new Map<number, number[]>();
        for (const [occurrence, typeIds] of includeTypes ? edges.types : []) {
            for (const typeId of typeIds) {
                const bucket = occurrencesOf.get(typeId);
                if (bucket) bucket.push(occurrence);
                else occurrencesOf.set(typeId, [occurrence]);
            }
        }
        // Without source bytes the edges hold only this session's relations; the loaded types are in the graph.
        add(edges.references.keys(), id => [...(occurrencesOf.get(id) ?? []), ...(store.source?.length ? [] : parsedOccurrences(id))]);
    }
    if (!edges || !store.source?.length) {
        if (store.onDemandClassificationMap) add(store.onDemandClassificationMap.keys(), parsedOccurrences);
        else if (store.relationships) {
            const classified: number[] = [];
            // @raw-entity-enumeration-ok a store without the parsed map proves classification only through its graph; the reader below applies the edits
            for (const id of store.entityIndex.byId.keys()) {
                if (store.relationships.getRelated(id, RelationshipType.AssociatesClassification, 'inverse').length > 0) classified.push(id);
            }
            add(classified, parsedOccurrences);
        }
    }
    // A copy made this session carries its source element's associations.
    if (view?.resolveBaseEntityId && subjects.size > 0) {
        for (const { expressId } of view.getNewEntities()) {
            const base = view.resolveBaseEntityId(expressId);
            if (base !== expressId && subjects.has(base)) subjects.add(expressId);
        }
    }
    return { subjects, hasOccurrences: id => typed.has(id) };
}

function build(store: IfcDataStore, view: ClassificationReadView | undefined, includeTypes: boolean): ClassificationUsageNode[] {
    const tree = new TreeBuilder();
    const { subjects, hasOccurrences } = candidates(store, view, includeTypes);
    const place = createPlacer(store, view, tree);
    // #15849: a declared system with no codes is still a meaningful choice
    // in an occurrence browser. Leave the default usage-only tree unchanged.
    if (!includeTypes && store.source?.length) {
        for (const { expressId } of iterateEffectiveEntities(store, view, ['IFCCLASSIFICATION'])) place(expressId);
    }
    for (const id of subjects) {
        if (hasOccurrences(id)) continue;
        if (store.source?.length) {
            for (const target of associatedClassificationIds(store, id, view, includeTypes).references) tree.associate(place(target), id);
            continue;
        }
        // Without source bytes only the forwarded rows can name a reference.
        for (const info of readClassifications(store, id, view, includeTypes)) {
            const [system, Identification, Name, Location] = [text(info.system), text(info.identification), text(info.name), text(info.location)];
            const root = info.unresolved ? tree.special('unresolved') : system ? tree.system(system, {}) : tree.special('no-system');
            // An association with the IfcClassification itself comes with its Name as both system and name.
            const onSystem = !!system && !Identification && Name === system;
            tree.associate(!onSystem && (Identification || Name || Location) ? tree.reference(root, { Identification, Name, Location }) : root, id);
        }
    }
    return tree.finish();
}

const TREE_TYPES: ReadonlySet<string> = new Set(['IFCCLASSIFICATION', 'IFCCLASSIFICATIONREFERENCE', 'IFCRELASSOCIATESCLASSIFICATION', 'IFCRELDEFINESBYTYPE']);

/**
 * The edits of a session that can change the tree, as one comparable text: every
 * deletion, retype and copy, and what is written on the records the tree is read
 * from. Undefined when the view cannot list its edits: then any edit may count.
 */
function treeEdits(store: IfcDataStore, view: ClassificationReadView): string | undefined {
    if (!view.getTombstones || !view.getAttributeOverrideEntityIds) return undefined;
    const retypes = view.getTypeMutations?.() ?? new Map<number, { newType: string }>();
    const isTreeRecord = (id: number, type?: string) =>
        [type, retypes.get(id)?.newType].some(name => name !== undefined && TREE_TYPES.has(name.toUpperCase()));
    const created: unknown[] = [];
    for (const { expressId, type, attributes } of view.getNewEntities()) {
        const base = view.resolveBaseEntityId?.(expressId) ?? expressId;
        if (isTreeRecord(expressId, type)) created.push([expressId, base, type, attributes]);
        else if (base !== expressId) created.push([expressId, base]);
    }
    const written: unknown[] = [];
    for (const id of view.getAttributeOverrideEntityIds()) {
        // @raw-entity-enumeration-ok point lookup of the class an edited record was parsed as; its retype is checked beside it
        const type = view.getNewEntity(id)?.type ?? store.entityIndex.byId.get(id)?.type ?? store.deferredEntityIndex?.get(id)?.type;
        // A record of unknown class may be one of the tree's.
        if (type !== undefined && !isTreeRecord(id, type)) continue;
        written.push([id, view.getAttributeMutationsForEntity(id), [...(view.getPositionalMutationsForEntity(id) ?? [])]]);
    }
    return JSON.stringify([[...view.getTombstones()], [...retypes].map(([id, { newType }]) => [id, newType]), created, written]);
}

interface Memo {
    source: IfcDataStore['source'];
    relationships: IfcDataStore['relationships'];
    revision: number | undefined;
    edits: string | undefined;
    tree: ClassificationUsageNode[];
}
interface ModelMemo { plain?: Memo; views: WeakMap<ClassificationReadView, Memo> }
const effective = new WeakMap<IfcDataStore, ModelMemo>();
const direct = new WeakMap<IfcDataStore, ModelMemo>();

/**
 * Every classification used in the model, with its references and elements.
 * By default unused classifications and references are left out. Memoised
 * per store until an edit can change it: a property edit does not read the
 * relations of a large model again. Callers must not change the result.
 * Direct mode includes declared systems when STEP records are available
 * and keeps type assignments on the type itself. Intersect the returned
 * elementIds with an occurrence set to exclude non-element assignments.
 */
export function buildClassificationUsageTree(
    store: IfcDataStore,
    view?: ClassificationReadView,
    scope: 'effective' | 'direct' = 'effective',
): ClassificationUsageNode[] {
    const memos = scope === 'direct' ? direct : effective;
    let model = memos.get(store);
    if (!model) memos.set(store, model = { views: new WeakMap() });
    const revision = view?.getMutationRevision();
    const known = view ? model.views.get(view) : model.plain;
    const sameStore = known !== undefined && known.source === store.source && known.relationships === store.relationships;
    if (sameStore && known.revision === revision) return known.tree;
    const edits = view && treeEdits(store, view);
    if (sameStore && edits !== undefined && known.edits === edits) {
        known.revision = revision;
        return known.tree;
    }
    const memo: Memo = { source: store.source, relationships: store.relationships, revision, edits, tree: build(store, view, scope === 'effective') };
    if (view) model.views.set(view, memo); else model.plain = memo;
    return memo.tree;
}
