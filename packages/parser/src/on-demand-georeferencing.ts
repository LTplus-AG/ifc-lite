/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The georeferencing member of the `extract*OnDemand` family. Split out of
 * on-demand-extractors.ts to keep that module under its size ratchet; the
 * behaviour is unchanged and on-demand-extractors.ts re-exports the entry
 * point, so every existing import keeps resolving.
 */

import { EntityExtractor } from './entity-extractor.js';
import { CompactEntityIndex } from './compact-entity-index.js';
import { LazyByTypeMap } from './lazy-by-type-map.js';
import type { IfcDataStore } from './columnar-parser.js';
import {
    extractIfc4Georeferencing,
    withGeoreferenceFallbacks,
    type GeoreferenceInfo,
} from './georef-extractor.js';
import { extractGeoreferenceCandidates, type GeoreferenceCandidates } from './georef-candidates.js';
import { oncePerStore } from './on-demand-cache.js';
import { georefPsetKey, georefPsetsInUse, type GeorefPsetKey } from './georef-epset.js';
import { getReference, getString } from './attribute-helpers.js';
import { mayContainGeorefName } from './georef-name-filter.js';
import { contextOwnerProject, georeferenceOwnerProject, needsProjectAngleUnit, planeAngleUnitProject, propertySetOwnerProject, propertySetsShareLengthUnit, refusedForOwnerUnits, withOwnerLengthUnit } from './georef-owner.js';
import { projectPlaneAngleUnitToDegrees } from './georef-coordinate-operation.js';
import { orderIdsByByteOffset } from './file-order.js';

/**
 * Extract georeferencing info from on-demand store (source buffer + entityIndex).
 * Bridges to the entity-based georef extractor by resolving entities lazily.
 *
 * Memoized per store. When IfcMapConversion/IfcProjectedCRS claim no georeference
 * (e.g. IFC2x3 files that carry CRS in ePSet_MapConversion) the underlying
 * scan considers every IfcPropertySet to match by name. A conservative resident
 * byte filter skips ordinary names without decoding their property lists.
 * The viewer calls this on the load/render path (ViewportContainer's Cesium-availability check), which
 * re-runs on every streamed geometry batch, so without caching the cost is
 * O(batches x propertySets) and can turn a multi-second load into minutes.
 * Caching collapses it to a single scan per store. Safe because the result is a
 * pure function of the immutable source + entityIndex; georef *edits* are layered
 * on top later in getEffectiveGeoreference(), not here.
 */
export function extractGeoreferencingOnDemand(store: IfcDataStore): GeoreferenceInfo | null {
    if (store.georeferencing !== undefined) return store.georeferencing;
    // Don't cache a not-yet-loaded store — it may gain source/entityIndex later.
    if (!store.source?.length || !store.entityIndex) return null;
    return oncePerStore(store, 'georef', () => computeGeoreferencingOnDemand(store));
}

/**
 * The later project the file's georeference belongs to when its length unit is not the file's, else `undefined`. A map
 * conversion written for that georeference converts from a context of this project, in its unit (#14634).
 */
export function laterGeoreferenceProject(store: IfcDataStore): number | undefined {
    // @raw-entity-enumeration-ok the georef reading is of the immutable source
    if ((store.entityIndex?.byType.get('IFCPROJECT')?.length ?? 0) <= 1) return undefined;
    const info = extractGeoreferencingOnDemand(store);
    return typeof info?.projectLengthUnitScale === 'number' ? georeferenceOwnerProject(store, info) : undefined;
}

/**
 * Every georeferencing source the store's file carries, losers included (see
 * {@link extractGeoreferenceCandidates}). Unlike
 * {@link extractGeoreferencingOnDemand} this always scans the property sets
 * for the IFC2x3 ePSets, because a diagnosis wants them even when the IFC4
 * entities win; so it is not memoized and does not belong on a render path.
 * Null when the store has no STEP source to read.
 */
export function extractGeoreferenceCandidatesOnDemand(store: IfcDataStore): GeoreferenceCandidates | null {
    const loaded = loadGeorefEntities(store);
    if (!loaded) return null;
    // Read before the property sets are loaded: a plane-angle operation of theirs may be in the unit of another project
    // than the entities' (#14634).
    const entities = nativeGeoreferencing(loaded);
    loaded.unreadableAngleOwner = undefined;
    loadGeorefPropertySets(store, loaded);
    const candidates = extractGeoreferenceCandidates(loaded.entities, loaded.typeMap, entities);
    const sets = candidates.ePSetMapConversion;
    if (loaded.unreadableAngleOwner === undefined || sets?.mapConversion?.operation !== 'rigidOperation') return candidates;
    const ePSetMapConversion = refusedForOwnerUnits(sets, loaded.unreadableAngleOwner, 'plane-angle');
    return { ...candidates, ePSetMapConversion, winner: entities.hasGeoreference ? entities.source : undefined };
}

/**
 * The IFC4 reading. A rigid operation of a later project whose plane-angle unit cannot be read places nothing: radians
 * are the default of a project that declares no unit, not of one whose unit is unknown (#14634).
 */
function nativeGeoreferencing(loaded: LoadedGeorefEntities): GeoreferenceInfo {
    const ifc4 = extractIfc4Georeferencing(loaded.entities, loaded.typeMap);
    const refused = loaded.unreadableAngleOwner !== undefined && (!ifc4.mapConversion || ifc4.source === 'rigidOperation');
    return refused ? refusedForOwnerUnits(ifc4, loaded.unreadableAngleOwner!, 'plane-angle') : ifc4;
}

function computeGeoreferencingOnDemand(store: IfcDataStore): GeoreferenceInfo | null {
    const loaded = loadGeorefEntities(store);
    if (!loaded) return null;

    // IFC2x3 fallback: models without IfcMapConversion store georeferencing in
    // ePSet_MapConversion / ePSet_ProjectedCRS property sets. Those aren't
    // loaded by loadGeorefEntities, so the ePSet fallback had nothing to read and the model fell
    // back to the legacy IfcSite EPSG:4326 (wrong CRS). Only scan property sets
    // when the IFC4 result claims nothing, the extractor's own fallback rule: a
    // refused IfcMapConversion beside a nameless CRS takes the fallbacks too, and
    // gating on the conversion's presence reported the site there instead of the
    // ePSet (#4695). Only the georef ePSets + their values are pulled in.
    const ifc4 = nativeGeoreferencing(loaded);
    // Refused for its owner's units: nothing else is taken in its place (#14634).
    if (ifc4.projectLengthUnitScale === null) return ifc4;
    if (!ifc4.hasGeoreference) loadGeorefPropertySets(store, loaded);

    if (loaded.entities.size === 0) return null;

    // In the length unit of the project it belongs to (#14634).
    const info = withGeoreferenceFallbacks(ifc4, loaded.entities, loaded.typeMap);
    if (loaded.unreadableAngleOwner !== undefined && (!info.mapConversion || info.source === 'siteLocation' || info.mapConversion.operation === 'rigidOperation')) {
        return refusedForOwnerUnits(info.source === 'siteLocation' ? { hasGeoreference: false } : info, loaded.unreadableAngleOwner, 'plane-angle');
    }
    return withOwnerLengthUnit(store, info);
}

interface LoadedGeorefEntities {
    extractor: EntityExtractor;
    entities: Parameters<typeof extractIfc4Georeferencing>[0];
    typeMap: Map<string, number[]>;
    /** Pull an entity and what it references (to `depth` hops) into `entities`. */
    include: (id: number | null, depth: number) => void;
    /** The later project whose plane-angle unit a rigid operation needs and cannot be read. */
    unreadableAngleOwner?: number;
}

/** The georef entity types and what they reference, keyed the way the georef extractor reads them. */
function loadGeorefEntities(store: IfcDataStore): LoadedGeorefEntities | null {
    if (!store.source?.length || !store.entityIndex) return null;

    const source = store.source;
    const extractor = new EntityExtractor(source);
    const { byId, byType } = store.entityIndex;

    // Build a lightweight entity map for just the georef-related types
    const entityMap = new Map<number, { expressId: number; attributes: unknown[] }>();
    const typeMap = new Map<string, number[]>();

    // `byType` is keyed by the RAW STEP type name, so asking for a supertype
    // alone misses every file written with a concrete subtype spelling.
    // IFC4X3's IfcMapConversionScaled is such a subtype: without it a file
    // georeferenced that way produced no mapConversion at all — and therefore
    // no transformMatrix — and was placed at its local origin. Both spellings
    // fold onto the same mixed-case key the georef extractor reads.
    const GEOREF_TYPES: ReadonlyArray<readonly [string, string]> = [
        ['IFCMAPCONVERSION', 'IfcMapConversion'],
        ['IFCMAPCONVERSIONSCALED', 'IfcMapConversion'],
        ['IFCPROJECTEDCRS', 'IfcProjectedCRS'],
        ['IFCRIGIDOPERATION', 'IfcRigidOperation'],
        ['IFCGEOGRAPHICCRS', 'IfcGeographicCRS'],
        ['IFCWELLKNOWNTEXT', 'IfcWellKnownText'],
        ['IFCSITE', 'IfcSite'],
    ];
    /** Pull an entity and what it references (to `depth` hops) into the map. */
    const visitedDepth = new Map<number, number>();
    let includeBudget = 4096;
    const include = (id: number | null, depth: number): void => {
        if (id === null || depth < 0 || includeBudget <= 0) return;
        if ((visitedDepth.get(id) ?? -1) >= depth) return;
        visitedDepth.set(id, depth);
        includeBudget--;
        let entity = entityMap.get(id);
        if (!entity) {
            const ref = byId.get(id);
            const extracted = ref ? extractor.extractEntity(ref) : null;
            if (!extracted) return;
            entity = extracted;
            entityMap.set(id, entity);
        }
        const visit = (value: unknown): void => {
            if (includeBudget <= 0) return;
            if (typeof value === 'number' && Number.isInteger(value)) include(value, depth - 1);
            else if (Array.isArray(value)) {
                for (let i = 0; i < value.length && includeBudget > 0; i++) visit(value[i]);
            }
        };
        if (depth > 0 && entity.attributes) {
            for (let i = 0; i < entity.attributes.length && includeBudget > 0; i++) visit(entity.attributes[i]);
        }
    };
    for (const [typeName, displayName] of GEOREF_TYPES) {
        const ids = byType.get(typeName);
        if (!ids?.length) continue;

        const existing = typeMap.get(displayName);
        typeMap.set(displayName, existing ? [...existing, ...ids] : ids);

        for (const id of ids) {
            const ref = byId.get(id);
            if (!ref) continue;
            const entity = extractor.extractEntity(ref);
            if (entity) {
                entityMap.set(id, entity);

                // A geographic CRS's AngleUnit/HeightUnit chain (unit →
                // IfcMeasureWithUnit → its SI unit) reads a plane-angle
                // IfcRigidOperation; a rigid operation's TargetCRS may be either CRS.
                if (typeName === 'IFCGEOGRAPHICCRS' && entity.attributes) {
                    for (const slot of [4, 5]) {
                        const unitAttr = entity.attributes[slot];
                        include(typeof unitAttr === 'number' ? unitAttr : null, 3);
                    }
                }
                if (typeName === 'IFCRIGIDOPERATION' && entity.attributes) {
                    const targetAttr = entity.attributes[1];
                    include(typeof targetAttr === 'number' ? targetAttr : null, 0);
                }

                // For IfcProjectedCRS, also resolve the MapUnit reference (attribute [6])
                // so the georef extractor can determine the actual unit scale.
                // Two hops past the unit: an IfcConversionBasedUnit carries its
                // scale in IfcMeasureWithUnit -> IfcSIUnit. Pulling in only the
                // unit itself left `resolveMeasureWithUnit` nothing to read, so a
                // conversion-based unit outside the name table (ifc-lite's own
                // `US SURVEY FOOT`) read back as the METRE default: a silent
                // 3.28x error in the map position.
                if (typeName === 'IFCPROJECTEDCRS' && entity.attributes) {
                    const mapUnitAttr = entity.attributes[6];
                    include(typeof mapUnitAttr === 'number' ? mapUnitAttr : null, 2);
                }
            }
        }
    }

    for (const [displayName, ids] of typeMap) {
        if (ids.length > 1) typeMap.set(displayName, orderIdsByByteOffset(ids, byId));
    }

    const loaded: LoadedGeorefEntities = {
        extractor,
        entities: entityMap as LoadedGeorefEntities['entities'], // same shape as IfcEntity
        typeMap,
        include,
    };
    if (typeMap.has('IfcRigidOperation') && typeMap.has('IfcGeographicCRS')) {
        // Only plane angles against a geographic CRS without its own AngleUnit take the project's unit.
        const rigid = loaded.entities.get(typeMap.get('IfcRigidOperation')![0]);
        const target = loaded.entities.get(getReference(rigid?.attributes?.[1]) ?? -1);
        const first = rigid?.attributes?.[2];
        const projectAngle = target?.type.toUpperCase() === 'IFCGEOGRAPHICCRS' && getReference(target.attributes?.[4]) === undefined
            && Array.isArray(first) && String(first[0]).toUpperCase() === 'IFCPLANEANGLEMEASURE';
        loadProjectPlaneAngleUnit(store, loaded, projectAngle ? contextOwnerProject(store, getReference(rigid?.attributes?.[0])) : undefined);
    }
    return loaded;
}

/**
 * A plane-angle rigid operation against a geographic CRS without its own
 * AngleUnit is in the plane-angle unit of the project it belongs to (`owner`;
 * see `planeAngleUnitProject`, #14634): IfcProject → IfcUnitAssignment → unit →
 * IfcMeasureWithUnit → SI unit. The readers take the first id of `IfcProject`.
 */
function loadProjectPlaneAngleUnit(store: IfcDataStore, loaded: LoadedGeorefEntities, owner: number | undefined): void {
    // @raw-entity-enumeration-ok the on-demand georef reading is of the immutable source, like loadGeorefEntities
    const projectIds = orderIdsByByteOffset(store.entityIndex?.byType.get('IFCPROJECT') ?? [], store.entityIndex?.byId);
    const { project, unreadable } = planeAngleUnitProject(store, owner);
    if (project === undefined) return;
    if (loaded.typeMap.get('IfcProject')?.[0] !== project) {
        loaded.typeMap.set('IfcProject', [project, ...projectIds.filter((id) => id !== project)]);
        loaded.include(project, 0);
        // A later project's unit is read through the whole chain the reader follows (8 units, two records each).
        loadPlaneAngleUnitOf(store, loaded, project, project === projectIds[0] ? 3 : 16);
    }
    if (project === projectIds[0]) return;
    const read = projectPlaneAngleUnitToDegrees([project], (id) => loaded.entities.get(id)) !== undefined;
    if (unreadable || !read) loaded.unreadableAngleOwner = project;
}

function loadPlaneAngleUnitOf(store: IfcDataStore, loaded: LoadedGeorefEntities, project: number, depth: number): void {
    const unitsId = loaded.entities.get(project)?.attributes?.[8];
    if (typeof unitsId !== 'number') return;
    loaded.include(unitsId, 0);
    const units = loaded.entities.get(unitsId)?.attributes?.[0];
    if (!Array.isArray(units) || !store.entityIndex) return;
    const { byId } = store.entityIndex;
    const seen = new Set<number>();
    for (const ref of units) {
        if (typeof ref !== 'number' || seen.has(ref)) continue;
        seen.add(ref);
        const unitRef = byId.get(ref);
        if (!unitRef) continue;
        const t = unitRef.type.toUpperCase();
        // Plane-angle units are named units, never derived units; skipping derived units
        // avoids exhausting the traversal budget on huge IFCDERIVEDUNIT chains before the degree unit.
        if (t !== 'IFCSIUNIT' && t !== 'IFCCONVERSIONBASEDUNIT' && t !== 'IFCCONVERSIONBASEDUNITWITHOFFSET' && t !== 'IFCCONTEXTDEPENDENTUNIT') continue;
        const entity = loaded.entities.get(ref) ?? loaded.extractor.extractEntity(unitRef);
        if (!entity) continue;
        if (getString(entity.attributes?.[1])?.replace(/\./g, '').toUpperCase() !== 'PLANEANGLEUNIT') continue;
        loaded.entities.set(ref, entity);
        loaded.include(ref, depth);
        break;
    }
}

/** Pull the georeferencing property sets (`GEOREF_PSET_NAMES`) and their values into `loaded`. */
function loadGeorefPropertySets(store: IfcDataStore, loaded: LoadedGeorefEntities): void {
    const source = store.source;
    if (!source?.length || !store.entityIndex) return;
    const { byId, byType } = store.entityIndex;
    const { extractor, entities: entityMap, typeMap } = loaded;
    const psetIds = byType.get('IFCPROPERTYSET');
    if (!psetIds?.length) return;
    const matchedGeoref: Array<{ order: number; id: number; key: GeorefPsetKey }> = [];
    const firstOf: Partial<Record<GeorefPsetKey, number>> = {};
    const childIds = new Set<number>();
    const compactById = byId instanceof CompactEntityIndex ? byId : null;
    // An out-of-core load (lazy type index over a block-compressed source) byte-filters
    // every pset too; every other load, compacted sources included, scans as before.
    const outOfCore = !source.isResident && byType instanceof LazyByTypeMap;
    // Order out-of-core scans by byte offset when expressIds are out of file order
    // so BlockStore walks each 64 KiB block once; retain original psetIds index so
    // first-wins precedence stays identical.
    const scanOrder = (() => {
        if (!outOfCore || psetIds.length <= 64) return null;
        let monotonic = true;
        let prev = -1;
        const offsets = new Uint32Array(psetIds.length);
        for (let i = 0; i < psetIds.length; i++) {
            const range = compactById ? compactById.getByteRange(psetIds[i]) : byId.get(psetIds[i]);
            const off = range ? range.byteOffset : 0;
            offsets[i] = off;
            if (off < prev) monotonic = false;
            prev = off;
        }
        if (monotonic) return null;
        const order = new Int32Array(psetIds.length);
        for (let i = 0; i < psetIds.length; i++) order[i] = i;
        order.sort((a, b) => offsets[a] - offsets[b]);
        return order;
    })();
    for (let step = 0; step < psetIds.length; step++) {
        const origIdx = scanOrder ? scanOrder[step] : step;
        const id = psetIds[origIdx];
        // Every other load does main's one lookup; out of core, only the byte range comes first (most psets fail the filter).
        const ref = outOfCore ? undefined : byId.get(id);
        const range = ref ?? (outOfCore && compactById ? compactById.getByteRange(id) : byId.get(id));
        if (!range) continue;
        // On non-matching psets (99.99%+ of models) the pre-filter skips decodeUtf8 and
        // full STEP parsing; out of core, matching psets hit BlockStore's hot block.
        const byteFilter = source.isResident || outOfCore;
        if (byteFilter && !mayContainGeorefName(source.slice(range.byteOffset, range.byteOffset + range.byteLength))) continue;
        const entityRef = ref ?? byId.get(id);
        if (!entityRef) continue;
        const entity = extractor.extractEntity(entityRef);
        if (!entity?.attributes) continue;
        // IfcPropertySet: Name (2), HasProperties (4)
        const key = georefPsetKey(getString(entity.attributes[2]));
        if (key === undefined) continue;
        entityMap.set(id, entity);
        matchedGeoref.push({ order: range.byteOffset, id, key });
        const props = entity.attributes[4];
        if (Array.isArray(props)) {
            for (const propRef of props) {
                const propId = typeof propRef === 'number' ? propRef : null;
                if (propId === null || childIds.has(propId)) continue;
                // Property atoms may be deferred on huge files (not in
                // the primary byId index) — fall back like refFromStore.
                const childRef = byId.get(propId) ?? store.deferredEntityIndex?.get(propId);
                if (!childRef) continue;
                const child = extractor.extractEntity(childRef);
                if (child) {
                    entityMap.set(propId, child);
                    childIds.add(propId);
                }
            }
        }
    }
    if (matchedGeoref.length) {
        if (matchedGeoref.length > 1) matchedGeoref.sort((a, b) => a.order - b.order);
        for (const { key, id } of matchedGeoref) firstOf[key] ??= id;
        // The scaled set completes the plain one, unless it is in the length unit of another project (#14634).
        const { mapConversion, mapConversionScaled } = firstOf;
        const mixed = mapConversion !== undefined && mapConversionScaled !== undefined
            && !propertySetsShareLengthUnit(store, mapConversion, mapConversionScaled);
        typeMap.set('IfcPropertySet', matchedGeoref.filter(({ key }) => !mixed || key !== 'mapConversionScaled').map((entry) => entry.id));
    }
    // A plane-angle ePSet_RigidOperation the reader takes, without an AngleUnit in its ePSet_GeographicCRS, may be in
    // the unit of the project the set is attached to.
    const used = georefPsetsInUse(firstOf);
    if (used.operation[0] === 'rigidOperation' && used.crs === 'geographicCRS') {
        const read = (id: number) => entityMap.get(id);
        const needed = needsProjectAngleUnit(read(firstOf.rigidOperation!), read(firstOf.geographicCRS!), read);
        loadProjectPlaneAngleUnit(store, loaded, needed ? propertySetOwnerProject(store, firstOf.rigidOperation!) : undefined);
    }
}
