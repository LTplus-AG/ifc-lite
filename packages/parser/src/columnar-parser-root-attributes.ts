/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Root-attribute resolution for on-demand entity extraction.
 * Extracted from columnar-parser.ts to keep that module under its size budget.
 *
 * Resolves the common IfcRoot-family display attributes (GlobalId, Name,
 * Description, ObjectType, Tag, LongName) from a raw entity's attribute
 * array by schema-derived attribute name, plus the on-demand "all named
 * attributes" extraction used by the query layer's IDS/property coercion.
 */

import { EntityExtractor } from './entity-extractor.js';
import { getAttributeNames, getAttributeNamesAcrossSchemas } from './ifc-schema.js';
import { attrIndex, attributeNamesFor } from './structural-step-values.js';
import { getSchemaRegistryForVersion, type SchemaRegistry, type SchemaVersionWithRegistry } from './generated/schema-registry-by-version.js';
import { SKIP_DISPLAY_ATTRS } from './columnar-parser-indexes.js';
import type { EntityRef } from './types.js';
import type { IfcEntity, IfcAttributeValue } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';

export function getEntityRefFromStore(store: IfcDataStore, expressId: number): EntityRef | undefined {
    // @raw-entity-enumeration-ok point lookup of one source byte range; overlay-created records have no source range
    return store.entityIndex?.byId?.get(expressId) ?? store.deferredEntityIndex?.get(expressId);
}

/**
 * Extract entity attributes on-demand from source buffer.
 * Returns globalId, name, description, objectType, tag mapped by schema name
 * (see {@link extractRootAttributesFromEntity}), so the result stays correct
 * for entity types whose attribute order differs from the IfcElement layout,
 * plus `longName` resolved in the model's own schema (IfcZone declares
 * LongName only from IFC4 on, so an IFC2X3 zone reads '').
 * This is used for entities that weren't fully parsed during initial load.
 */
export function extractEntityAttributesOnDemand(
    store: IfcDataStore,
    entityId: number
): { globalId: string; name: string; description: string; objectType: string; tag: string; longName: string } {
    const empty = { globalId: '', name: '', description: '', objectType: '', tag: '', longName: '' };
    // Primary index, then the deferred one: same lookup as every other on-demand read (#7405 review).
    const ref = getEntityRefFromStore(store, entityId);
    if (!ref) return empty;

    const extractor = new EntityExtractor(store.source);
    const entity = extractor.extractEntity(ref);
    if (!entity) return empty;

    const longNameIdx = attrIndex(entity.type, 'LongName', store.schemaVersion);
    const rawLongName = longNameIdx >= 0 ? (entity.attributes || [])[longNameIdx] : undefined;
    return { ...extractRootAttributesFromEntity(entity, store.schemaVersion), longName: typeof rawLongName === 'string' ? rawLongName : '' };
}

/**
 * Extract ALL named entity attributes on-demand from source buffer.
 * Uses the IFC schema to map attribute indices to names.
 * Returns the attributes that hold a value: strings and enumerations (`.ENUM.`
 * markers stripped), numbers, booleans and typed values (`IFCREAL(0.)` as its
 * number). A reference comes back as the referenced entity's STEP id, a
 * number. Unset, derived and logical-unknown slots are left out. A list is
 * not returned as a list: one of exactly two items reads like a typed value,
 * one of any other length is left out.
 *
 * By default the attributes a display shows elsewhere (`SKIP_DISPLAY_ATTRS`:
 * GlobalId, OwnerHistory, ObjectPlacement, Representation, HasPropertySets,
 * RepresentationMaps) are left out. `includeDisplaySkipped: true` keeps them,
 * for a checker that must see every attribute an entity sets, such as the IDS
 * attribute facet (#10543). Their values are read like any other slot.
 */
export function extractAllEntityAttributes(
    store: IfcDataStore,
    entityId: number,
    options?: { includeDisplaySkipped?: boolean } | null
): Array<{ name: string; value: string | number | boolean }> {
    // `?.`: a JavaScript caller's third argument was ignored before the option
    // existed, so null or a value that is not an object still reads as no option.
    const skip = options?.includeDisplaySkipped === true ? undefined : SKIP_DISPLAY_ATTRS;
    // @raw-entity-enumeration-ok on-demand named attributes are extracted from this one source record
    const ref = store.entityIndex.byId.get(entityId);
    if (!ref) return [];

    const extractor = new EntityExtractor(store.source);
    const entity = extractor.extractEntity(ref);
    if (!entity) return [];

    // Use properly-cased type name from entity table (IfcTypeEnumToString)
    // instead of ref.type which is UPPERCASE from STEP (e.g., IFCWALLSTANDARDCASE)
    // and breaks multi-word type normalization in getAttributeNames.
    // For resource-level entities (IfcTask, IfcTaskTime, IfcMaterial,
    // IfcClassification, ...) the entity table returns 'Unknown';
    // fall back to ref.type so the schema-driven attribute-name
    // resolution still works for those types.
    const tableName = store.entities.getTypeName(entityId);
    const typeName = tableName && tableName !== 'Unknown' ? tableName : ref.type;
    const result = namedAttributeValues(typeName, entity.attributes || [], skip, store.schemaVersion);
    if (store.schemaVersion === 'IFC2X3') addIfc2x3PredefinedTypeAlias(typeName, result);
    return result;
}

/**
 * The named, display-normalised values of one record's positional attributes.
 * `extractAllEntityAttributes` reads the source record; a caller holding an
 * effective record (an overlay's edited attributes) passes its own array.
 */
export function namedAttributeValues(
    typeName: string,
    attrs: readonly unknown[],
    skip?: ReadonlySet<string>,
    schemaVersion?: string,
): Array<{ name: string; value: string | number | boolean }> {
    // Named in the model's own schema (#13101, #13114). A class that schema
    // lacks, and an IFC5 store, fall back to the bundled union so a by-name
    // read never meets an empty list it cannot tell apart from an unset slot.
    const attrNames = attributeNamesFor(typeName, schemaVersion);

    const result: Array<{ name: string; value: string | number | boolean }> = [];
    const len = Math.min(attrs.length, attrNames.length);
    for (let i = 0; i < len; i++) {
        const attrName = attrNames[i];
        if (skip?.has(attrName)) continue;

        const raw = attrs[i];
        // STEP `$` (unset) and `*` (derived) deserialize as null /
        // undefined and must be skipped. Strings are emitted with
        // `.ENUM.` markers stripped. Empty strings are preserved so
        // IDS optional-attribute checks can distinguish "slot truly
        // absent" from "slot explicitly empty". Numbers and booleans
        // pass through unchanged so e.g. `CountValue = 0` reads as
        // present.
        if (typeof raw === 'string') {
            // STEP logical-unknown markers (`.U.`, `.X.`) read as
            // "no value" per IDS spec — they fail any attribute
            // check, including a bare existence check, so don't
            // surface them as if the slot were populated.
            if (raw === '.U.' || raw === '.X.') continue;
            // Bare boolean tokens (`.T.` / `.F.`) on a schema-typed
            // IfcBoolean attribute slot — resolve to JS boolean so
            // IDS checks comparing against `true` / `false` literals
            // pass without case-sensitive string contortions.
            if (raw === '.T.') {
                result.push({ name: attrName, value: true });
                continue;
            }
            if (raw === '.F.') {
                result.push({ name: attrName, value: false });
                continue;
            }
            const display = raw.startsWith('.') && raw.endsWith('.')
                ? raw.slice(1, -1)
                : raw;
            result.push({ name: attrName, value: display });
        } else if (typeof raw === 'number' || typeof raw === 'boolean') {
            result.push({ name: attrName, value: raw });
        } else if (Array.isArray(raw) && raw.length === 2) {
            // Typed STEP values like IFCREAL(0.0), IFCBOOLEAN(.T.) —
            // return the underlying primitive so attribute existence
            // and value checks can compare it directly.
            const inner = raw[1];
            const tag = String(raw[0]).toUpperCase();
            if (tag.includes('BOOLEAN')) {
                result.push({ name: attrName, value: inner === '.T.' || inner === true });
            } else if (tag.includes('LOGICAL')) {
                if (inner === '.U.' || inner === '.X.') {
                    // UNKNOWN logical → don't surface (treated as absent)
                    continue;
                }
                result.push({ name: attrName, value: inner === '.T.' || inner === true });
            } else if (typeof inner === 'number' || typeof inner === 'boolean') {
                result.push({ name: attrName, value: inner });
            } else if (typeof inner === 'string' && inner) {
                const display = inner.startsWith('.') && inner.endsWith('.')
                    ? inner.slice(1, -1)
                    : inner;
                result.push({ name: attrName, value: display });
            }
        }
    }

    return result;
}

/**
 * IFC2X3 slots that hold what IFC4 renamed to `PredefinedType` (mostly the
 * same tokens; IFC2X3 `DistributionPointFunction` has a few IFC4 lacks, such
 * as `ALARMPANEL`). Lens filters, IDS and lists read the
 * predefined type by that name, so these records also report it as
 * `PredefinedType` (#13114). Only slots the toolkit already treats as the
 * predefined type are listed: the schema converter's renames, the authoring
 * code's shared roof and stair slot (`ShapeType`), and the space and proxy
 * slots those reads relied on. `BarRole` and `InventoryType` stay out: the
 * rebar export (EXPORT-DATA-26) and the IDS corpus keep them distinct.
 */
const IFC2X3_PREDEFINED_TYPE_SLOTS: Readonly<Record<string, string>> = {
    IFCBUILDINGELEMENTPROXY: 'CompositionType',
    IFCELECTRICDISTRIBUTIONPOINT: 'DistributionPointFunction',
    IFCPROCEDURE: 'ProcedureType',
    IFCRAMP: 'ShapeType',
    IFCROOF: 'ShapeType',
    IFCSPACE: 'InteriorOrExteriorSpace',
    IFCSTAIR: 'ShapeType',
    IFCTRANSPORTELEMENT: 'OperationType',
    IFCWORKPLAN: 'WorkControlType',
    IFCWORKSCHEDULE: 'WorkControlType',
};

function addIfc2x3PredefinedTypeAlias(
    typeName: string,
    result: Array<{ name: string; value: string | number | boolean }>,
): void {
    const slot = IFC2X3_PREDEFINED_TYPE_SLOTS[typeName.toUpperCase()];
    const carried = slot === undefined ? undefined : result.find((attribute) => attribute.name === slot);
    if (carried) result.push({ name: 'PredefinedType', value: carried.value });
}

/**
 * Returns named raw attribute pairs for an entity, filtered to display-relevant attributes.
 * Skips structural/reference attributes using the IFC schema. Used by query layer for coercion.
 */
/** STEP type names are UPPERCASE and registry keys are PascalCase; index each registry once instead of scanning it per entity. */
const REGISTRY_BY_UPPER = new WeakMap<SchemaRegistry, Map<string, SchemaRegistry['entities'][string]>>();
function registryEntity(registry: SchemaRegistry, typeName: string): SchemaRegistry['entities'][string] | undefined {
    const direct = registry.entities[typeName];
    if (direct) return direct;
    let byUpper = REGISTRY_BY_UPPER.get(registry);
    if (!byUpper) {
        byUpper = new Map(Object.values(registry.entities).map((candidate) => [candidate.name.toUpperCase(), candidate]));
        REGISTRY_BY_UPPER.set(registry, byUpper);
    }
    return byUpper.get(typeName.toUpperCase());
}

export function getRawNamedAttributes(
    entity: IfcEntity,
    schemaVersion?: SchemaVersionWithRegistry,
): Array<{ name: string; raw: IfcAttributeValue }> {
    const attrs = entity.attributes || [];
    // This reader is shared by EntityNode.allAttributes() and must recognize
    // IFC2X3-only and IFC4X3-only classes as well as the IFC4 codegen pin.
    // The schema-union helper preserves the pinned result when available and
    // supplies the missing names for the other bundled schemas.
    const exact = schemaVersion ? registryEntity(getSchemaRegistryForVersion(schemaVersion), entity.type) : undefined;
    const declared = exact?.allAttributes?.map((attribute) => attribute.name);
    const attrNames = declared && declared.length > 0 ? declared : getAttributeNamesAcrossSchemas(entity.type);

    const result: Array<{ name: string; raw: IfcAttributeValue }> = [];
    const len = Math.min(attrs.length, attrNames.length);
    for (let i = 0; i < len; i++) {
        const attrName = attrNames[i];
        if (SKIP_DISPLAY_ATTRS.has(attrName)) continue;
        result.push({ name: attrName, raw: attrs[i] });
    }
    return result;
}

interface RootAttrIndices {
    known: boolean;
    globalId: number;
    name: number;
    description: number;
    objectType: number;
    tag: number;
    longName: number;
}

// getAttributeNames() walks the schema registry (an O(types) scan for the
// UPPERCASE STEP names entities carry), so memoise the per-type index lookup.
// There are only a few hundred distinct types but potentially millions of
// entities, keeping the on-demand path cheap even when called per entity.
const rootAttrIndexCache = new Map<string, RootAttrIndices>();

export function getRootAttrIndices(type: string, schemaVersion?: string): RootAttrIndices {
    const key = schemaVersion ? `${schemaVersion}|${type}` : type;
    let idx = rootAttrIndexCache.get(key);
    if (!idx) {
        const names = schemaVersion ? attributeNamesFor(type, schemaVersion) : getAttributeNames(type);
        idx = {
            known: names.length > 0,
            globalId: names.indexOf('GlobalId'),
            name: names.indexOf('Name'),
            description: names.indexOf('Description'),
            objectType: names.indexOf('ObjectType'),
            tag: names.indexOf('Tag'),
            longName: names.indexOf('LongName'),
        };
        rootAttrIndexCache.set(key, idx);
    }
    return idx;
}

/**
 * Resolve the common IfcRoot-family display attributes (GlobalId, Name,
 * Description, ObjectType, Tag) from an entity's raw attribute array.
 *
 * These are mapped by schema-derived attribute *name*, not fixed index. The
 * fixed indices `[0],[2],[3],[4],[7]` only hold for the IfcElement layout: for
 * a spatial element `attrs[7]` is LongName (not Tag), and for a resource entity
 * like IfcMaterial `attrs[0]` is Name (not GlobalId). Name-mapping keeps all of
 * these correct for every entity type, returning '' for attributes the type
 * does not declare.
 *
 * For types the schema registry does not recognise (e.g. an IFC4x3 infra leaf
 * outside the codegen pin, or a vendor extension) we fall back to the canonical
 * IfcRoot/IfcElement positions so we never regress vs. the old fixed-index path.
 */
export function extractRootAttributesFromEntity(
    entity: IfcEntity,
    schemaVersion?: string,
): { globalId: string; name: string; description: string; objectType: string; tag: string } {
    const attrs = entity.attributes || [];
    const enumIdx = entity.enumAttrIndices;
    const idx = getRootAttrIndices(entity.type, schemaVersion);
    const pick = (schemaIndex: number, fallbackIndex: number): string => {
        const i = idx.known ? schemaIndex : fallbackIndex;
        const raw = i >= 0 ? attrs[i] : undefined;
        if (typeof raw !== 'string') return '';
        // Unknown-type fallback only: a fixed index can land on a STEP bare-enum
        // token — e.g. a PredefinedType at attr 7 for a non-IfcElement layout —
        // which must not leak into a Tag/Description cell. Reject by token KIND
        // via the extractor's side channel (#1799), not by dotted-string shape:
        // a quoted string that merely looks like an enum ('.USERDEFINED.')
        // survives, exactly matching the Rust server path (string_at accepts
        // AttributeValue::String and rejects ::Enum, #1779). Skipped for known
        // types, whose schema indices point at genuine string slots.
        if (!idx.known && enumIdx !== undefined && enumIdx.includes(i)) return '';
        return raw;
    };
    return {
        globalId: pick(idx.globalId, 0),
        name: pick(idx.name, 2),
        description: pick(idx.description, 3),
        objectType: pick(idx.objectType, 4),
        tag: pick(idx.tag, 7),
    };
}

/**
 * Resolve an entity's LongName (IfcZone, IfcSystem subtypes, IfcSpatialZone,
 * IfcBuildingSystem, …) by schema attribute name. Groups frequently leave Name
 * empty and carry their human label in LongName, so consumers fall back to this
 * for the display label. Returns '' when the type does not declare LongName.
 * (#1075)
 */
export function pickLongName(entity: IfcEntity): string {
    const idx = getRootAttrIndices(entity.type);
    if (!idx.known || idx.longName < 0) return '';
    const raw = (entity.attributes || [])[idx.longName];
    return typeof raw === 'string' ? raw : '';
}
