/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Columnar parser - builds columnar data structures
 *
 * OPTIMIZED: Single-pass extraction for maximum performance
 * Instead of multiple passes through entities, we extract everything in ONE loop.
 */

import { isTypeObjectEntity, readPropertySets } from './current-property-sets.js';
import { extractTypeEntityOwnProperties } from './on-demand-extractors.js';
import type { GeoreferenceInfo } from './georef-extractor.js';
import type { EntityRef } from './types.js';
import type { LengthUnitSource } from './unit-extractor.js';
import type { ExtractedProperty } from './property-value-parser.js';
import type { CollectedQuantity } from './quantity-collect.js';
import { readEntityQuantities } from './current-occurrence-quantities.js';
import type { MetadataReadView } from './effective-metadata-record.js';
import type { ColumnarEntityInput } from './columnar-entity-preparation.js';
import type { DropCensus } from './drop-census.js';
import type { UnreadRecord } from './unread-records.js';
import type {
    StringTable,
    EntityTableBuilder,
    PropertyTableBuilder,
    RelationshipGraphBuilder,
    QuantityTable,
    PropertySet,
    QuantitySet,
    IfcStoreBase,
    DerivedEntities,
} from '@ifc-lite/data';
import type { EntityByIdIndex } from './columnar-parser-indexes.js';
import type { IfcSourceBytes } from './source-bytes.js';
import { buildColumnarStore, type ColumnarParseOptions } from './columnar-store-builder.js';
// Re-exported: part of the package's public on-demand-extraction surface
// (see packages/parser/src/index.ts).
import {
    ensureLiveSchemaFallback,
    extractEntityAttributesOnDemand,
    extractAllEntityAttributes,
    getRawNamedAttributes,
    extractRootAttributesFromEntity,
} from './columnar-parser-root-attributes.js';
export {
    extractEntityAttributesOnDemand,
    extractAllEntityAttributes,
    getRawNamedAttributes,
    extractRootAttributesFromEntity,
};

// Re-export interfaces/types from extracted modules for public API compatibility
export type { EntityByIdIndex } from './columnar-parser-indexes.js';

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
    /** Record scan diagnostics retained for checks on this model, including worker loads. */
    scanWarnings?: readonly string[];
    /** Structured unread/skipped/refused record metadata for class-scoped checks. */
    unreadRecords?: readonly UnreadRecord[];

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
    /** The store has no usable project length unit (e.g. server refused or omitted `length_unit_scale`), so exports must not assume metres (#15311). */
    lengthUnitUnknown?: true;
    /** IFCX: table rows the file does not state as such (see `DerivedEntities`); export writes the file's classes. */
    derivedEntities?: DerivedEntities;
    /** Immutable pre-extracted georeferencing for stores without STEP resource rows. */
    georeferencing?: GeoreferenceInfo | null;
    /** What the file itself states, where a shared room replaced `georeferencing` with the value its members edited. */
    sourceGeoreferencing?: GeoreferenceInfo | null;
}

/** The `getProperties` and `getQuantities` functions made here, with the map that decides what each one reads. */
const parserReaders = new WeakMap<object, Map<number, number[]> | undefined>();

/** Whether `reader` was made here for a store with this map: not a host's replacement, nor the reader of another store. */
export function isParserReaderOf(reader: unknown, map: Map<number, number[]> | undefined): boolean {
    return typeof reader === 'function' && parserReaders.has(reader) && parserReaders.get(reader) === map;
}

/** Attach main-thread on-demand property/quantity readers to a store built by `buildColumnarStore`. */
export function attachOnDemandReadAccessors(store: IfcDataStore): IfcDataStore {
    // Same contract as before the split: the maps captured here decide, reads go through `this`.
    const { onDemandPropertyMap, onDemandQuantityMap } = store;
    const getProperties = function getProperties(this: IfcDataStore, expressId: number) {
        if (onDemandPropertyMap && onDemandPropertyMap.size > 0) return extractPropertiesOnDemand(this, expressId) as PropertySet[];
        if (this.source.length > 0 && this.properties.count === 0 && isTypeObjectEntity(this, expressId)) {
            return extractTypeEntityOwnProperties(this, expressId) as PropertySet[];
        }
        return this.properties.getForEntity(expressId);
    };
    const getQuantities = function getQuantities(this: IfcDataStore, expressId: number) {
        if (onDemandQuantityMap && onDemandQuantityMap.size > 0) return extractQuantitiesOnDemand(this, expressId) as QuantitySet[];
        return this.quantities.getForEntity(expressId);
    };
    parserReaders.set(getProperties, onDemandPropertyMap).set(getQuantities, onDemandQuantityMap);
    store.getProperties = getProperties;
    store.getQuantities = getQuantities;
    return store;
}

/** Internal implementation for non-worker columnar parses with on-demand property/quantity accessors. */
async function parseColumnarInput(
    buffer: ArrayBuffer | SharedArrayBuffer | IfcSourceBytes,
    input: ColumnarEntityInput,
    options: ColumnarParseOptions = {},
): Promise<IfcDataStore> {
    ensureLiveSchemaFallback();
    return attachOnDemandReadAccessors(await buildColumnarStore(buffer, input, options));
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
        return readEntityQuantities(store, entityId, view);
    }
}

type ExtractedSets = Array<{ name: string; globalId?: string; properties: Array<ExtractedProperty>; predefined?: true }>;

/**
 * Standalone on-demand property extractor
 * Can be used outside ColumnarParser class
 *
 * With `options.asked`, ordinary sets whose name it refuses are passed over before their members are
 * decoded. Other sets that it refuses can still be listed, so the caller compares the names again.
 */
export function extractPropertiesOnDemand(
    store: IfcDataStore, entityId: number, view: MetadataReadView | undefined, occurrenceId: number | undefined, options: { asked?: (setName: string) => boolean } | undefined,
): ExtractedSets;
/** All sets. This form stays last, for `bind` and `Parameters` take the last one, and `map` may pass an index after the occurrence. */
export function extractPropertiesOnDemand(store: IfcDataStore, entityId: number, view?: MetadataReadView, occurrenceId?: number): ExtractedSets;
export function extractPropertiesOnDemand(
    store: IfcDataStore, entityId: number, view?: MetadataReadView, occurrenceId = entityId, options?: { asked?: (setName: string) => boolean },
): ExtractedSets {
    return readPropertySets(store, entityId, view, occurrenceId, options?.asked);
}
export { extractPredefinedPropertySetNames, extractPredefinedPropertySetRefs } from './current-property-sets.js';
export type { PredefinedPropertySetRef } from './predefined-property-set.js';

/** Standalone on-demand quantity extractor, usable outside the ColumnarParser class. */
export function extractQuantitiesOnDemand(
    store: IfcDataStore,
    entityId: number,
    view?: MetadataReadView
): Array<{ name: string; globalId?: string; quantities: CollectedQuantity[] }> {
    return readEntityQuantities(store, entityId, view);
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
    extractPsetsFromIds,
    extractPsetMemberRows,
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
} from './on-demand-extractors.js';
