/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker-safe columnar store builder.
 *
 * Builds the columnar tables, spatial hierarchy, relationship graph, and
 * on-demand ID maps without importing the main-thread on-demand property
 * and quantity extractors. Non-worker callers (`parseColumnarInput`) attach
 * those closures on top of the returned store; the parser worker only
 * serializes the raw columns back to the host.
 */

import { assertParsedSourceEntities, warnEmptyRecovery } from './empty-step-input.js';
import { newSelectionRelationshipIndex } from './selection-relationship-index.js';
import { indexPropertyRelationships } from './index-property-relationships.js';
import { buildColumnarEntitiesAndHierarchy } from './columnar-entity-table.js';
import { SpatialHierarchyBuilder } from './spatial-hierarchy-builder.js';
import { resolveLengthUnit } from './unit-extractor.js';
import { prepareColumnarEntities, type ColumnarEntityInput } from './columnar-entity-preparation.js';
import { collectRepeatedExpressIdUnreadRecords, formatRepeatedExpressIdDiagnostic } from './repeated-express-ids.js';
import { scanColumnarEntitiesCore, type EntityScanOptions, type WorkerScanFn } from './entity-scanner-core.js';
import {
    StringTable, PropertyTableBuilder, QuantityTableBuilder, RelationshipGraphBuilder, RelationshipType,
    createLogger, yieldToEventLoop, type SpatialHierarchy,
} from '@ifc-lite/data';
import { entityAccessors } from './entity-source.js';
import type { EntityByIdIndex } from './columnar-parser-indexes.js';
import { extractPropertyRelFastFromSource } from './columnar-source-read.js';
import { parseSourceHeader } from './source-header.js';
import { detectSchemaVersion, ifc4x4DraftIdentifier } from './schema-family.js';
import { startPropertyReports } from './property-reports.js';
import { keepReportsIn, refusedMessage, reportedUnreadRecords } from './record-width.js';
import { contiguousSourceBytes, isSourceBytes, type IfcSourceBytes } from './source-bytes.js';
import type { IfcDataStore } from './columnar-parser.js';
import { pushUnreadRecord, stripScanPrefix, type UnreadRecord } from './unread-records.js';

export interface ColumnarParseOptions {
    onProgress?: (progress: { phase: string; percent: number }) => void;
    onDiagnostic?: (message: string) => void;
    yieldIntervalMs?: number;
    deferPropertyAtomIndex?: boolean;
    lazyIndexes?: boolean;
    onSpatialReady?: (partialStore: IfcDataStore) => void;
}

const parseLiteLog = createLogger('parseLite');
const parserScanLog = createLogger('IfcParser');

/** Appends `ref` to `map.get(objId)`, skipping a repeat: these maps win over the deduped graph (#3760/#3782). */
function addOnDemandRef(map: Map<number, number[]>, objId: number, ref: number): void {
    const list = map.get(objId) ?? map.set(objId, []).get(objId)!;
    if (!list.includes(ref)) list.push(ref);
}

/** Build the columnar data store without attaching main-thread on-demand property/quantity closures. */
export async function buildColumnarStore(
    buffer: ArrayBuffer | SharedArrayBuffer | IfcSourceBytes,
    input: ColumnarEntityInput,
    options: ColumnarParseOptions = {},
    initialScanWarnings: readonly string[] = [],
    initialUnreadRecords: readonly UnreadRecord[] = [],
): Promise<IfcDataStore> {
    const startTime = performance.now();
    const scanWarnings = [...initialScanWarnings];
    const unreadRecords = [...initialUnreadRecords];
    // Unwrap resident IfcSourceBytes onto the contiguous Uint8Array fast path
    // (avoids per-entity slices and SAB TextDecoder hazards while keeping the
    // original accessor for store.source below).
    const byteReader: Uint8Array | IfcSourceBytes = isSourceBytes(buffer)
        ? (buffer.isResident ? buffer.materialize() : buffer)
        : new Uint8Array(buffer);
    const reported = new Set<number>();
    keepReportsIn(byteReader, reported);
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
        // Phase timings are telemetry, not output: `onDiagnostic` is the
        // structured channel and `IFC_DEBUG` is the console one.
        parseLiteLog.debug(`${name}: ${elapsed}ms`);
        emitDiagnostic(`${name}: ${elapsed}ms`);
        phaseStart = now;
    };

    options.onProgress?.({ phase: 'building', percent: 0 });

    // Capture verbatim HEADER fields so a round-trip export can reproduce
    // the source FILE_DESCRIPTION items + exact FILE_SCHEMA token instead
    // of regenerating a fresh ifc-lite header.
    const sourceHeader = parseSourceHeader(headerBytes);

    // Schema version comes from that header's FILE_SCHEMA declaration, not
    // from a substring scan of the raw bytes (#3278).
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
    // streaming callbacks can fire.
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

    const prepared = await prepareColumnarEntities(input, options.deferPropertyAtomIndex === true, yieldIfNeeded, options.lazyIndexes === true, byteReader);
    if (prepared.repeatedExpressIds) {
        const message = formatRepeatedExpressIdDiagnostic(prepared.repeatedExpressIds);
        scanWarnings.push(message);
        unreadRecords.push(...collectRepeatedExpressIdUnreadRecords(input, prepared.repeatedExpressIds));
        console.warn(`[IfcParser] ${message}`);
        emitDiagnostic(message);
    }
    const { getTypeUpper, spatialRefs, geometryRefs, relationshipRefs, propertyRelRefs,
        propertySetIds, quantitySetIds, associationRelRefs, typeObjectRefs, otherRelevantRefs, groupRefs } = prepared;
    logPhase(`categorize ${totalEntities} → spatial:${spatialRefs.length} geom:${geometryRefs.length} rel:${relationshipRefs.length} propRel:${propertyRelRefs.length} propContainers:${propertySetIds.size + quantitySetIds.size} propAtoms:${prepared.propertyAtomCount} assocRel:${associationRelRefs.length} type:${typeObjectRefs.length} group:${groupRefs.length} other:${otherRelevantRefs.length}`);
    emitDiagnostic(`index input: indexedRefs=${prepared.indexedCount} deferredPropertyAtoms=${options.deferPropertyAtomIndex ? prepared.propertyAtomCount : 0}`);
    const compactByIdIndex = await prepared.buildPrimaryIndex();
    const byType = prepared.buildByType(compactByIdIndex);
    logPhase('compact entity index');

    const entityIndex = {
        byId: compactByIdIndex as EntityByIdIndex,
        byType,
    };

    const { entityTable, hierarchyRelGraph } = await buildColumnarEntitiesAndHierarchy({
        byteReader,
        strings,
        prepared,
        relationshipGraphBuilder,
        selectionRelationshipIndex,
        relationshipSchemaVersion,
        yieldIfNeeded,
        onProgress: options.onProgress,
        onDiagnostic: options.onDiagnostic,
        logPhase,
    });

    // Empty property/quantity tables - use on-demand extraction instead
    const propertyTable = propertyTableBuilder.build();
    const quantityTable = quantityTableBuilder.build();

    await yieldIfNeeded();

    // === EXTRACT LENGTH UNIT SCALE ===
    options.onProgress?.({ phase: 'extracting units', percent: 85 });
    // No project is expected in an empty DATA section. Keep the usual
    // unconfirmed metadata but skip missing-project noise on empty scans.
    const { scale: lengthUnitScale, source: lengthUnitSource } = resolveLengthUnit(
        byteReader, entityIndex, undefined, totalEntities ? emitDiagnostic : undefined, totalEntities ? undefined : () => {},
    );

    // === BUILD SPATIAL HIERARCHY ===
    options.onProgress?.({ phase: 'building hierarchy', percent: 90 });

    let spatialHierarchy: SpatialHierarchy | undefined;
    if (totalEntities) {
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
    }

    // === EMIT SPATIAL HIERARCHY EARLY ===
    const { onDemandPropertyMap, onDemandQuantityMap } = await indexPropertyRelationships(
        byteReader, propertyRelRefs, { propertySetIds, quantitySetIds }, relationshipGraphBuilder, new Set(typeObjectRefs.map(ref => ref.expressId)), selectionRelationshipIndex, yieldIfNeeded);

    // ONE accessor, shared by the store field and the entity source (#2183).
    const source = isSourceBytes(buffer)
        ? buffer
        : contiguousSourceBytes(byteReader instanceof Uint8Array ? byteReader : byteReader.materialize());
    keepReportsIn(source, reported);
    const earlyStore: IfcDataStore = {
        fileSize: buffer.byteLength,
        schemaVersion,
        sourceKind: 'step',
        sourceHeader,
        entityCount: totalEntities - (prepared.repeatedExpressIds?.droppedCount ?? 0),
        parseTime: performance.now() - startTime,
        source,
        entityIndex,
        dropCensus: prepared.dropCensus,
        ...(scanWarnings.length ? { scanWarnings: [...scanWarnings] } : {}),
        ...(unreadRecords.length ? { unreadRecords: [...unreadRecords] } : {}),
        selectionRelationshipIndex: { ...selectionRelationshipIndex, missing: [...selectionRelationshipIndex.missing] },
        strings,
        entities: entityTable,
        properties: propertyTable,
        quantities: quantityTable,
        relationships: hierarchyRelGraph,
        spatialHierarchy,
        lengthUnitScale,
        lengthUnitSource,
        ...entityAccessors(() => earlyStore),
        getProperties(expressId) { return this.properties.getForEntity(expressId); },
        getQuantities(expressId) { return this.quantities.getForEntity(expressId); },
    };
    startPropertyReports(earlyStore, options.onDiagnostic);
    const importExceptional = () => import('./index-exceptional-relationships.js');
    let exceptionalModPromise: Promise<typeof import('./index-exceptional-relationships.js')> | undefined;
    // One bounded retry, matching parser.worker.ts's publisher chunk load, and clear on final failure.
    const loadExceptional = () => (exceptionalModPromise ??= importExceptional().catch(importExceptional).catch((err) => {
        exceptionalModPromise = undefined;
        throw err;
    }));
    if (selectionRelationshipIndex.unverifiedTypeRows.length > 0 || selectionRelationshipIndex.missing.length > 0) {
        const exceptional = await loadExceptional();
        await exceptional.indexExceptionalTypeCoverage(earlyStore, selectionRelationshipIndex, yieldIfNeeded);
        await exceptional.indexExceptionalSubjects(earlyStore, selectionRelationshipIndex, selectionRelationshipIndex.missing, yieldIfNeeded);
    }
    const indexedMissingCount = selectionRelationshipIndex.missing.length;
    earlyStore.selectionRelationshipIndex = { ...selectionRelationshipIndex, missing: [...selectionRelationshipIndex.missing] };
    options.onSpatialReady?.({ ...earlyStore, relationshipsPending: true }); // finalStore spreads earlyStore: unmarked

    await yieldIfNeeded(); // Let geometry process after hierarchy emission

    // === DEFERRED: Parse association relationships ===
    options.onProgress?.({ phase: 'parsing property refs', percent: 92 });
    options.onProgress?.({ phase: 'parsing associations', percent: 95 });

    const onDemandClassificationMap = new Map<number, number[]>();
    const onDemandMaterialMap = new Map<number, number[]>();
    const onDemandDocumentMap = new Map<number, number[]>();
    // Determinism rule for elements with MULTIPLE IfcRelAssociatesMaterial:
    // the map keeps EVERY association (list-valued), ordered by rel express
    // id, so list[0] (the "primary") is the RelatingMaterial of the LOWEST rel
    // express id regardless of file order, matching cache rebuild.
    const materialRelIds = new Map<number, number[]>();

    for (let i = 0; i < associationRelRefs.length; i++) {
        if ((i & 0x3FF) === 0) await yieldIfNeeded();
        const ref = associationRelRefs[i];
        const result = extractPropertyRelFastFromSource(byteReader, ref.byteOffset, ref.byteLength, true);
        if (!result) selectionRelationshipIndex.missing.push(ref.expressId);
        if (result) {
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
                    // already dedupes downstream (seenPerMaterial).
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
        ...entityAccessors(() => finalStore),
    };
    if (selectionRelationshipIndex.missing.length > indexedMissingCount) {
        const exceptional = await loadExceptional();
        await exceptional.indexExceptionalSubjects(finalStore, selectionRelationshipIndex, selectionRelationshipIndex.missing.slice(indexedMissingCount), yieldIfNeeded);
    }
    // A caller that keeps the result would keep it without the reports (#14546).
    if (reported.size > 0) {
        const message = refusedMessage(reported.size);
        scanWarnings.push(message);
        finalStore.scanWarnings = [...scanWarnings];
        const details = reportedUnreadRecords(reported);
        const overflowByType = new Map<string, UnreadRecord>();
        if (details.size > 0) {
            for (const rec of details.values()) pushUnreadRecord(unreadRecords, overflowByType, rec);
        } else {
            pushUnreadRecord(unreadRecords, overflowByType, { expressId: null, entityType: null, count: reported.size, reason: stripScanPrefix(message) });
        }
        finalStore.unreadRecords = [...unreadRecords];
        emitDiagnostic(message);
    }
    return finalStore;
}

/**
 * Scan and build a columnar store without attaching on-demand property/quantity
 * closures. Used by `parser.worker.ts`, which only transfers columnar buffers
 * and leaves main-thread accessors to `fromTransport`. Until those are attached,
 * `getProperties` / `getQuantities` read only the (empty) property and quantity
 * tables, so worker code must not rely on them.
 */
export async function scanAndBuildColumnarStore(
    buffer: ArrayBuffer | SharedArrayBuffer | IfcSourceBytes,
    options: EntityScanOptions & ColumnarParseOptions = {},
    workerScan?: WorkerScanFn,
    validationLabel?: string,
): Promise<IfcDataStore> {
    const scanWarnings: string[] = [];
    const scanOptions = {
        ...options,
        onDiagnostic(message: string) {
            if (message.startsWith('scan: ') || message.startsWith('refused: ')) scanWarnings.push(message);
            options.onDiagnostic?.(message);
        },
    };
    const { entityRefs, entityColumns, processed, elapsedMs, scanPath, unreadRecords } = await scanColumnarEntitiesCore(buffer, scanOptions, workerScan);
    parserScanLog.debug(`Fast scan: ${processed} entities in ${elapsedMs.toFixed(0)}ms (path=${scanPath})`);
    if (!(entityColumns?.expressIds.length ?? entityRefs.length)) {
        const input = isSourceBytes(buffer) ? buffer : new Uint8Array(buffer);
        if (validationLabel !== undefined) assertParsedSourceEntities({ entityCount: 0 }, input, validationLabel);
        else warnEmptyRecovery(input);
    }
    return buildColumnarStore(buffer, entityColumns ?? entityRefs, options, scanWarnings, unreadRecords ?? []);
}
