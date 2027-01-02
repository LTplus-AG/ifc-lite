/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
    EntityTableBuilder,
    RelationshipGraphBuilder,
    type IfcStoreBase,
} from '@ifc-lite/data';
import type { EntityRef } from './types.js';
import { EntityExtractor } from './entity-extractor.js';
import type { prepareColumnarEntities } from './columnar-entity-preparation.js';
import {
    REL_TYPE_MAP,
    SECONDARY_REL_TYPE_MAP,
} from './columnar-parser-indexes.js';
import { createRootTextReader } from './columnar-description.js';
import { isDerivedAttr } from './decoded-step-kind.js';
import { batchExtractGlobalIdAndName } from './columnar-parser-attributes.js';
import {
    batchExtractRootMetadataFromBlockedSource,
    extractRelFastFromSource,
    hasAttrValueAtFromSource,
} from './columnar-source-read.js';
import type { IfcSourceBytes } from './source-bytes.js';
import { extractRootAttributesFromEntity, pickLongName } from './root-attribute-indices.js';
import { hasRepresentationSlotAt6, isRootDescendantType } from './worker-schema-facts.js';
import { indexTypeRelationship, type SelectionRelationshipIndex } from './selection-relationship-index.js';

type PreparedColumnarEntities = Awaited<ReturnType<typeof prepareColumnarEntities>>;

export interface BuildColumnarEntitiesParams {
    byteReader: Uint8Array | IfcSourceBytes;
    strings: ConstructorParameters<typeof EntityTableBuilder>[1];
    prepared: PreparedColumnarEntities;
    relationshipGraphBuilder: RelationshipGraphBuilder;
    selectionRelationshipIndex: SelectionRelationshipIndex;
    relationshipSchemaVersion: IfcStoreBase['schemaVersion'] | undefined;
    yieldIfNeeded: () => Promise<void>;
    onProgress?: (progress: { phase: string; percent: number }) => void;
    logPhase: (name: string) => void;
    onDiagnostic?: (message: string) => void;
}

/**
 * Extract spatial/group/geometry entity metadata, build the EntityTable, and
 * populate hierarchy relationship edges from the pre-categorized entity buckets.
 */
export async function buildColumnarEntitiesAndHierarchy({
    byteReader,
    strings,
    prepared,
    relationshipGraphBuilder,
    selectionRelationshipIndex,
    relationshipSchemaVersion,
    yieldIfNeeded,
    onProgress,
    onDiagnostic,
    logPhase,
}: BuildColumnarEntitiesParams): Promise<{
    entityTable: ReturnType<EntityTableBuilder['build']>;
    hierarchyRelGraph: ReturnType<RelationshipGraphBuilder['build']>;
}> {
    const {
        getTypeUpper,
        spatialRefs,
        geometryRefs,
        relationshipRefs,
        typeObjectRefs,
        otherRelevantRefs,
        groupRefs,
    } = prepared;

    // Create entity table builder with EXACT capacity (not totalEntities which
    // includes millions of geometry-representation entities we don't store).
    // For a 14M entity file, this reduces allocation from ~546MB to ~20MB.
    const relevantCount = spatialRefs.length + geometryRefs.length + typeObjectRefs.length
        + relationshipRefs.length + groupRefs.length + otherRelevantRefs.length;
    const entityTableBuilder = new EntityTableBuilder(relevantCount, strings);

    // === TARGETED PARSING using batch byte-level extraction ===
    // Keep the source text alongside the identity fields while each record is resident.
    const rootText = createRootTextReader(relationshipSchemaVersion);
    onProgress?.({ phase: 'parsing entities', percent: 10 });

    const extractor = new EntityExtractor(byteReader);

    // Spatial entities: small count, use extractEntity for full accuracy.
    // `name` stays `undefined` for a STEP `$` rather than defaulting to
    // '', distinct from an explicit empty string (#4930).
    const parsedEntityData = new Map<number, { globalId: string; name: string | undefined; description?: string; objectType?: string }>();
    for (const ref of spatialRefs) {
        const entity = extractor.extractEntity(ref);
        if (entity) {
            const attrs = entity.attributes || [];
            const root = extractRootAttributesFromEntity(entity);
            parsedEntityData.set(ref.expressId, {
                globalId: root.globalId,
                name: typeof attrs[2] === 'string' && !isDerivedAttr(attrs, 2) ? attrs[2] : undefined,
                description: root.description,
                objectType: root.objectType,
            });
        }
    }
    logPhase('spatial entities');

    await yieldIfNeeded();

    // Group family (IfcZone / IfcSystem / IfcDistributionSystem / ...): small
    // count, full extract so we can resolve Name + LongName + ObjectType for
    // the group label. Name is often empty on these: the human label lives
    // in LongName (IfcZone/IfcDistributionSystem), so fall back to it, and
    // keep ObjectType (e.g. a system designation) for richer display. (#1075)
    const groupExtra = new Map<number, { description: string; objectType: string }>();
    for (const ref of groupRefs) {
        const entity = extractor.extractEntity(ref);
        if (!entity) continue;
        const root = extractRootAttributesFromEntity(entity);
        const longName = pickLongName(entity);
        parsedEntityData.set(ref.expressId, {
            globalId: root.globalId,
            name: root.name || longName,
        });
        groupExtra.set(ref.expressId, { description: root.description, objectType: root.objectType });
    }
    logPhase('group entities');

    await yieldIfNeeded();

    const attr6IsRepresentationCache = new Map<string, boolean>();
    const hasOwnRepresentationSlot = (typeUpper: string): boolean => {
        let cached = attr6IsRepresentationCache.get(typeUpper);
        if (cached === undefined) {
            cached = hasRepresentationSlotAt6(typeUpper);
            attr6IsRepresentationCache.set(typeUpper, cached);
        }
        return cached;
    };

    // Geometry + type object + other relevant entities: on a blocked source,
    // read all three buckets + hasRepresentation in ONE file-offset-sorted sweep.
    onProgress?.({ phase: 'parsing geometry names', percent: 12 });
    let blockedGeomHasRep: Uint8Array | undefined;
    let blockedOtherHasRep: Uint8Array | undefined;
    if (!(byteReader instanceof Uint8Array)) {
        const merged = await batchExtractRootMetadataFromBlockedSource(
            byteReader, geometryRefs, typeObjectRefs, otherRelevantRefs,
            hasOwnRepresentationSlot, getTypeUpper, rootText, yieldIfNeeded,
        );
        for (const [id, data] of merged.metadata) parsedEntityData.set(id, data);
        blockedGeomHasRep = merged.geomHasRep;
        blockedOtherHasRep = merged.otherHasRep;
        logPhase('batch blocked root metadata');
    } else {
        const geomData = await batchExtractGlobalIdAndName(byteReader, geometryRefs, yieldIfNeeded, rootText);
        for (const [id, data] of geomData) parsedEntityData.set(id, data);

        await yieldIfNeeded();

        const typeData = await batchExtractGlobalIdAndName(byteReader, typeObjectRefs, yieldIfNeeded, rootText);
        for (const [id, data] of typeData) parsedEntityData.set(id, data);
        logPhase('batch geom GlobalId+Name');

        await yieldIfNeeded();

        // Other relevant products (IfcSpatialZone, IfcVirtualElement, IfcGrid,
        // IfcAnnotation, ...): batch GlobalId+Name so they show their Name in the
        // hierarchy / lists instead of nothing. Previously these were added to
        // the EntityTable with an empty name (parsedEntityData never covered
        // this bucket), so e.g. IfcSpatialZone listed without a label. (#1075)
        const otherData = await batchExtractGlobalIdAndName(byteReader, otherRelevantRefs, yieldIfNeeded, rootText);
        for (const [id, data] of otherData) parsedEntityData.set(id, data);
        logPhase('batch other-relevant GlobalId+Name');
    }

    await yieldIfNeeded();

    // Relationships: byte-level scanning (numbers only, no TextDecoder)
    onProgress?.({ phase: 'parsing relationships', percent: 20 });

    for (let i = 0; i < relationshipRefs.length; i++) {
        if ((i & 0x3FF) === 0) await yieldIfNeeded();
        const ref = relationshipRefs[i];
        const typeUpper = getTypeUpper(ref.type);
        const rel = extractRelFastFromSource(byteReader, ref.byteOffset, ref.byteLength, typeUpper, relationshipSchemaVersion);
        if (typeUpper === 'IFCRELDEFINESBYTYPE') indexTypeRelationship(selectionRelationshipIndex, ref.expressId, rel?.relatedObjects, rel ? [rel.relatingObject] : undefined);
        if (rel) {
            const relType = REL_TYPE_MAP[typeUpper];
            if (relType) {
                for (const targetId of rel.relatedObjects) {
                    relationshipGraphBuilder.addEdge(rel.relatingObject, targetId, relType, ref.expressId);
                }
            }
            // A second, distinct edge for STEP classes REL_TYPE_MAP folds
            // into a broader bucket (IfcRelNests -> also Nests,
            // IfcRelAssignsToGroupByFactor -> also AssignsToGroupByFactor)
            // so a caller can ask for exactly that class without losing
            // any existing consumer of the broader one (#4205).
            const secondaryRelType = SECONDARY_REL_TYPE_MAP[typeUpper];
            if (secondaryRelType) {
                for (const targetId of rel.relatedObjects) {
                    relationshipGraphBuilder.addEdge(rel.relatingObject, targetId, secondaryRelType, ref.expressId);
                }
            }
        }
    }

    logPhase('byte-level relationships');

    // === BUILD ENTITY TABLE from categorized arrays ===
    // Instead of iterating ALL 4.4M entityRefs, iterate only categorized arrays
    // (~100K-200K total). This eliminates a 200-300ms loop over 4.4M items.
    onProgress?.({ phase: 'building entities', percent: 30 });

    // Both table readers fold an absent GlobalId into ''. Inspect the original
    // token only for those rows, and only on classes with a GlobalId (#16153).
    const missing = { count: 0, examples: [] as number[] };
    const empty = { count: 0, examples: [] as number[] };
    const rowFor = (ref: EntityRef) => {
        const row = parsedEntityData.get(ref.expressId);
        if (row?.globalId === '' && isRootDescendantType(ref.type)) {
            const raw = extractor.extractAttribute(ref, 0);
            if (raw === null || raw === '') {
                const group = raw === null ? missing : empty;
                group.count++;
                if (group.examples.length < 10) group.examples.push(ref.expressId);
            }
        }
        return row;
    };

    // Helper to add entities with pre-parsed data
    const addEntityBatch = (refs: EntityRef[], hasGeometry: boolean, isType: boolean) => {
        for (const ref of refs) {
            const entityData = rowFor(ref);
            entityTableBuilder.add(
                ref.expressId,
                ref.type,
                entityData?.globalId || '',
                entityData?.name,
                entityData?.description ?? '',
                entityData?.objectType ?? '',
                hasGeometry,
                isType
            );
        }
    };

    // #4666 / #4725 review: HAS_GEOMETRY must answer for THIS entity's
    // own Representation attribute, not merely its class or which
    // bucket categorisation routed it to.
    // Deliberately three separate inline loops (spatialRefs, geometryRefs,
    // otherRelevantRefs) rather than a named closure capturing `byteReader`
    // (see #2183 GC-liveness requirement).
    for (const ref of spatialRefs) {
        const entityData = rowFor(ref);
        entityTableBuilder.add(
            ref.expressId,
            ref.type,
            entityData?.globalId || '',
            entityData?.name,
            entityData?.description ?? '',
            entityData?.objectType ?? '',
            hasOwnRepresentationSlot(getTypeUpper(ref.type))
                && hasAttrValueAtFromSource(byteReader, ref.byteOffset, ref.byteLength, 6),
            false
        );
    }
    for (let i = 0; i < geometryRefs.length; i++) {
        const ref = geometryRefs[i];
        const entityData = rowFor(ref);
        entityTableBuilder.add(
            ref.expressId,
            ref.type,
            entityData?.globalId || '',
            entityData?.name,
            entityData?.description ?? '',
            entityData?.objectType ?? '',
            blockedGeomHasRep !== undefined
                ? blockedGeomHasRep[i] === 1
                : (hasOwnRepresentationSlot(getTypeUpper(ref.type))
                    && hasAttrValueAtFromSource(byteReader, ref.byteOffset, ref.byteLength, 6)),
            false
        );
    }
    addEntityBatch(typeObjectRefs, false, true);
    addEntityBatch(relationshipRefs, false, false);
    for (let i = 0; i < otherRelevantRefs.length; i++) {
        const ref = otherRelevantRefs[i];
        const entityData = rowFor(ref);
        entityTableBuilder.add(
            ref.expressId,
            ref.type,
            entityData?.globalId || '',
            entityData?.name,
            entityData?.description ?? '',
            entityData?.objectType ?? '',
            blockedOtherHasRep !== undefined
                ? blockedOtherHasRep[i] === 1
                : (hasOwnRepresentationSlot(getTypeUpper(ref.type))
                    && hasAttrValueAtFromSource(byteReader, ref.byteOffset, ref.byteLength, 6)),
            false
        );
    }
    // Groups also carry ObjectType (the system designation) for display (#1075).
    for (const ref of groupRefs) {
        const entityData = rowFor(ref);
        const extra = groupExtra.get(ref.expressId);
        entityTableBuilder.add(
            ref.expressId,
            ref.type,
            entityData?.globalId || '',
            entityData?.name,
            extra?.description || '',
            extra?.objectType || '',
            false,
            false
        );
    }
    for (const [kind, group] of [['missing', missing], ['empty', empty]] as const) {
        if (!group.count) continue;
        const ids = group.examples.map((id) => '#' + id).join(', ');
        const message = `${kind} GlobalId on ${group.count} record(s): ${ids}${group.count > group.examples.length ? ', …' : ''}`;
        console.warn(`[IfcParser] ${message}`);
        onDiagnostic?.(message);
    }
    logPhase('add entity batches');

    const entityTable = entityTableBuilder.build();
    logPhase('entity table build()');

    // Keep the early spatial graph small. Type-owned definition row IDs are
    // indexed below in the same byte pass needed for the final graph.
    const hierarchyRelGraph = relationshipGraphBuilder.build();
    logPhase('hierarchy rel graph build()');

    return { entityTable, hierarchyRelGraph };
}
