/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Parquet exporter for ara3d BOS-compatible format */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { GeometryResult } from '@ifc-lite/geometry';
import { renderFrameCoordinateSpace, renderFrameYupToWorldMatrix } from '@ifc-lite/geometry/world-frame';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcTypeEnum, EntityFlags, IFC_ENTITY_NAMES, exactTypeName } from '@ifc-lite/data';
import { getEffectiveEntityIndex, type EffectiveEntityIndex } from './effective-index.js';
import { parquetSpatialRows } from './parquet-spatial-rows.js';
import { columnsToParquet } from './columns-to-parquet.js';
import { PARQUET_UINT32_COLUMNS } from './parquet-uint32-columns.js';
import { writePropertiesOnDemand, writeQuantitiesOnDemand } from './parquet-exporter-ondemand.js';
import { propertyValueTypeToString, quantityTypeToString } from './parquet-type-strings.js';
import { appendCreatedParquetEntityRows } from './parquet-created-entity-rows.js';
import { parquetRelationshipRows } from './parquet-relationship-rows.js';

export interface ParquetExportOptions {
    includeGeometry?: boolean;
}

/**
 * Export to ara3d BIM Open Schema compatible Parquet files.
 * Creates a .bos archive (ZIP of Parquet files).
 */
export class ParquetExporter {
    private store: IfcDataStore;
    private geometryResult?: GeometryResult;
    private mutationView: MutablePropertyView | null;

    /**
     * `mutationView` is OPTIONAL: existing `new ParquetExporter(store)` callers
     * (README example, `tests/integration.test.ts`) keep working unchanged and
     * keep exporting the source model as parsed.
     *
     * When supplied, tombstoned entities and rows that reference them are
     * dropped from every table (#2046), and overlay-created entities are
     * appended to `Entities.parquet`. Relationship rows resolve authored
     * records and edited endpoints; property and quantity rows resolve live
     * overlays. Geometry payload edits remain a separate gap.
     */
    constructor(store: IfcDataStore, geometryResult?: GeometryResult, mutationView?: MutablePropertyView) {
        this.store = store;
        this.geometryResult = geometryResult;
        this.mutationView = mutationView ?? null;
    }

    /**
     * The one authority for "does this entity still exist", overlay first —
     * mirrors `StepExporter`/`Ifc5Exporter` (see `effective-index.ts`).
     * `null` when no overlay was supplied, so every writer below takes the
     * unfiltered fast path.
     */
    private getEffective(): EffectiveEntityIndex | null {
        if (!this.mutationView) return null;
        // Derived per call, never memoised. The overlay is a LIVE view the
        // caller still holds: caching it here made a second export replay the
        // first one's deletion set. `ParquetExporter` has no in-repo callers,
        // so external usage IS the contract and "construct once, export, edit,
        // export again" is ordinary — there is no call site we control that
        // would make staleness unreachable. (#2111 review)
        return getEffectiveEntityIndex(this.store, this.mutationView, true);
    }

    /**
     * Export full model to .bos archive.
     */
    async exportBOS(options: ParquetExportOptions = {}): Promise<Uint8Array> {
        const files = new Map<string, Uint8Array>();

        // Non-geometry files
        files.set('Entities.parquet', await this.writeEntities());
        let propertyCount = 0;
        files.set('Properties.parquet', await this.writeProperties(count => { propertyCount = count; }));
        files.set('Quantities.parquet', await this.writeQuantities());
        const effective = this.getEffective();
        const relationshipRows = parquetRelationshipRows(this.store, this.mutationView, effective);
        files.set('Relationships.parquet', await this.toParquet(relationshipRows));
        files.set('Strings.parquet', await this.writeStrings());

        // Geometry files (if available)
        if (options.includeGeometry !== false && this.geometryResult) {
            files.set('VertexBuffer.parquet', await this.writeVertexBuffer());
            files.set('IndexBuffer.parquet', await this.writeIndexBuffer());
            files.set('Meshes.parquet', await this.writeMeshes());
        }

        // Spatial hierarchy
        if (this.store.spatialHierarchy || effective) {
            files.set('SpatialHierarchy.parquet', await this.writeSpatialHierarchy(relationshipRows, effective));
        }

        // Metadata
        files.set('Metadata.json', this.writeMetadata(new Set(relationshipRows.RelId).size, propertyCount, options.includeGeometry !== false));

        return this.createZipArchive(files);
    }

    /**
     * Export individual Parquet file.
     */
    async exportTable(tableName: string): Promise<Uint8Array> {
        switch (tableName) {
            case 'entities': return this.writeEntities();
            case 'properties': return this.writeProperties();
            case 'quantities': return this.writeQuantities();
            case 'relationships': return this.writeRelationships();
            case 'strings': return this.writeStrings();
            case 'vertices': return this.writeVertexBuffer();
            case 'indices': return this.writeIndexBuffer();
            case 'meshes': return this.writeMeshes();
            default: throw new Error(`Unknown table: ${tableName}`);
        }
    }

    // ═══════════════════════════════════════════════════════════════
    // ENTITY DATA
    // ═══════════════════════════════════════════════════════════════

    private async writeEntities(): Promise<Uint8Array> {
        const { entities, strings } = this.store;
        const effective = this.getEffective();

        const expressId = Array.from(entities.expressId);
        const columns = {
            ExpressId: expressId,
            GlobalId: mapTypedArray(entities.globalId, i => strings.get(i)),
            Name: mapTypedArray(entities.name, i => strings.get(i)),
            Description: mapTypedArray(entities.description, i => strings.get(i)),
            // Overlay-aware: a `setEntityType` retype changes what
            // StepExporter/Ifc5Exporter write for this entity's class
            // (step-exporter.ts effectiveType = typeMut?.newType ?? entity.type);
            // this column now asks the same `effective` index instead of reading
            // the pre-retype `entities.typeEnum` unconditionally, so a
            // retyped-then-exported row no longer disagrees with those two
            // exporters.
            //
            // The unretyped name comes from `exactTypeName`, not `getTypeName`
            // and not from re-deriving PascalCase out of `typeEnum` through
            // IFC_ENTITY_NAMES (lossy; already went stale once, #2319).
            // `getTypeName` resolves through `IfcTypeEnum`, which coalesces
            // class names so the viewer's scope chips group one per family —
            // so this column named an `IFCDOORSTANDARDCASE` line `IfcDoor`,
            // disagreeing with StepExporter, which re-emits classes verbatim.
            // `@ifc-lite/data`'s exact-type-name.ts lists the coalesced set.
            //
            // `typeOf` answers for EVERY indexed entity, not only retyped ones,
            // so it cannot be the source for untouched rows. Override only when
            // the overlay actually DISAGREES with the parsed class.
            Type: expressId.map((id) => {
                const source = exactTypeName(entities, id);
                const effectiveType = effective?.typeOf(id);
                if (effectiveType === undefined || effectiveType === source.toUpperCase()) {
                    return source;
                }
                return IFC_ENTITY_NAMES[effectiveType] ?? effectiveType;
            }),
            ObjectType: mapTypedArray(entities.objectType, i => strings.get(i)),
            HasGeometry: mapTypedArray(entities.flags, f => (f & EntityFlags.HAS_GEOMETRY) !== 0),
            IsType: mapTypedArray(entities.flags, f => (f & EntityFlags.IS_TYPE) !== 0),
            ContainedInStorey: Array.from(entities.containedInStorey),
            DefinedByType: Array.from(entities.definedByType),
            GeometryIndex: Array.from(entities.geometryIndex),
        };
        appendCreatedParquetEntityRows(columns, this.store, this.mutationView, effective);
        // Source rows retain their columnar order; live creations follow in
        // allocation order. Tombstones are filtered from both domains.
        const keep = effective ? columns.ExpressId.map((id) => !effective.isDeleted(id)) : null;
        return this.toParquet(filterColumns(columns, keep));
    }

    private async writeProperties(onCount?: (count: number) => void): Promise<Uint8Array> {
        const { properties, strings } = this.store;
        const effective = this.getEffective();

        if (this.mutationView) {
            const onDemand = properties.entityId.length === 0;
            return writePropertiesOnDemand(
                this.store, effective, this.mutationView,
                onDemand ? this.store.onDemandPropertyMap?.keys() ?? [] : properties.entityIndex.keys(),
                onDemand ? id => this.store.getProperties(id) : id => properties.getForEntity(id),
                onCount,
            );
        }

        // `IfcParser.parseColumnar` (the sole parse path every real caller of
        // this exporter goes through — `packages/parser`'s `parseLite`) never
        // populates `store.properties`: it builds a `PropertyTableBuilder` but
        // never calls `.add()` on it, relying instead on lazy per-entity
        // extraction via `onDemandPropertyMap` + `store.getProperties()`
        // (`extractPropertiesOnDemand`, re-parsing the source buffer on
        // access). Reading `store.properties` directly here — the bulk table
        // — silently wrote a zero-row `Properties.parquet` for every model
        // parsed the normal way, geometry/relationships/entities tables full
        // alongside it. `store.properties` only carries real rows when a
        // caller builds a store some other way (e.g. hand-built fixtures in
        // this file's own tests). Route through the on-demand path first;
        // fall back to the bulk table when it was actually populated.
        if (properties.entityId.length === 0 && this.store.onDemandPropertyMap && this.store.onDemandPropertyMap.size > 0) {
            return writePropertiesOnDemand(this.store, effective, null, undefined, undefined, onCount);
        }

        const entityId = Array.from(properties.entityId);
        // A property row belongs to the entity named in its own EntityId
        // column, not to its own row index — filter on that, not on ExpressId.
        const keep = effective ? entityId.map((id) => !effective.isDeleted(id)) : null;
        onCount?.(keep ? keep.filter(Boolean).length : entityId.length);

        return this.toParquet(filterColumns({
            EntityId: entityId,
            PsetName: mapTypedArray(properties.psetName, i => strings.get(i)),
            PsetGlobalId: mapTypedArray(properties.psetGlobalId, i => strings.get(i)),
            PropName: mapTypedArray(properties.propName, i => strings.get(i)),
            PropType: mapTypedArray(properties.propType, t => propertyValueTypeToString(t)),
            ValueString: mapTypedArray(properties.valueString, i => i >= 0 && i < strings.count ? strings.get(i) : null),
            ValueReal: Array.from(properties.valueReal),
            ValueInt: Array.from(properties.valueInt),
            ValueBool: mapTypedArray(properties.valueBool, v => v === 255 ? null : v === 1),
        }, keep), new Set(['ValueReal']));
    }

    private async writeQuantities(): Promise<Uint8Array> {
        const { quantities, strings } = this.store;
        const effective = this.getEffective();

        if (this.mutationView) {
            const onDemand = quantities.entityId.length === 0;
            return writeQuantitiesOnDemand(
                this.store, effective, this.mutationView,
                onDemand ? this.store.onDemandQuantityMap?.keys() ?? [] : quantities.entityIndex.keys(),
                onDemand ? id => this.store.getQuantities(id) : id => quantities.getForEntity(id),
            );
        }

        // Same gap as `writeProperties`: `store.quantities` is only ever
        // populated when a caller bulk-builds it directly (this file's own
        // tests); the real `parseColumnar` path leaves it empty and serves
        // quantities lazily through `onDemandQuantityMap` +
        // `store.getQuantities()`.
        if (quantities.entityId.length === 0 && this.store.onDemandQuantityMap && this.store.onDemandQuantityMap.size > 0) {
            return writeQuantitiesOnDemand(this.store, effective);
        }

        const entityId = Array.from(quantities.entityId);
        const keep = effective ? entityId.map((id) => !effective.isDeleted(id)) : null;

        return this.toParquet(filterColumns({
            EntityId: entityId,
            QsetName: mapTypedArray(quantities.qsetName, i => strings.get(i)),
            QuantityName: mapTypedArray(quantities.quantityName, i => strings.get(i)),
            QuantityType: mapTypedArray(quantities.quantityType, t => quantityTypeToString(t)),
            Value: Array.from(quantities.value),
            Formula: mapTypedArray(quantities.formula, i => i > 0 ? strings.get(i) : null),
        }, keep), new Set(['Value']));
    }

    private async writeRelationships(): Promise<Uint8Array> {
        return this.toParquet(parquetRelationshipRows(this.store, this.mutationView, this.getEffective()));
    }

    private async writeStrings(): Promise<Uint8Array> {
        const { strings } = this.store;

        const indices = new Array(strings.count);
        for (let i = 0; i < strings.count; i++) {
            indices[i] = i;
        }

        return this.toParquet({
            Index: indices,
            Value: strings.getAll(),
        });
    }

    // ═══════════════════════════════════════════════════════════════
    // GEOMETRY DATA (ara3d G3D compatible)
    // ═══════════════════════════════════════════════════════════════

    private async writeVertexBuffer(): Promise<Uint8Array> {
        if (!this.geometryResult) {
            throw new Error('Geometry result not available');
        }

        const effective = this.getEffective();

        // Collect all positions and normals from meshes
        const allPositions: number[] = [];
        const allNormals: number[] = [];

        for (const mesh of this.geometryResult.meshes) {
            // Same predicate as writeEntities/writeMeshes: a tombstoned
            // entity's geometry is not a row in Entities.parquet either, so
            // leaving its vertices here would let VertexBuffer.parquet name
            // (via Meshes.VertexStart/VertexCount) an entity no other table
            // has.
            if (effective?.isDeleted(mesh.expressId)) continue;
            // Positions are in the element's local frame (world = origin + position).
            // The BOS columnar layout has no transform column, so bake the per-mesh
            // origin into the world vertices. Normals are origin-invariant. No-op
            // when origin is absent/[0,0,0].
            const o = mesh.origin;
            if (o && (o[0] !== 0 || o[1] !== 0 || o[2] !== 0)) {
                const p = mesh.positions;
                for (let i = 0; i < p.length; i += 3) {
                    allPositions.push(p[i] + o[0], p[i + 1] + o[1], p[i + 2] + o[2]);
                }
            } else {
                allPositions.push(...Array.from(mesh.positions));
            }
            allNormals.push(...Array.from(mesh.normals));
        }

        const vertexCount = allPositions.length / 3;

        // Columnar layout (X[], Y[], Z[] instead of [x,y,z, x,y,z])
        const x = new Float32Array(vertexCount);
        const y = new Float32Array(vertexCount);
        const z = new Float32Array(vertexCount);
        const nx = new Float32Array(vertexCount);
        const ny = new Float32Array(vertexCount);
        const nz = new Float32Array(vertexCount);

        for (let i = 0; i < vertexCount; i++) {
            x[i] = allPositions[i * 3];
            y[i] = allPositions[i * 3 + 1];
            z[i] = allPositions[i * 3 + 2];
            nx[i] = allNormals[i * 3];
            ny[i] = allNormals[i * 3 + 1];
            nz[i] = allNormals[i * 3 + 2];
        }

        return this.toParquet({
            X: Array.from(x),
            Y: Array.from(y),
            Z: Array.from(z),
            NormalX: Array.from(nx),
            NormalY: Array.from(ny),
            NormalZ: Array.from(nz),
        });
    }

    private async writeIndexBuffer(): Promise<Uint8Array> {
        if (!this.geometryResult) {
            throw new Error('Geometry result not available');
        }

        const effective = this.getEffective();

        // Collect all indices from meshes
        const allIndices: number[] = [];
        for (const mesh of this.geometryResult.meshes) {
            if (effective?.isDeleted(mesh.expressId)) continue;
            allIndices.push(...Array.from(mesh.indices));
        }

        const triangleCount = allIndices.length / 3;

        const i0 = new Uint32Array(triangleCount);
        const i1 = new Uint32Array(triangleCount);
        const i2 = new Uint32Array(triangleCount);

        for (let i = 0; i < triangleCount; i++) {
            i0[i] = allIndices[i * 3];
            i1[i] = allIndices[i * 3 + 1];
            i2[i] = allIndices[i * 3 + 2];
        }

        return this.toParquet({ Index0: Array.from(i0), Index1: Array.from(i1), Index2: Array.from(i2) });
    }

    private async writeMeshes(): Promise<Uint8Array> {
        if (!this.geometryResult) {
            throw new Error('Geometry result not available');
        }

        const meshes = this.geometryResult.meshes;
        const effective = this.getEffective();
        const expressIds: number[] = [];
        const vertexStarts: number[] = [];
        const vertexCounts: number[] = [];
        const indexStarts: number[] = [];
        const indexCounts: number[] = [];

        let vertexOffset = 0;
        let indexOffset = 0;

        for (const mesh of meshes) {
            // Must match writeVertexBuffer/writeIndexBuffer's skip exactly —
            // those two accumulate the offsets this loop reports, so a mesh
            // dropped there but kept here (or vice versa) would misalign
            // every subsequent VertexStart/IndexStart.
            if (effective?.isDeleted(mesh.expressId)) continue;
            expressIds.push(mesh.expressId);
            vertexStarts.push(vertexOffset);
            vertexCounts.push(mesh.positions.length / 3);
            indexStarts.push(indexOffset);
            indexCounts.push(mesh.indices.length);

            vertexOffset += mesh.positions.length / 3;
            indexOffset += mesh.indices.length;
        }

        return this.toParquet({
            ExpressId: expressIds,
            VertexStart: vertexStarts,
            VertexCount: vertexCounts,
            IndexStart: indexStarts,
            IndexCount: indexCounts,
        });
    }

    private async writeSpatialHierarchy(
        relationships: ReturnType<typeof parquetRelationshipRows>,
        effective: EffectiveEntityIndex | null,
    ): Promise<Uint8Array> {
        if (effective) {
            const rows = parquetSpatialRows(relationships, effective);
            return this.toParquet({
                ElementId: rows.map(r => r.ElementId),
                StoreyId: rows.map(r => r.StoreyId),
                BuildingId: rows.map(r => r.BuildingId),
                SiteId: rows.map(r => r.SiteId),
                SpaceId: rows.map(r => r.SpaceId),
            });
        }

        if (!this.store.spatialHierarchy) {
            throw new Error('Spatial hierarchy not available');
        }

        const rows: Array<{
            ElementId: number;
            StoreyId: number;
            BuildingId: number;
            SiteId: number;
            SpaceId: number;
        }> = [];

        const { spatialHierarchy } = this.store;

        // Build lookup maps for fast parent access
        const storeyToBuilding = new Map<number, number>();
        const buildingToSite = new Map<number, number>();

        // Traverse hierarchy to build parent maps
        const traverse = (node: typeof spatialHierarchy.project, parentBuilding?: number, parentSite?: number): void => {
            if (node.type === IfcTypeEnum.IfcBuilding) {
                parentBuilding = node.expressId;
                if (parentSite !== undefined) {
                    buildingToSite.set(node.expressId, parentSite);
                }
            } else if (node.type === IfcTypeEnum.IfcSite) {
                parentSite = node.expressId;
            } else if (node.type === IfcTypeEnum.IfcBuildingStorey) {
                if (parentBuilding !== undefined) {
                    storeyToBuilding.set(node.expressId, parentBuilding);
                }
            }

            for (const child of node.children) {
                traverse(child, parentBuilding, parentSite);
            }
        };

        traverse(spatialHierarchy.project);

        // @raw-entity-enumeration-ok source-only branch: a supplied mutationView takes the effective relationship-row path above
        for (const [storeyId, elementIds] of spatialHierarchy.byStorey) {
            const buildingId = storeyToBuilding.get(storeyId) ?? -1;
            const siteId = buildingId >= 0 ? (buildingToSite.get(buildingId) ?? -1) : -1;

            for (const elementId of elementIds) {
                // Check if element is in a space by iterating bySpace
                let spaceId = -1;
                // @raw-entity-enumeration-ok source-only branch: live sessions return before this parsed hierarchy walk
                for (const [sid, spaceElementIds] of spatialHierarchy.bySpace) {
                    if (spaceElementIds.includes(elementId)) {
                        spaceId = sid;
                        break;
                    }
                }

                rows.push({
                    ElementId: elementId,
                    StoreyId: storeyId,
                    BuildingId: buildingId,
                    SiteId: siteId,
                    SpaceId: spaceId,
                });
            }
        }

        return this.toParquet({
            ElementId: rows.map(r => r.ElementId),
            StoreyId: rows.map(r => r.StoreyId),
            BuildingId: rows.map(r => r.BuildingId),
            SiteId: rows.map(r => r.SiteId),
            SpaceId: rows.map(r => r.SpaceId),
        });
    }

    private writeMetadata(relationshipCount: number, propertyCount: number, geometryWritten: boolean): Uint8Array {
        const metadata: Record<string, unknown> = {
            version: '2.0.0',
            generator: 'IFC-Lite',
            sourceFile: {
                size: this.store.fileSize,
                schema: this.store.schemaVersion,
                entityCount: this.store.entityCount,
            },
            export: {
                timestamp: new Date().toISOString(),
                format: 'ara3d-bos-compatible',
            },
            statistics: {
                meshCount: this.geometryResult?.meshes.length ?? 0,
                vertexCount: this.geometryResult ? this.geometryResult.totalVertices : 0,
                triangleCount: this.geometryResult ? this.geometryResult.totalTriangles : 0,
                propertyCount,
                relationshipCount, // distinct exported IfcRel records, not raw edges (#3760/#4205)
            },
        };

        if (geometryWritten && this.geometryResult) {
            // The vertex columns are the viewer's render-frame meshes (Y-up,
            // RTC-shifted), not IFC world. Say so, with the way back, in the
            // same keys the Rust BOS writer uses (`parquet_bos.rs`): `world =
            // M * [x, y, z, 1]`, M column-major f64 in IFC Z-up metres. The
            // basis swap is folded into M, so `vertexAxes` is informational (#7734).
            const frame = this.geometryResult.coordinateInfo;
            metadata.meshCoordinateSpace = renderFrameCoordinateSpace(frame);
            metadata.vertexAxes = 'y_up';
            metadata.worldTransform = renderFrameYupToWorldMatrix(frame);
        }

        return new TextEncoder().encode(JSON.stringify(metadata, null, 2));
    }

    // ═══════════════════════════════════════════════════════════════
    // UTILITIES
    // ═══════════════════════════════════════════════════════════════

    private async toParquet(columns: Record<string, readonly unknown[]>, floatColumns?: Set<string>): Promise<Uint8Array> {
        return columnsToParquet(columns, floatColumns, PARQUET_UINT32_COLUMNS);
    }

    // fflate, not JSZip: JSZip writes "version needed to extract" 1.0 on
    // DEFLATE entries, where the ZIP APPNOTE requires 2.0 (#3612).
    private async createZipArchive(files: Map<string, Uint8Array>): Promise<Uint8Array> {
        const { zipSync } = await import('fflate');
        // Entry names are file names with an extension, never integer-like
        // keys, so the object keeps the Map's insertion order. zipSync rather
        // than async `zip`, which starts uncapped workers (see bcf writer-archive).
        return zipSync(Object.fromEntries(files), { level: 6 });
    }
}

// Helper functions
function mapTypedArray<T extends TypedArray, R>(arr: T, fn: (v: number) => R): R[] {
    const result: R[] = new Array(arr.length);
    for (let i = 0; i < arr.length; i++) {
        result[i] = fn(arr[i]);
    }
    return result;
}

type TypedArray = Float32Array | Float64Array | Int32Array | Uint32Array | Uint16Array | Uint8Array;

/**
 * Drop row `i` from every column when `keep[i]` is false. `keep === null`
 * (no overlay supplied) is the identity — returns `columns` unchanged so the
 * no-overlay export path allocates nothing extra.
 */
function filterColumns<T extends Record<string, unknown[]>>(columns: T, keep: boolean[] | null): T {
    if (!keep) return columns;
    const out = {} as T;
    for (const key of Object.keys(columns) as Array<keyof T>) {
        out[key] = (columns[key] as unknown[]).filter((_, i) => keep[i]) as T[keyof T];
    }
    return out;
}

// Kept exported under its original name here (moved to `parquet-type-strings.ts`
// so the on-demand writers can share it without importing this file): unused
// in-repo from this path, but was public surface before the split, so keep it.
export { quantityTypeToString as QuantityTypeToString } from './parquet-type-strings.js';
