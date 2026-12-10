/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Columnar parser - builds columnar data structures
 *
 * OPTIMIZED: Single-pass extraction for maximum performance
 * Instead of multiple passes through entities, we extract everything in ONE loop.
 */

import { readPropertySets } from './current-property-sets.js';
import { newSelectionRelationshipIndex, indexTypeRelationship } from './selection-relationship-index.js';
import { indexExceptionalTypeCoverage, indexExceptionalSubjects } from './index-exceptional-relationships.js';
import { indexPropertyRelationships } from './index-property-relationships.js';
import type { GeoreferenceInfo } from './georef-extractor.js';
import type { EntityRef } from './types.js';
import { SpatialHierarchyBuilder } from './spatial-hierarchy-builder.js';
import { EntityExtractor } from './entity-extractor.js';
import { resolveLengthUnit, type LengthUnitSource } from './unit-extractor.js';
import type { ExtractedProperty } from './property-value-parser.js';
import type { CollectedQuantity } from './quantity-collect.js';
import { readOccurrenceQuantities } from './current-occurrence-quantities.js';
import type { MetadataReadView } from './effective-metadata-record.js';
import { prepareColumnarEntities, type ColumnarEntityInput } from './columnar-entity-preparation.js';
import type { DropCensus } from './drop-census.js';
import {
    StringTable,
    EntityTableBuilder,
    PropertyTableBuilder,
    QuantityTableBuilder,
    RelationshipGraphBuilder,
    RelationshipType,
    createLogger,
    yieldToEventLoop,
} from '@ifc-lite/data';
import type { SpatialHierarchy, QuantityTable, PropertySet, QuantitySet, IfcStoreBase, DerivedEntities } from '@ifc-lite/data';
import { BufferEntitySource } from './entity-source.js';
import {
    REL_TYPE_MAP,
    SECONDARY_REL_TYPE_MAP,
} from './columnar-parser-indexes.js';
import { batchExtractGlobalIdAndName } from './columnar-parser-attributes.js';
import {
    batchExtractRootMetadataFromBlockedSource,
    extractPropertyRelFastFromSource,
    extractRelFastFromSource,
    hasAttrValueAtFromSource,
} from './columnar-source-read.js';
import { parseSourceHeader } from './source-header.js';
import { detectSchemaVersion, ifc4x4DraftIdentifier } from './schema-family.js';

import type { EntityByIdIndex } from './columnar-parser-indexes.js';

import { contiguousSourceBytes, isSourceBytes, type IfcSourceBytes } from './source-bytes.js';
import { extractRootAttributesFromEntity, pickLongName } from './columnar-parser-root-attributes.js';
import { getAttributeNamesAcrossSchemas } from './ifc-schema.js';
// Re-exported: part of the package's public on-demand-extraction surface
// (see packages/parser/src/index.ts).
export {
    extractEntityAttributesOnDemand,
    extractAllEntityAttributes,
    getRawNamedAttributes,
    extractRootAttributesFromEntity,
} from './columnar-parser-root-attributes.js';

// Re-export interfaces/types from extracted modules for public API compatibility
export type { SpatialIndex, EntityByIdIndex } from './columnar-parser-indexes.js';

/** Appends `ref` to `map.get(objId)`, skipping a repeat — these maps win over the deduped graph (#3760/#3782). */
function addOnDemandRef(map: Map<number, number[]>, objId: number, ref: number): void {
    const list = map.get(objId) ?? map.set(objId, []).get(objId)!;
    if (!list.includes(ref)) list.push(ref);
}

export interface IfcDataStore extends IfcStoreBase {
    parseTime: number;

    /**
     * The IFC source bytes, behind an accessor rather than a resident
     * `Uint8Array` (#2183). Read ranges with `slice`/`decodeUtf8`; use
     * `withMaterialized` for the genuine whole-file consumers, and
     * `toTransferable()` to hand it to a worker without materialising here.
     *
     * `byteLength === 0` is a supported state (server-parsed, synthetic, GLB,
     * point-cloud), and `length` is aliased so existing presence guards keep
     * their meaning.
     */
    source: IfcSourceBytes;
    entityIndex: { byId: EntityByIdIndex; byType: Map<string, number[]> };
    deferredEntityIndex?: EntityByIdIndex;

    /**
     * Semantic drop census (#4208): per-class scanned/retained counts, the
     * classes the categoriser skipped, classes unknown to the schema
     * registry, and IFCREL* classes seen but not indexed as relationship
     * edges. Always present after a parse — its absence (not a zero count)
     * is what means "the census did not run".
     */
    dropCensus?: DropCensus;

    strings: StringTable;
    entities: ReturnType<EntityTableBuilder['build']>;
    properties: ReturnType<PropertyTableBuilder['build']>;
    quantities: QuantityTable;
    relationships: ReturnType<RelationshipGraphBuilder['build']>;
    /** Only on the store `onSpatialReady` emits: `relationships` holds the hierarchy and typing edges, no
     * IfcRelDefinesByProperties or association edges yet. Never on a completed or cache-restored store (#9192). */
    relationshipsPending?: true;

    /**
     * On-demand property lookup: entityId -> array of property set expressIds
     * Used for fast single-entity property access without pre-building property tables.
     * Use extractPropertiesOnDemand() with this map for instant property retrieval.
     */
    onDemandPropertyMap?: Map<number, number[]>;

    /**
     * On-demand quantity lookup: entityId -> array of quantity set expressIds
     * Used for fast single-entity quantity access without pre-building quantity tables.
     * Use extractQuantitiesOnDemand() with this map for instant quantity retrieval.
     */
    onDemandQuantityMap?: Map<number, number[]>;

    /**
     * On-demand classification lookup: entityId -> array of IfcClassificationReference expressIds
     * Built from IfcRelAssociatesClassification relationships during parsing.
     */
    onDemandClassificationMap?: Map<number, number[]>;
    /** Pre-resolved classification attrs, server-parsed path only — #3955. */
    resolvedClassifications?: Map<number, import('./classification-resolver.js').ClassificationInfo[]>;

    /**
     * On-demand material lookup: entityId -> associated material definition expressIds.
     * Built from IfcRelAssociatesMaterial relationships during parsing.
     * Each value is the expressId of IfcMaterial, IfcMaterialLayerSet,
     * IfcMaterialProfileSet, IfcMaterialConstituentSet, IfcMaterialList, or a
     * *Usage. The value is a LIST so a second IfcRelAssociatesMaterial targeting
     * the same element (valid in the wild) is preserved rather than last-wins
     * overwritten — the model-wide usage index depends on seeing every one.
     */
    onDemandMaterialMap?: Map<number, number[]>;
    resolvedMaterials?: Map<number, Map<number, import('./material-resolver.js').MaterialInfo>>;
    /**
     * On-demand document lookup: entityId -> array of IfcDocumentReference/IfcDocumentInformation expressIds
     * Built from IfcRelAssociatesDocument relationships during parsing.
     */
    onDemandDocumentMap?: Map<number, number[]>;

    /** Project length-unit scale to SI metres, avoiding repeat unit-graph parsing. */
    lengthUnitScale?: number;
    /** Whether `lengthUnitScale` was declared by the first IFCPROJECT or is the assumed metre (#7395); absent when not parsed from STEP here. */
    lengthUnitSource?: LengthUnitSource;
    /** IFCX: table rows the file does not state as such (see `DerivedEntities`); export writes the file's classes. */
    derivedEntities?: DerivedEntities;
    /** Immutable pre-extracted georeferencing for stores without STEP resource rows. */
    georeferencing?: GeoreferenceInfo | null;
}

const parseLiteLog = createLogger('parseLite');

/** Internal implementation shared by public refs and parser-worker columns. */
export async function parseColumnarInput(
        buffer: ArrayBuffer | SharedArrayBuffer | IfcSourceBytes,
        input: ColumnarEntityInput,
        options: {
            onProgress?: (progress: { phase: string; percent: number }) => void;
            onDiagnostic?: (message: string) => void;
            yieldIntervalMs?: number;
            deferPropertyAtomIndex?: boolean;
            lazyIndexes?: boolean;
            onSpatialReady?: (partialStore: IfcDataStore) => void;
        } = {}
    ): Promise<IfcDataStore> {
        const startTime = performance.now();
        // Unwrap resident IfcSourceBytes onto the contiguous Uint8Array fast path
        // (avoids per-entity slices and SAB TextDecoder hazards while keeping the
        // original accessor for store.source below).
        const byteReader: Uint8Array | IfcSourceBytes = isSourceBytes(buffer)
            ? (buffer.isResident ? buffer.materialize() : buffer)
            : new Uint8Array(buffer);
        const headerBytes = byteReader instanceof Uint8Array
            ? byteReader
            : byteReader.slice(0, Math.min(byteReader.byteLength, 256 * 1024));
        const totalEntities = Array.isArray(input) ? input.length : input.expressIds.length;

        // Phase timing for performance telemetry
        let phaseStart = startTime;
        const emitDiagnostic = (message: string) => {
            options.onDiagnostic?.(message);
        };
        const logPhase = (name: string) => {
            const now = performance.now();
            const elapsed = Math.round(now - phaseStart);
            // Phase timings are telemetry, not output: a consumer of the published
            // package got 14 unconditional console lines per parse, and a CLI
            // command emitting JSON got them interleaved into stdout. `onDiagnostic`
            // is the structured channel; `IFC_DEBUG` is the console one.
            parseLiteLog.debug(`${name}: ${elapsed}ms`);
            emitDiagnostic(`${name}: ${elapsed}ms`);
            phaseStart = now;
        };

        options.onProgress?.({ phase: 'building', percent: 0 });

        // Capture verbatim HEADER fields so a round-trip export can reproduce
        // the source FILE_DESCRIPTION items + exact FILE_SCHEMA token instead
        // of regenerating a fresh ifc-lite header. Cheap: the scan stops at the
        // header's ENDSEC, so the DATA section is never touched.
        const sourceHeader = parseSourceHeader(headerBytes);

        // Schema version comes from that header's FILE_SCHEMA declaration, not
        // from a substring scan of the raw bytes — exporter product names in
        // FILE_NAME free text carry schema tokens too (issue #3278).
        const schemaVersion = detectSchemaVersion(headerBytes, sourceHeader);
        const draft = ifc4x4DraftIdentifier(sourceHeader);
        if (draft !== undefined) {
            emitDiagnostic(`schema: FILE_SCHEMA '${draft}' is an IFC 4.4 draft, read with the IFC4X3 schema; IFC 4.4-only entities and attributes are not modelled`);
        }
        // Headerless synthetic inputs historically accepted the union of the
        // bundled schemas. Keep that compatibility while real IFC files use
        // their declared schema's relationship layouts.
        const relationshipSchemaVersion = sourceHeader
            ? schemaVersion
            : undefined;

        // Initialize builders (entity table capacity set after categorization below)
        const strings = new StringTable();
        const propertyTableBuilder = new PropertyTableBuilder(strings);
        const quantityTableBuilder = new QuantityTableBuilder(strings);
        const relationshipGraphBuilder = new RelationshipGraphBuilder();
        const selectionRelationshipIndex = newSelectionRelationshipIndex();

        logPhase('init builders');

        // Time-based yielding: yield to the main thread every ~80ms so geometry
        // streaming callbacks can fire. This limits main-thread blocking to short
        // bursts that don't starve geometry, while adding minimal overhead (~15 yields
        // × ~1ms each ≈ 15ms total over the full parse).
        const YIELD_INTERVAL_MS = Math.max(16, options.yieldIntervalMs ?? 80);
        let lastYieldTime = performance.now();
        const yieldIfNeeded = async () => {
            const now = performance.now();
            if (now - lastYieldTime >= YIELD_INTERVAL_MS) {
                await yieldToEventLoop();
                lastYieldTime = performance.now();
            }
        };

        emitDiagnostic(`parseLite start: totalEntities=${totalEntities} yieldInterval=${YIELD_INTERVAL_MS}ms`);

        const prepared = await prepareColumnarEntities(input, options.deferPropertyAtomIndex === true, yieldIfNeeded, options.lazyIndexes === true);
        const { getTypeUpper, spatialRefs, geometryRefs, relationshipRefs, propertyRelRefs,
            propertySetIds, quantitySetIds, associationRelRefs, typeObjectRefs, otherRelevantRefs, groupRefs } = prepared;
        logPhase(`categorize ${totalEntities} → spatial:${spatialRefs.length} geom:${geometryRefs.length} rel:${relationshipRefs.length} propRel:${propertyRelRefs.length} propContainers:${propertySetIds.size + quantitySetIds.size} propAtoms:${prepared.propertyAtomCount} assocRel:${associationRelRefs.length} type:${typeObjectRefs.length} group:${groupRefs.length} other:${otherRelevantRefs.length}`);
        emitDiagnostic(`index input: indexedRefs=${prepared.indexedCount} deferredPropertyAtoms=${options.deferPropertyAtomIndex ? prepared.propertyAtomCount : 0}`);
        const compactByIdIndex = await prepared.buildPrimaryIndex();
        const byType = prepared.buildByType(compactByIdIndex);
        logPhase('compact entity index');

        // Create entity table builder with EXACT capacity (not totalEntities which
        // includes millions of geometry-representation entities we don't store).
        // For a 14M entity file, this reduces allocation from ~546MB to ~20MB.
        const relevantCount = spatialRefs.length + geometryRefs.length + typeObjectRefs.length
            + relationshipRefs.length + groupRefs.length + otherRelevantRefs.length;
        const entityTableBuilder = new EntityTableBuilder(relevantCount, strings);

        const entityIndex = {
            byId: compactByIdIndex as EntityByIdIndex,
            byType,
        };

        // === TARGETED PARSING using batch byte-level extraction ===
        // Uses 2 TextDecoder.decode() calls total for ALL entity GlobalIds/Names
        // (instead of per-entity calls), and pure byte scanning for relationships.
        options.onProgress?.({ phase: 'parsing entities', percent: 10 });

        const extractor = new EntityExtractor(byteReader);

        // Spatial entities: small count, use extractEntity for full accuracy.
        // `name` stays `undefined` for a STEP `$` rather than defaulting to
        // '', distinct from an explicit empty string (#4930).
        const parsedEntityData = new Map<number, { globalId: string; name: string | undefined; hasRepresentation?: boolean }>();
        for (const ref of spatialRefs) {
            const entity = extractor.extractEntity(ref);
            if (entity) {
                const attrs = entity.attributes || [];
                parsedEntityData.set(ref.expressId, {
                    globalId: typeof attrs[0] === 'string' ? attrs[0] : '',
                    name: typeof attrs[2] === 'string' ? attrs[2] : undefined,
                });
            }
        }
        logPhase('spatial entities');

        await yieldIfNeeded();

        // Group family (IfcZone / IfcSystem / IfcDistributionSystem / …): small
        // count, full extract so we can resolve Name + LongName + ObjectType for
        // the group label. Name is often empty on these — the human label lives
        // in LongName (IfcZone/IfcDistributionSystem) — so fall back to it, and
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
                cached = getAttributeNamesAcrossSchemas(typeUpper)[6] === 'Representation';
                attr6IsRepresentationCache.set(typeUpper, cached);
            }
            return cached;
        };

        // Geometry + type object + other relevant entities: on a blocked source,
        // read all three buckets + hasRepresentation in ONE file-offset-sorted sweep.
        options.onProgress?.({ phase: 'parsing geometry names', percent: 12 });
        let blockedGeomHasRep: Uint8Array | undefined;
        let blockedOtherHasRep: Uint8Array | undefined;
        if (!(byteReader instanceof Uint8Array)) {
            const merged = await batchExtractRootMetadataFromBlockedSource(
                byteReader, geometryRefs, typeObjectRefs, otherRelevantRefs,
                hasOwnRepresentationSlot, getTypeUpper, yieldIfNeeded,
            );
            for (const [id, data] of merged.metadata) parsedEntityData.set(id, data);
            blockedGeomHasRep = merged.geomHasRep;
            blockedOtherHasRep = merged.otherHasRep;
            logPhase('batch blocked root metadata');
        } else {
            const geomData = await batchExtractGlobalIdAndName(byteReader, geometryRefs, yieldIfNeeded);
            for (const [id, data] of geomData) parsedEntityData.set(id, data);

            await yieldIfNeeded();

            const typeData = await batchExtractGlobalIdAndName(byteReader, typeObjectRefs, yieldIfNeeded);
            for (const [id, data] of typeData) parsedEntityData.set(id, data);
            logPhase('batch geom GlobalId+Name');

            await yieldIfNeeded();

            // Other relevant products (IfcSpatialZone, IfcVirtualElement, IfcGrid,
            // IfcAnnotation, …): batch GlobalId+Name so they show their Name in the
            // hierarchy / lists instead of nothing. Previously these were added to
            // the EntityTable with an empty name (parsedEntityData never covered
            // this bucket), so e.g. IfcSpatialZone listed without a label. (#1075)
            const otherData = await batchExtractGlobalIdAndName(byteReader, otherRelevantRefs, yieldIfNeeded);
            for (const [id, data] of otherData) parsedEntityData.set(id, data);
            logPhase('batch other-relevant GlobalId+Name');
        }

        await yieldIfNeeded();

        // Relationships: byte-level scanning (numbers only, no TextDecoder)
        options.onProgress?.({ phase: 'parsing relationships', percent: 20 });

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
        options.onProgress?.({ phase: 'building entities', percent: 30 });

        // Helper to add entities with pre-parsed data
        const addEntityBatch = (refs: EntityRef[], hasGeometry: boolean, isType: boolean) => {
            for (const ref of refs) {
                const entityData = parsedEntityData.get(ref.expressId);
                entityTableBuilder.add(
                    ref.expressId,
                    ref.type,
                    entityData?.globalId || '',
                    entityData?.name,
                    '', // description
                    '', // objectType
                    hasGeometry,
                    isType
                );
            }
        };

        // #4666 / #4725 review: HAS_GEOMETRY must answer for THIS entity's
        // own Representation attribute, not merely its class or which
        // bucket categorisation routed it to. GEOMETRY_TYPES/SPATIAL_TYPES/
        // the CAT_RELEVANT catch-all each bucket a mix of IfcProduct
        // descendants (which all inherit Representation at attribute index
        // 6 — see hasAttrValueAt's own doc comment) and entities that are
        // NOT IfcProduct at all: IfcProject (spatialRefs — its index 6 is
        // Phase, not Representation), and materials/units/contexts/
        // classifications/tasks/actors/etc. (otherRelevantRefs' non-product
        // helpers and generic IfcRoot catch-all). Reading buffer index 6 as
        // Representation for one of those would read the wrong attribute
        // entirely, not just answer the wrong flag.
        //
        // `hasOwnRepresentationSlot` resolves the type's ACTUAL attribute
        // name at index 6 from the schema registry (across IFC2X3/4/4X3, so
        // IFC4X3-only spatial types like IfcFacility/IfcBridge/IfcRoad —
        // outside the parser's IFC4 codegen pin — still resolve correctly)
        // instead of assuming every bucket member is an IfcProduct. Only
        // when that name really is "Representation" do we read the byte
        // value at all; every other entity (IfcProject, materials, units,
        // relationships, type objects, groups, …) keeps `false`, exactly
        // as before this PR. One cache entry per unique type name (a few
        // hundred at most), not per entity.
        //
        // Deliberately per-entity, not per-descendant: a container whose own
        // Representation is `$` but that aggregates geometry-bearing
        // children via IfcRelAggregates (e.g. an IfcRoof aggregating
        // IfcBeams, Building-Structural.ifc #196) still answers `false`
        // here. A caller that needs "does this id or its parts render
        // anything" must do that descent itself — the viewer's object-count
        // fix (#4655) already does, over the mesh set plus IfcRelAggregates,
        // specifically because this flag cannot answer that question.
        //
        // Deliberately three separate inline loops (spatialRefs,
        // geometryRefs, otherRelevantRefs) rather than one shared closure
        // wrapping the `hasAttrValueAtFromSource(byteReader, …)` call: a named
        // closure that captures `byteReader` shares a V8 heap context with
        // every other closure `parseColumnarInput` defines in this same
        // scope, including the ones the returned store legitimately keeps
        // alive (on-demand extraction) — which pulled the raw source buffer
        // into that shared, long-lived context and kept the ENTIRE raw
        // source buffer reachable after `compressSourceInPlace` was meant
        // to release it (caught by
        // `test/source-compression-swap.test.ts`'s GC-liveness check, #2183).
        // Reading `byteReader` directly in a plain `for` loop body, as this
        // file already did for `geometryRefs`, never allocates that shared
        // context in the first place.
        for (const ref of spatialRefs) {
            const entityData = parsedEntityData.get(ref.expressId);
            entityTableBuilder.add(
                ref.expressId,
                ref.type,
                entityData?.globalId || '',
                entityData?.name,
                '', // description
                '', // objectType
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
                '', // description
                '', // objectType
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
                '', // description
                '', // objectType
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

        // Empty property/quantity tables - use on-demand extraction instead
        const propertyTable = propertyTableBuilder.build();
        const quantityTable = quantityTableBuilder.build();

        // Keep the early spatial graph small. Type-owned definition row IDs are
        // indexed below in the same byte pass needed for the final graph.
        const hierarchyRelGraph = relationshipGraphBuilder.build();
        logPhase('hierarchy rel graph build()');

        await yieldIfNeeded();

        // === EXTRACT LENGTH UNIT SCALE ===
        options.onProgress?.({ phase: 'extracting units', percent: 85 });
        const { scale: lengthUnitScale, source: lengthUnitSource } = resolveLengthUnit(byteReader, entityIndex, undefined, emitDiagnostic); // #7395

        // === BUILD SPATIAL HIERARCHY ===
        options.onProgress?.({ phase: 'building hierarchy', percent: 90 });

        let spatialHierarchy: SpatialHierarchy | undefined;
        try {
            const hierarchyBuilder = new SpatialHierarchyBuilder();
            spatialHierarchy = hierarchyBuilder.build(
                entityTable,
                hierarchyRelGraph,
                strings,
                byteReader,
                entityIndex,
                lengthUnitScale
            );
            logPhase('spatial hierarchy');
        } catch (error) {
            console.warn('[ColumnarParser] Failed to build spatial hierarchy:', error);
        }

        // === EMIT SPATIAL HIERARCHY EARLY ===
        // The hierarchy panel can render immediately while property/association
        // parsing continues. This lets the panel appear at the same time as
        // geometry streaming completes.
        // ONE accessor, shared by the store field and the entity source.
        //
        // These used to be built separately -- `BufferEntitySource` got the raw
        // `uint8Buffer` and wrapped it in its own accessor, while `source` got
        // another. That is invisible while both are resident views over the
        // same bytes, and fatal once the source can switch to compressed
        // storage in place (#2183): `getEntity` would keep reading its private
        // resident accessor, so the original buffer would never be released and
        // the store would serve entities from one representation and properties
        // from the other. Measured: with two accessors the buffer survives GC
        // after the swap; with one it is collected.
        const { onDemandPropertyMap, onDemandQuantityMap } = await indexPropertyRelationships(
            byteReader, propertyRelRefs, { propertySetIds, quantitySetIds }, relationshipGraphBuilder, new Set(typeObjectRefs.map(ref => ref.expressId)), selectionRelationshipIndex, yieldIfNeeded);

        const source = isSourceBytes(buffer)
            ? buffer
            : contiguousSourceBytes(byteReader instanceof Uint8Array ? byteReader : byteReader.materialize());
        const entitySource = new BufferEntitySource(source, entityIndex);
        const earlyStore: IfcDataStore = {
            fileSize: buffer.byteLength,
            schemaVersion,
            sourceKind: 'step',
            sourceHeader,
            entityCount: totalEntities,
            parseTime: performance.now() - startTime,
            source,
            entityIndex,
            dropCensus: prepared.dropCensus,
            selectionRelationshipIndex: { ...selectionRelationshipIndex, missing: [...selectionRelationshipIndex.missing] },
            strings,
            entities: entityTable,
            properties: propertyTable,
            quantities: quantityTable,
            relationships: hierarchyRelGraph,
            spatialHierarchy,
            lengthUnitScale,
            lengthUnitSource,
            getEntity(expressId) { return entitySource.getEntity(expressId); },
            getEntitiesByType(typeName) { return entitySource.getEntitiesByType(typeName); },
            getProperties(expressId) { return this.properties.getForEntity(expressId); },
            getQuantities(expressId) { return this.quantities.getForEntity(expressId); },
        };
        await indexExceptionalTypeCoverage(earlyStore, selectionRelationshipIndex, yieldIfNeeded);
        await indexExceptionalSubjects(earlyStore, selectionRelationshipIndex, selectionRelationshipIndex.missing, yieldIfNeeded);
        const indexedMissingCount = selectionRelationshipIndex.missing.length;
        earlyStore.selectionRelationshipIndex = { ...selectionRelationshipIndex, missing: [...selectionRelationshipIndex.missing] };
        options.onSpatialReady?.({ ...earlyStore, relationshipsPending: true }); // finalStore spreads earlyStore: unmarked

        await yieldIfNeeded(); // Let geometry process after hierarchy emission

        // === DEFERRED: Parse association relationships ===
        // Definition rows were indexed above, once, for direct early type reads.
        options.onProgress?.({ phase: 'parsing property refs', percent: 92 });

        // Association rels: byte-level scanning, no addEdge (same reasoning as property rels)
        options.onProgress?.({ phase: 'parsing associations', percent: 95 });

        const onDemandClassificationMap = new Map<number, number[]>();
        const onDemandMaterialMap = new Map<number, number[]>();
        const onDemandDocumentMap = new Map<number, number[]>();
        // Determinism rule for elements with MULTIPLE IfcRelAssociatesMaterial:
        // the map keeps EVERY association (list-valued), ordered by rel express
        // id, so list[0] — the "primary" — is the RelatingMaterial of the
        // LOWEST rel express id regardless of file order. The cache rebuild
        // (viewer spatialHierarchy rebuildOnDemandMaps) applies the same rule
        // via edge relationshipIds, so fresh-parse and cache-load agree.
        const materialRelIds = new Map<number, number[]>();

        for (let i = 0; i < associationRelRefs.length; i++) {
            if ((i & 0x3FF) === 0) await yieldIfNeeded();
            const ref = associationRelRefs[i];
            const result = extractPropertyRelFastFromSource(byteReader, ref.byteOffset, ref.byteLength, true);
            if (!result) selectionRelationshipIndex.missing.push(ref.expressId);
            if (result) {
                // IfcRelAssociates{Material,Classification,Document}'s Relating*
                // selects are always single refs (unlike RelatingPropertyDefinition
                // above, none of IfcMaterialSelect/IfcClassificationSelect/
                // IfcDocumentSelect admit a SET alternative) — take the one entry
                // (`true` above skips a record whose relating value names more).
                const { relatedObjects, relatingDefs } = result;
                const relatingRef = relatingDefs[0];
                const typeUpper = getTypeUpper(ref.type);

                if (typeUpper === 'IFCRELASSOCIATESCLASSIFICATION') {
                    for (const objId of relatedObjects) {
                        addOnDemandRef(onDemandClassificationMap, objId, relatingRef);
                        relationshipGraphBuilder.addEdge(relatingRef, objId, RelationshipType.AssociatesClassification, ref.expressId);
                    }
                } else if (typeUpper === 'IFCRELASSOCIATESMATERIAL') {
                    for (const objId of relatedObjects) {
                        let list = onDemandMaterialMap.get(objId);
                        let relIds = materialRelIds.get(objId);
                        if (!list || !relIds) {
                            list = []; onDemandMaterialMap.set(objId, list); relIds = []; materialRelIds.set(objId, relIds);
                        }
                        // Deliberately NOT deduped (#3782 review): buildMaterialUsageIndex
                        // already dedupes downstream (seenPerMaterial), per material-fraction-and-associations.test.ts.
                        let at = relIds.length;
                        while (at > 0 && relIds[at - 1] > ref.expressId) at--;
                        relIds.splice(at, 0, ref.expressId);
                        list.splice(at, 0, relatingRef);
                        relationshipGraphBuilder.addEdge(relatingRef, objId, RelationshipType.AssociatesMaterial, ref.expressId);
                    }
                } else if (typeUpper === 'IFCRELASSOCIATESDOCUMENT') {
                    for (const objId of relatedObjects) {
                        addOnDemandRef(onDemandDocumentMap, objId, relatingRef);
                        relationshipGraphBuilder.addEdge(relatingRef, objId, RelationshipType.AssociatesDocument, ref.expressId);
                    }
                }
            }
        }

        logPhase('property+association rels');

        // Rebuild relationship graph with ALL edges (hierarchy + property + association)
        const fullRelationshipGraph = relationshipGraphBuilder.build();
        logPhase('relationship graph build()');

        let deferredEntityIndex: EntityByIdIndex | undefined;
        if (options.deferPropertyAtomIndex && prepared.propertyAtomCount > 0) {
            options.onProgress?.({ phase: 'indexing property atoms', percent: 98 });
            deferredEntityIndex = await prepared.buildDeferredIndex();
            logPhase('deferred property atom index');
        }

        const parseTime = performance.now() - startTime;
        options.onProgress?.({ phase: 'complete', percent: 100 });

        const finalStore: IfcDataStore = {
            ...earlyStore,
            selectionRelationshipIndex,
            parseTime,
            relationships: fullRelationshipGraph,
            deferredEntityIndex,
            onDemandPropertyMap,
            onDemandQuantityMap,
            onDemandClassificationMap,
            onDemandMaterialMap,
            onDemandDocumentMap,
            lengthUnitScale,
            getEntity(expressId) { return entitySource.getEntity(expressId); },
            getEntitiesByType(typeName) { return entitySource.getEntitiesByType(typeName); },
            getProperties(expressId) {
                if (onDemandPropertyMap.size > 0) return extractPropertiesOnDemand(this as IfcDataStore, expressId) as PropertySet[];
                return this.properties.getForEntity(expressId);
            },
            getQuantities(expressId) {
                if (onDemandQuantityMap.size > 0) return extractQuantitiesOnDemand(this as IfcDataStore, expressId) as QuantitySet[];
                return this.quantities.getForEntity(expressId);
            },
        };
        await indexExceptionalSubjects(finalStore, selectionRelationshipIndex, selectionRelationshipIndex.missing.slice(indexedMissingCount), yieldIfNeeded);
        return finalStore;
    }

export class ColumnarParser {
    /**
     * Parse IFC file into columnar data store
     *
     * Uses fast semicolon-based scanning with on-demand property extraction.
     * Properties are parsed lazily when accessed, not upfront.
     * This provides instant UI responsiveness even for very large files.
     */
    async parseLite(
        buffer: ArrayBuffer | SharedArrayBuffer | IfcSourceBytes,
        entityRefs: EntityRef[],
        options: {
            onProgress?: (progress: { phase: string; percent: number }) => void;
            onDiagnostic?: (message: string) => void;
            yieldIntervalMs?: number;
            deferPropertyAtomIndex?: boolean;
            onSpatialReady?: (partialStore: IfcDataStore) => void;
        } = {}
    ): Promise<IfcDataStore> {
        return parseColumnarInput(buffer, entityRefs, options);
    }

    /**
     * Extract properties for a single entity ON-DEMAND
     * Parses only what's needed from the source buffer - instant results.
     */
    extractPropertiesOnDemand(store: IfcDataStore, entityId: number, view?: MetadataReadView, occurrenceId = entityId): Array<{ name: string; globalId?: string; properties: Array<ExtractedProperty>; predefined?: true }> {
        return readPropertySets(store, entityId, view, occurrenceId);
    }

    /**
     * Extract quantities for a single entity ON-DEMAND
     * Parses only what's needed from the source buffer - instant results.
     */
    extractQuantitiesOnDemand(
        store: IfcDataStore,
        entityId: number,
        view?: MetadataReadView
    ): Array<{ name: string; globalId?: string; quantities: CollectedQuantity[] }> {
        // Use on-demand extraction if map is available (preferred for single-entity access)
        if (!store.onDemandQuantityMap || !store.source?.length) {
            // Fallback to pre-computed quantity table (e.g., server-parsed data)
            return store.quantities.getForEntity(entityId);
        }

        const qsetIds = store.onDemandQuantityMap.get(entityId);
        if (!qsetIds || qsetIds.length === 0) {
            return [];
        }

        return readOccurrenceQuantities(store, qsetIds, view);
    }
}

/**
 * Standalone on-demand property extractor
 * Can be used outside ColumnarParser class
 */
export function extractPropertiesOnDemand(
    store: IfcDataStore,
    entityId: number, view?: MetadataReadView, occurrenceId = entityId
): Array<{ name: string; globalId?: string; properties: Array<ExtractedProperty>; predefined?: true }> {
    return readPropertySets(store, entityId, view, occurrenceId);
}
export { extractPredefinedPropertySetNames } from './current-property-sets.js';

/** Standalone on-demand quantity extractor, usable outside the ColumnarParser class. */
export function extractQuantitiesOnDemand(
    store: IfcDataStore,
    entityId: number,
    view?: MetadataReadView
): Array<{ name: string; globalId?: string; quantities: CollectedQuantity[] }> {
    const parser = new ColumnarParser();
    return parser.extractQuantitiesOnDemand(store, entityId, view);
}

// Re-export on-demand extraction functions from focused module
export {
    extractClassificationsOnDemand,
    extractClassificationSystemsOnDemand,
    extractMaterialsOnDemand,
    extractAllMaterialsOnDemand,
    extractMaterialPropertiesOnDemand,
    extractMaterialPropertiesForMaterialId,
    resolveMaterialDefId,
    resolveAllMaterialDefIds,
    collectMaterialLeaves,
    buildMaterialUsageIndex,
    getMaterialDisplay,
    extractTypePropertiesOnDemand,
    extractTypeEntityOwnProperties,
    extractTypeQuantitiesOnDemand,
    extractTypeEntityOwnQuantities,
    extractDocumentsOnDemand,
    extractRelationshipsOnDemand,
    extractExactRelatedIds,
    extractGroupMembersOnDemand,
    extractGroupAssignmentFactorOnDemand,
    extractGeoreferencingOnDemand,
    parsePropertyValue,
    extractPsetsFromIds,
    extractPsetMemberRows,
    extractQsetsFromIds,
} from './on-demand-extractors.js';

export { mergeInheritedPropertySets, mergeInheritedQuantitySets } from './property-set-merge.js';

export type {
    ClassificationInfo,
    ClassificationSystemNames,
    MaterialInfo,
    MaterialLayerInfo,
    MaterialProfileInfo,
    MaterialConstituentInfo,
    MaterialPsetGroup,
    MaterialLeaf,
    MaterialUsage,
    TypePropertyInfo,
    TypeQuantityInfo,
    DocumentInfo,
    EntityRelationships,
    GroupMember,
    GeorefInfo,
} from './on-demand-extractors.js';
