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
import { batchExtractRootMetadata } from './columnar-parser-attributes.js';
import {
    batchExtractRootMetadataFromBlockedSource,
    extractRelFastFromSource,
    hasAttrValueAtFromSource,
} from './columnar-source-read.js';
import type { IfcSourceBytes } from './source-bytes.js';
import { extractRootAttributesFromEntity, getRootAttrIndices, pickLongName } from './columnar-parser-root-attributes.js';
import { getAttributeNamesAcrossSchemas } from './ifc-schema.js';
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
    // Uses 2 TextDecoder.decode() calls total for ALL entity GlobalIds/Names
    // (instead of per-entity calls), and pure byte scanning for relationships.
    onProgress?.({ phase: 'parsing entities', percent: 10 });

    const extractor = new EntityExtractor(byteReader);

    // Spatial entities: small count, use extractEntity for full accuracy.
    // `name` stays `undefined` for a STEP `$` rather than defaulting to
    // '', distinct from an explicit empty string (#4930).
    const parsedEntityData = new Map<number, {
        globalId: string;
        name: string | undefined;
        description?: string;
        objectType?: string;
        hasRepresentation?: boolean;
    }>();
    for (const ref of spatialRefs) {
        const entity = extractor.extractEntity(ref);
        if (entity) {
            const attrs = entity.attributes || [];
            const idx = getRootAttrIndices(entity.type, relationshipSchemaVersion);
            const readStr = (slot: number): string | undefined => {
                if (slot < 0) return undefined;
                const raw = attrs[slot];
                return typeof raw === 'string' ? raw : undefined;
            };
            parsedEntityData.set(ref.expressId, {
                globalId: readStr(idx.known ? idx.globalId : 0) ?? '',
                name: readStr(idx.known ? idx.name : 2),
                description: readStr(idx.known ? idx.description : 3) ?? '',
                objectType: readStr(idx.known ? idx.objectType : 4) ?? '',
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
        const root = extractRootAttributesFromEntity(entity, relationshipSchemaVersion);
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
            cached = getAttributeNamesAcrossSchemas(typeUpper)[6] === 'Representation';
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
            hasOwnRepresentationSlot, getTypeUpper, yieldIfNeeded, relationshipSchemaVersion,
        );
        for (const [id, data] of merged.metadata) parsedEntityData.set(id, data);
        blockedGeomHasRep = merged.geomHasRep;
        blockedOtherHasRep = merged.otherHasRep;
        logPhase('batch blocked root metadata');
    } else {
        const geomData = await batchExtractRootMetadata(byteReader, geometryRefs, yieldIfNeeded, relationshipSchemaVersion);
        for (const [id, data] of geomData) parsedEntityData.set(id, data);

        await yieldIfNeeded();

        const typeData = await batchExtractRootMetadata(byteReader, typeObjectRefs, yieldIfNeeded, relationshipSchemaVersion);
        for (const [id, data] of typeData) parsedEntityData.set(id, data);
        logPhase('batch geom GlobalId+Name');

        await yieldIfNeeded();

        // Other relevant products (IfcSpatialZone, IfcVirtualElement, IfcGrid,
        // IfcAnnotation, ...): batch GlobalId+Name so they show their Name in the
        // hierarchy / lists instead of nothing. Previously these were added to
        // the EntityTable with an empty name (parsedEntityData never covered
        // this bucket), so e.g. IfcSpatialZone listed without a label. (#1075)
        const otherData = await batchExtractRootMetadata(byteReader, otherRelevantRefs, yieldIfNeeded, relationshipSchemaVersion);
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

    // Helper to add entities with pre-parsed data
    const addEntityBatch = (refs: EntityRef[], hasGeometry: boolean, isType: boolean) => {
        for (const ref of refs) {
            const entityData = parsedEntityData.get(ref.expressId);
            entityTableBuilder.add(
                ref.expressId,
                ref.type,
                entityData?.globalId || '',
                entityData?.name,
                entityData?.description || '',
                entityData?.objectType || '',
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
        const entityData = parsedEntityData.get(ref.expressId);
        entityTableBuilder.add(
            ref.expressId,
            ref.type,
            entityData?.globalId || '',
            entityData?.name,
            entityData?.description || '',
            entityData?.objectType || '',
            hasOwnRepresentationSlot(getTypeUpper(ref.type))
                && hasAttrValueAtFromSource(byteReader, ref.byteOffset, ref.byteLength, 6),
            false
        );
    }
    for (let i = 0; i < geometryRefs.length; i++) {
        const ref = geometryRefs[i];
        const entityData = parsedEntityData.get(ref.expressId);
        entityTableBuilder.add(
            ref.expressId,
            ref.type,
            entityData?.globalId || '',
            entityData?.name,
            entityData?.description || '',
            entityData?.objectType || '',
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
        const entityData = parsedEntityData.get(ref.expressId);
        entityTableBuilder.add(
            ref.expressId,
            ref.type,
            entityData?.globalId || '',
            entityData?.name,
            entityData?.description || '',
            entityData?.objectType || '',
            blockedOtherHasRep !== undefined
                ? blockedOtherHasRep[i] === 1
                : (hasOwnRepresentationSlot(getTypeUpper(ref.type))
                    && hasAttrValueAtFromSource(byteReader, ref.byteOffset, ref.byteLength, 6)),
            false
        );
    }
    // Groups carry Description + ObjectType (the system designation), which
    // the shared addEntityBatch drops as ''. Add them with the extra fields
    // so the Properties title / lists / lens can surface them. (#1075)
    for (const ref of groupRefs) {
        const entityData = parsedEntityData.get(ref.expressId);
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
    logPhase('add entity batches');

    const entityTable = entityTableBuilder.build();
    logPhase('entity table build()');

    // Keep the early spatial graph small. Type-owned definition row IDs are
    // indexed below in the same byte pass needed for the final graph.
    const hierarchyRelGraph = relationshipGraphBuilder.build();
    logPhase('hierarchy rel graph build()');

    return { entityTable, hierarchyRelGraph };
}
