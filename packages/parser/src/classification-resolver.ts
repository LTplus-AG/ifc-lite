/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Classification extraction — resolves IfcClassificationReference chains
 * and IfcClassification systems for entity classification lookups.
 */

import { getReference } from './attribute-helpers.js';
import { EntityExtractor } from './entity-extractor.js';
import { RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { classificationEdges, classificationRecord, classificationSystemIds, type ClassificationReadView } from './classification-overlay.js';

export interface ClassificationInfo {
    system?: string;
    identification?: string;
    name?: string;
    location?: string;
    description?: string;
    path?: string[];
    /**
     * True when an association is known but its system or attributes cannot
     * be fully resolved: missing source bytes (#3948), a broken chain, or a
     * cycle (#5290). Known leaf attributes can remain on a partial entry.
     * Distinguishes "classified but unresolved" from "genuinely unclassified"
     * (an empty result array), which are otherwise byte-identical to every
     * caller. A graph-only marker has no other fields.
     * With live edits on a source-empty store these markers retain immutable
     * source evidence; edited source membership needs the original bytes and
     * must not be counted as a known current population.
     */
    unresolved?: boolean;
}

/** Association targets of one entity: its own, its base copy's and its types'. */
export interface AssociatedClassificationIds {
    /** Effective targets; on a source-empty store, the immutable source ones. */
    references: number[];
    /** Source-empty stores only: targets of associations written this session. */
    authored: number[];
    /** Source-empty stores only: targets of associations written this session on
     *  the type the loaded model gave the entity. */
    authoredOnLoadedType: number[];
    /** Source-empty stores only: an edit touched source rows whose bytes are missing. */
    unresolvedSource: boolean;
}

/** True only when `store.source` holds STEP bytes decodable by `EntityExtractor`. */
const hasStepSource = (store: IfcDataStore): boolean => Boolean(store.source?.length) && store.sourceKind !== 'tabular';

/**
 * The `IfcRelAssociatesClassification` targets that apply to one entity.
 * The per-entity reader and the model-wide usage tree (#14504) share it, so
 * they cannot disagree on what an element is classified as.
 */
export function associatedClassificationIds(
    store: IfcDataStore,
    entityId: number,
    view?: ClassificationReadView,
    includeTypes = true,
): AssociatedClassificationIds {
    if (view?.isDeleted(entityId)) return { references: [], authored: [], authoredOnLoadedType: [], unresolvedSource: false };
    const overlayEdges = view ? classificationEdges(store, view, entityId) : null;
    const effectiveEdges = hasStepSource(store) ? overlayEdges : null;
    const baseId = view?.resolveBaseEntityId?.(entityId) ?? entityId;
    const subjects = baseId === entityId ? [entityId] : [entityId, baseId];
    let classRefIds: number[] | undefined;

    if (effectiveEdges) {
        classRefIds = subjects.flatMap(id => classificationEdges(store, view!, id, entityId).references.get(id) ?? []);
    } else if (store.onDemandClassificationMap) {
        classRefIds = subjects.flatMap(id => store.onDemandClassificationMap?.get(id) ?? []);
    } else if (store.relationships) {
        // Fallback: use relationship graph (server-loaded models)
        const related = store.relationships.getRelated(entityId, RelationshipType.AssociatesClassification, 'inverse');
        if (related.length > 0) classRefIds = related;
    }

    // Also check type-level classifications via IfcRelDefinesByType
    if (includeTypes && (effectiveEdges || store.relationships)) {
        const typeIds = effectiveEdges ? subjects.flatMap(id => classificationEdges(store, view!, id, entityId).types.get(id) ?? []) : store.relationships?.getRelated(baseId, RelationshipType.DefinesByType, 'inverse') ?? [];
        for (const typeId of typeIds) {
            let typeClassRefs: number[] | undefined;
            if (effectiveEdges) {
                typeClassRefs = classificationEdges(store, view!, typeId, entityId).references.get(typeId);
            } else if (store.onDemandClassificationMap) {
                typeClassRefs = store.onDemandClassificationMap.get(typeId);
            } else {
                const related = store.relationships?.getRelated(typeId, RelationshipType.AssociatesClassification, 'inverse') ?? [];
                if (related.length > 0) typeClassRefs = related;
            }
            if (typeClassRefs && typeClassRefs.length > 0) {
                classRefIds = classRefIds ? [...classRefIds, ...typeClassRefs] : [...typeClassRefs];
            }
        }
    }

    const authoredRefIds = !hasStepSource(store) && overlayEdges
        ? subjects.flatMap(id => [...(overlayEdges.references.get(id) ?? []),
            ...(includeTypes ? overlayEdges.types.get(id) ?? [] : []).flatMap(typeId => overlayEdges.references.get(typeId) ?? [])])
        : [];
    // Without source bytes the loaded type relations are only in the graph, not among the session's edges.
    const authoredOnLoadedType = includeTypes && !hasStepSource(store) && overlayEdges
        ? (store.relationships?.getRelated(baseId, RelationshipType.DefinesByType, 'inverse') ?? [])
            .filter(typeId => !subjects.some(id => overlayEdges.types.get(id)?.includes(typeId)))
            .flatMap(typeId => overlayEdges.references.get(typeId) ?? [])
        : [];
    return { references: classRefIds ?? [], authored: authoredRefIds, authoredOnLoadedType, unresolvedSource: overlayEdges?.unresolvedSource ?? false };
}

/**
 * Extract classifications for a single entity ON-DEMAND.
 * Uses the onDemandClassificationMap built during parsing.
 * Falls back to relationship graph when on-demand map is not available (e.g., server-loaded models).
 * Also checks type-level associations via IfcRelDefinesByType.
 * Returns an array of classification references with system info.
 */
export function extractClassificationsOnDemand(
    store: IfcDataStore,
    entityId: number,
    view?: ClassificationReadView,
): ClassificationInfo[] {
    return readClassifications(store, entityId, view, true);
}

export function readClassifications(
    store: IfcDataStore,
    entityId: number,
    view: ClassificationReadView | undefined,
    includeTypes: boolean,
): ClassificationInfo[] {
    if (view?.isDeleted(entityId)) return [];
    const { references: classRefIds, authored: authoredRefIds, authoredOnLoadedType, unresolvedSource } = associatedClassificationIds(store, entityId, view, includeTypes);
    const authored = authoredRefIds.concat(unresolvedSource ? [] : authoredOnLoadedType).flatMap(id => {
        const info = classificationInfoForRef(store, id, view);
        return info ? [info] : [];
    });
    // An edited source relation may have taken the element off its type; its bytes are not here to tell.
    if (unresolvedSource) authored.push(...authoredOnLoadedType.map((): ClassificationInfo => ({ unresolved: true })));
    if (classRefIds.length === 0) return authored;
    if (!hasStepSource(store)) {
        // Server-parsed / source-empty store: no source bytes to decode the
        // classification reference's own attributes. The relationship graph
        // above already proved this entity (or its type) IS classified — the
        // ids resolved into `classRefIds` are real
        // `IfcRelAssociatesClassification` targets.
        //
        // If the server also forwarded the resolved attributes (issue
        // #3955), prefer those — real system/identification/name data beats
        // a marker. Roll up the entity's own row plus its type's (mirroring
        // the classRefIds roll-up above) so a type-level classification is
        // not dropped.
        if (store.resolvedClassifications) {
            const resolved: ClassificationInfo[] = [...(store.resolvedClassifications.get(entityId) || [])];
            if (includeTypes && store.relationships) {
                const typeIds = store.relationships.getRelated(entityId, RelationshipType.DefinesByType, 'inverse');
                for (const typeId of typeIds) {
                    const typeResolved = store.resolvedClassifications.get(typeId);
                    if (typeResolved) resolved.push(...typeResolved);
                }
            }
            // The server resolves these rows from the same immutable input
            // as its graph. Repeated relationships emit repeated rows while
            // the graph deduplicates edges, so their counts need not match.
            if (resolved.length > 0) return [...(unresolvedSource ? resolved.map((): ClassificationInfo => ({ unresolved: true })) : resolved), ...authored];
        }
        // No forwarded resolved data. Turning an id into
        // system/identification/name/path needs raw STEP bytes
        // (`EntityExtractor`), which this store doesn't have. Previously
        // this silently returned `[]` here, making a classified entity
        // byte-identical to a genuinely unclassified one (issue #3948).
        // Surface one unresolved marker per resolved id instead, so callers
        // — the IDS bridge in particular — can tell "classified, but this
        // data source can't say more" from "none".
        return [...classRefIds.map((): ClassificationInfo => ({ unresolved: true })), ...authored];
    }

    return classRefIds.flatMap(id => {
        const info = classificationInfoForRef(store, id, view);
        return info ? [info] : [];
    });
}

interface ReferenceMemo {
    source: IfcDataStore['source'];
    revision: number | undefined;
    rows: Map<number, ClassificationInfo | null>;
}
const referenceMemos = new WeakMap<IfcDataStore, { plain?: ReferenceMemo; views: WeakMap<ClassificationReadView, ReferenceMemo> }>();

/** Shared references decode once, invalidating on source replacement or any edit. */
function classificationInfoForRef(store: IfcDataStore, id: number, view?: ClassificationReadView): ClassificationInfo | null {
    let model = referenceMemos.get(store);
    if (!model) { model = { views: new WeakMap() }; referenceMemos.set(store, model); }
    const revision = view?.getMutationRevision();
    let memo = view ? model.views.get(view) : model.plain;
    if (!memo || memo.source !== store.source || memo.revision !== revision) {
        memo = { source: store.source, revision, rows: new Map() };
        if (view) model.views.set(view, memo); else model.plain = memo;
    }
    if (!memo.rows.has(id)) memo.rows.set(id, decodeClassificationInfo(store, id, view));
    const info = memo.rows.get(id);
    return info ? { ...info, ...(info.path ? { path: [...info.path] } : {}) } : null;
}

/** One source/authored reference, through the same effective record and bounded chain reader. */
function decodeClassificationInfo(store: IfcDataStore, classRefId: number, view?: ClassificationReadView): ClassificationInfo | null {
    const entity = classificationRecord(store, classRefId, view);
    // The association proves membership even when its root target is missing.
    // Losing that evidence would assert an authoritative unclassified result.
    if (!entity) return { unresolved: true };
    const typeUpper = entity.type.toUpperCase();
    const attrs = entity.attributes || [];
    const unreadableSource = !hasStepSource(store) && !view?.getNewEntity(classRefId);

    if (typeUpper === 'IFCCLASSIFICATIONREFERENCE') {
        // IfcClassificationReference: [Location, Identification, Name, ReferencedSource, Description, Sort]
        const info: ClassificationInfo = {
            location: typeof attrs[0] === 'string' ? attrs[0] : undefined,
            identification: typeof attrs[1] === 'string' ? attrs[1] : undefined,
            name: typeof attrs[2] === 'string' ? attrs[2] : undefined,
            description: typeof attrs[4] === 'string' ? attrs[4] : undefined,
            ...(unreadableSource ? { unresolved: true } : {}),
        };

        // Walk up to find the classification system name
        const referencedSourceId = getReference(attrs[3]);
        if (referencedSourceId) {
            const path = walkClassificationChain(store, new EntityExtractor(store.source), referencedSourceId, view);
            info.system = path.systemName;
            info.path = path.codes;
            // A dangling link, an unreadable entity, or an unexpected
            // type broke the walk before it reached an IfcClassification
            // root (#5290) — distinct from a `ReferencedSource` that was
            // never there to begin with, which `path.chainUnresolved`
            // leaves `false` (see the function doc). `info.system` stays
            // `undefined` either way, so without this flag
            // `resolveClassifications` cannot tell "chain could not be
            // resolved" from "chain resolved to no system", and flattens
            // both to a confident empty system (`c.system || ''`) — a
            // definite mismatch, not the unresolved-chain result this
            // marks it for.
            if (path.chainUnresolved) info.unresolved = true;
        }

        return info;
    } else if (typeUpper === 'IFCCLASSIFICATION') {
        // IfcClassification: [Source, Edition, EditionDate, Name, Description, Location, ReferenceTokens]
        return {
            system: typeof attrs[3] === 'string' ? attrs[3] : undefined,
            name: typeof attrs[3] === 'string' ? attrs[3] : undefined,
            description: typeof attrs[4] === 'string' ? attrs[4] : undefined,
            location: typeof attrs[5] === 'string' ? attrs[5] : undefined,
            ...(unreadableSource ? { unresolved: true } : {}),
        };
    }
    // An association aimed at a non-IfcClassificationSelect entity is broken,
    // rather than proof that the subject has no classification membership.
    return { unresolved: true };
}

/** Result of {@link extractClassificationSystemsOnDemand}. */
export interface ClassificationSystemNames {
    /** Distinct system names, sorted. Empty when the model genuinely has no
     *  `IfcClassification` entities — check `unresolved` before reading an
     *  empty array as "no systems". */
    names: string[];
    /**
     * True when the model DOES have `IfcClassification` entities (per the
     * byType index) but their `Name` could not be read because this store
     * has no source bytes — a server-parsed store (issue #3948), the same
     * condition `extractClassificationsOnDemand` signals per-entity via
     * `ClassificationInfo.unresolved`. An effective view may still supply
     * complete authored names alongside unreadable source systems. When
     * true, `names` is incomplete and cannot establish a system's absence.
     */
    unresolved: boolean;
}

/**
 * List the distinct classification system names present in a model —
 * CHEAP and EXACT when source bytes are available.
 *
 * Unlike extractClassificationsOnDemand (which resolves classifications for
 * ONE entity by walking its reference chain, and is only reachable through
 * elements that already have a classification association), this walks the
 * IfcClassification entities directly via the byType index. A model
 * typically has only a handful of IfcClassification entities (one per
 * system), regardless of how many elements are classified, so this is an
 * O(few) map lookup + loop — not a per-entity or per-element scan.
 *
 * A model can carry SEVERAL systems at once (e.g. Uniclass, OmniClass, and
 * a national system) — this returns all of them, sorted alphabetically.
 */
export function extractClassificationSystemsOnDemand(store: IfcDataStore, view?: ClassificationReadView): ClassificationSystemNames {
    // @raw-entity-enumeration-ok this parser API enumerates systems in the parsed source; live viewer sessions use effectiveClassificationSystems
    const ids = view ? classificationSystemIds(store, view) : store.entityIndex.byType.get('IFCCLASSIFICATION');
    if (!ids || ids.length === 0) {
        const tabular = store.sourceKind === 'tabular' ? store.resolvedClassifications : undefined;
        return { names: tabular ? [...new Set([...tabular.values()].flatMap(list => list.flatMap(c => (c.system ? [c.system] : []))))].sort() : [], unresolved: false };
    }
    if (!hasStepSource(store) && !view) {
        // The model has classification systems (confirmed by the byType
        // index), but reading their Name needs raw STEP bytes this
        // server-parsed store doesn't carry. `[]` alone would be
        // indistinguishable from "no systems" (issue #3948).
        return { names: [], unresolved: true };
    }

    const extractor = new EntityExtractor(store.source);
    const names = new Set<string>();
    let unresolved = false;

    for (const id of ids) {
        // @raw-entity-enumeration-ok each source classification id needs its STEP byte span to decode Name
        const ref = store.entityIndex.byId.get(id);
        if (!ref && !view?.getNewEntity(id)) continue;

        const entity = view ? classificationRecord(store, id, view) : extractor.extractEntity(ref!);
        if (!entity) { unresolved = true; continue; }

        // IfcClassification: [Source, Edition, EditionDate, Name, ...]
        const name = entity.attributes?.[3];
        if (typeof name === 'string' && name.length > 0) names.add(name);
        else if (!hasStepSource(store) && name === undefined) unresolved = true;
    }

    return { names: Array.from(names).sort(), unresolved };
}

/**
 * Walk up the IfcClassificationReference chain to find the root IfcClassification system.
 *
 * `chainUnresolved` (#5290) is `true` when the walk stopped WITHOUT ever
 * reaching an `IfcClassification` root and WITHOUT the chain legitimately
 * ending on its own terms — a dangling `ReferencedSource` (the id does not
 * resolve in `entityIndex`), an entity whose bytes cannot be extracted, an
 * entity of a type that is neither `IfcClassification` nor
 * `IfcClassificationReference`, or a cycle back to an id already visited.
 * Every one of those means "this data cannot say whether a system exists",
 * not "there is no system" — the caller (`extractClassificationsOnDemand`)
 * needs to tell that apart from a chain that simply ran out of links
 * (`ReferencedSource` omitted, `$`, which IS schema-legal and leaves
 * `chainUnresolved: false`): the two are otherwise byte-identical, both
 * returning `systemName: undefined`.
 */
function walkClassificationChain(
    store: IfcDataStore,
    extractor: EntityExtractor,
    startId: number,
    view?: ClassificationReadView,
): { systemName?: string; codes: string[]; chainUnresolved: boolean } {
    const codes: string[] = [];
    let currentId: number | undefined = startId;
    const visited = new Set<number>();
    let unreadableSourceReference = false;

    while (currentId !== undefined) {
        if (visited.has(currentId)) {
            return { codes, chainUnresolved: true };
        }
        visited.add(currentId);

        // @raw-entity-enumeration-ok chain cursor follows source ReferencedSource links and decodes each STEP record
        const ref = store.entityIndex.byId.get(currentId);
        if (!ref && !view?.getNewEntity(currentId)) return { codes, chainUnresolved: true };

        const entity = view ? classificationRecord(store, currentId, view) : extractor.extractEntity(ref!);
        if (!entity) return { codes, chainUnresolved: true };

        const typeUpper = entity.type.toUpperCase();
        const attrs = entity.attributes || [];

        if (typeUpper === 'IFCCLASSIFICATION') {
            // Root: IfcClassification [Source, Edition, EditionDate, Name, ...]
            const systemName = typeof attrs[3] === 'string' ? attrs[3] : undefined;
            return { systemName, codes, chainUnresolved: unreadableSourceReference || (!hasStepSource(store) && systemName === undefined && !view?.getNewEntity(currentId)) };
        }

        if (typeUpper === 'IFCCLASSIFICATIONREFERENCE') {
            unreadableSourceReference ||= !hasStepSource(store) && !view?.getNewEntity(currentId);
            // IfcClassificationReference [Location, Identification, Name, ReferencedSource, ...]
            const code = typeof attrs[1] === 'string' ? attrs[1] :
                         typeof attrs[2] === 'string' ? attrs[2] : undefined;
            if (code) codes.unshift(code);

            currentId = getReference(attrs[3]);
        } else {
            return { codes, chainUnresolved: true };
        }
    }

    // `currentId` became `undefined`: `ReferencedSource` was omitted (`$`).
    // Schema-legal, not malformed — an `IfcClassificationReference` is
    // allowed to not name a system.
    return { codes, chainUnresolved: unreadableSourceReference };
}
