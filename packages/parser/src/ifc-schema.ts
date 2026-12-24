/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { getCanonicalEntityName, type SchemaEntityNameSnapshot } from './schema-entity-name.js';

/**
 * IFC Schema accessors — thin wrappers over the generated schema registry.
 *
 * The registry is code-generated from the IFC EXPRESS schema via `@ifc-lite/codegen`.
 * Do NOT hardcode entity types or attributes here; regenerate instead.
 */

import { getSchemaRegistry, getAllAttributesForEntity, isKnownEntity, getInheritanceChainForEntity, getEntityMetadata } from './generated/schema-registry.js';
import { getSchemaRegistryForVersion } from './generated/schema-registry-by-version.js';
import { schemaFromIdentifier } from './schema-family.js';
import { getEntitiesIfc2x3, getEntitiesIfc4Express, getEntitiesIfc4x3, getIfcDataTypes, resolveSchemaEntityAttributeNames, type IfcEntityInfo } from '@ifc-lite/data';

// Union map across every bundled IFC schema (2X3 + 4 + 4X3). The parser
// has to categorize entities from ANY schema the user loads — so the
// inheritance walk must consult more than the IFC4 registry the parser's
// codegen pinned. Later schemas win on name collision (a non-issue in
// practice because the modern schemas are supersets).
//
// The IFC4 table is `ENTITIES_IFC4_EXPRESS`, not the raw `ENTITIES_IFC4`: the
// raw table carries alignment-extension entities IFC4 does not declare
// (#5204), and folding them in made `isKnownType` answer `true` for names no
// bundled schema has.
//
// Built on first use, not when this module loads: the three tables are
// decoded on first use too, and a bundle that loads the parser need not pay
// for them before it parses anything.
let entityInfoByUpper: Map<string, IfcEntityInfo> | undefined;
function getEntityInfoByUpper(): Map<string, IfcEntityInfo> {
    if (entityInfoByUpper === undefined) {
        const map = new Map<string, IfcEntityInfo>();
        for (const list of [getEntitiesIfc2x3(), getEntitiesIfc4Express(), getEntitiesIfc4x3()]) {
            for (const entity of list) {
                map.set(entity.name.toUpperCase(), entity);
            }
        }
        entityInfoByUpper = map;
    }
    return entityInfoByUpper;
}

// Aliases for entity names that appear in real STEP files but aren't in
// the bundled EXPRESS schema exports — typically draft IFC4x3 additions
// where the upstream codegen only modelled the abstract base while real
// authoring tools emit the leaf. Resolving the alias to its closest
// schema-known supertype lets the inheritance walk reach IfcProduct.
//
// Exported from this module (not from the package index) so
// `query-backend-maps.test.ts` can pin every row against the DESCENDANT
// direction: `@ifc-lite/data`'s `expandTypeNamesToDescendants` carries its own
// copy of these rows — it cannot import this one, since the dependency runs
// the other way — and a row honoured walking up but not walking down means
// `byType('IfcGeotechnicalStratum')` answers zero on a file full of
// IFCSOLIDSTRATUM records. That test is the link between the two copies.
//
// `rust/core/src/legacy_entities.rs` is the third home, on the other side of
// the language boundary — if you add a row here, add the matching Rust entry
// too.
export const ENTITY_NAME_ALIASES: Record<string, string> = {
    // IFC4.3 stratum subtypes (issue #860) — schema only has the abstract
    // `IfcGeotechnicalStratum`, real models emit one of these three leaves
    // with a PredefinedType pinned (SOLID / VOID / WATER).
    IFCSOLIDSTRATUM: 'IfcGeotechnicalStratum',
    IFCVOIDSTRATUM: 'IfcGeotechnicalStratum',
    IFCWATERSTRATUM: 'IfcGeotechnicalStratum',
    // There was a fourth row here, `IFCELECTRICALDISTRIBUTIONPOINT`. The
    // IFC2X3 entity is `IfcElectricDistributionPoint` — no "AL" — so the key
    // named nothing and the row could never fire. Removed rather than
    // respelled (#3172): the correctly spelled name IS in `ENTITIES_IFC2X3`,
    // so `ENTITY_INFO_BY_UPPER` already resolves it and an alias would be a
    // second, shadowing answer. This table's mandate is narrower than
    // `legacy_entities.rs`'s: only names absent from ALL THREE bundled
    // tables belong here, which is why the five IFC2X3 products that fix
    // added on the Rust side have no row here either.
};

/**
 * Resolve an entity name through {@link ENTITY_NAME_ALIASES}, returning the
 * name unchanged when it is not an alias.
 *
 * Exported because consumers that index the bundled schema union themselves
 * (the STEP exporter's enum-slot resolution) have to canonicalize the SAME way
 * {@link getAttributeNamesAcrossSchemas} does, or their indices refer to a
 * different attribute list than the names they are indices into. Copying the
 * table into another package would give it a further home — this one,
 * `@ifc-lite/data`'s descendant-direction copy and
 * `rust/core/src/legacy_entities.rs` are already three.
 */
export function resolveEntityNameAlias(type: string): string {
    return ENTITY_NAME_ALIASES[type.toUpperCase()] ?? type;
}

// The bundled `ENTITIES_*` tables are generated from buildingSMART's
// SchemaInfo dumps, which list EXPRESS *defined types* (IfcLengthMeasure,
// IfcBoolean, IfcCountMeasure, …) alongside real ENTITY declarations. Those
// are not instantiable, so an "is this a class?" predicate has to subtract
// them or it would start answering yes for `IfcLengthMeasure`, which the IFC4
// codegen pin has always answered no for.
//
// Two authoritative tables say which names are not ENTITY declarations, and
// both are needed — measured over the 1159 union rows:
//   - `IFC_DATA_TYPES` (cross-schema, IDS-derived): 132 rows.
//   - `SCHEMA_REGISTRY.types` (the pin's own EXPRESS TYPE map): 6 more that
//     the IDS table omits — IfcBinary, IfcArcIndex, IfcLineIndex,
//     IfcComplexNumber, IfcCompoundPlaneAngleMeasure, IfcPropertySetDefinitionSet.
// `.enums` and `.selects` subtract nothing today and are folded in because the
// question is "does the pin classify this name as a non-ENTITY declaration",
// and answering it from two thirds of the pin's own classification would be
// the arbitrary choice. Asserted in `known-type-across-schemas.test.ts`.
//
// None of the pin's 776 ENTITY names appears in any of these tables, so the
// subtraction cannot change an IFC4 answer — and could not reject a pinned
// class even if it did, because `isKnownType` falls back to `isKnownEntity`.
// Built on first use: it reads the IFC4 pin's registry, which is decoded only
// when something first asks (a bundle that loads this module but never asks
// pays nothing for it).
let nonEntityNamesUpper: ReadonlySet<string> | undefined;
function getNonEntityNamesUpper(): ReadonlySet<string> {
    if (nonEntityNamesUpper === undefined) {
        const pin = getSchemaRegistry();
        nonEntityNamesUpper = new Set([
            ...getIfcDataTypes().map(t => t.name.toUpperCase()),
            ...Object.keys(pin.types).map(n => n.toUpperCase()),
            ...Object.keys(pin.enums).map(n => n.toUpperCase()),
            ...Object.keys(pin.selects).map(n => n.toUpperCase()),
        ]);
    }
    return nonEntityNamesUpper;
}

/**
 * Entity-metadata lookup across the bundled schema union (2X3 + 4 + 4X3) —
 * the counterpart of the generated `getEntityMetadata`, which only knows the
 * IFC4_ADD2_TC1 codegen pin and so answers `undefined` for the 251 classes
 * outside it (`IfcMove`, `IfcScheduleTimeControl`, `IfcRoad`, `IfcSignal`, …).
 *
 * Deliberately does NOT resolve {@link ENTITY_NAME_ALIASES}: an alias maps a
 * leaf to its nearest schema-known *supertype*, which is what an inheritance
 * walk wants and the opposite of what a name-canonicalizer wants — resolving
 * it here would turn `normalizeIfcTypeName('IfcSolidStratum')` into
 * `'IfcGeotechnicalStratum'`, silently changing the caller's class.
 */
function getEntityInfoAcrossSchemas(type: string): IfcEntityInfo | undefined {
    const upper = type.toUpperCase();
    if (getNonEntityNamesUpper().has(upper)) return undefined;
    return getEntityInfoByUpper().get(upper);
}

function getInheritanceChainFromSchemaUnion(type: string): string[] | null {
    const upper = type.toUpperCase();
    const canonical = resolveEntityNameAlias(type);
    const start = getEntityInfoByUpper().get(canonical.toUpperCase());
    if (!start) return null;
    const chain: string[] = [];
    const seen = new Set<string>();
    // Surface the original (possibly aliased) leaf at the head of the
    // chain so consumers that compare against the leaf name still match,
    // then continue with the schema-known supertype chain.
    if (ENTITY_NAME_ALIASES[upper]) chain.push(type);
    let cursor: IfcEntityInfo | undefined = start;
    while (cursor && !seen.has(cursor.name)) {
        chain.push(cursor.name);
        seen.add(cursor.name);
        cursor = cursor.parent ? getEntityInfoByUpper().get(cursor.parent.toUpperCase()) : undefined;
    }
    return chain;
}

/**
 * Get all attribute names for an IFC entity type in STEP positional order.
 * Walks the inheritance chain (root → leaf) via the generated schema registry.
 */
export function getAttributeNames(type: string): string[] {
    const allAttrs = getAllAttributesForEntity(type);
    return allAttrs.map(a => a.name);
}

/**
 * Like {@link getAttributeNames}, but resolves across the bundled schema union
 * (2X3 + 4 + 4X3) when the parser's IFC4-pinned registry does not know the type.
 * IFC4.3 infrastructure leaves the codegen pin doesn't carry — IfcFacility,
 * IfcFacilityPart, IfcBridge, IfcRoad, IfcRailway, IfcMarineFacility, … — still
 * resolve their positional attributes (e.g. LongName at index 7) this way, so
 * name-by-index attribute reads stay correct across every schema, not just IFC4.
 * Known types keep the exact pinned-registry result (identical to
 * `getAttributeNames`); only otherwise-empty lookups consult the union.
 */
export function getAttributeNamesAcrossSchemas(type: string): string[] {
    const pinned = getAttributeNames(type);
    if (pinned.length > 0) return pinned;
    const canonical = resolveEntityNameAlias(type);
    const info = getEntityInfoByUpper().get(canonical.toUpperCase());
    return info ? [...info.attributes] : [];
}

/**
 * The bundled registry family for a schema given either as a store's
 * `schemaVersion` (`IFC4X3`) or as a FILE_SCHEMA identifier (`IFC4X3_ADD2`,
 * `IFC2X3_TC1`). Stripping punctuation instead (`IFC4X3_ADD2` -> `IFC4X3ADD2`)
 * matched no family, so those identifiers silently got IFC4 answers.
 */
function registryFamily(schema: string | undefined): 'IFC2X3' | 'IFC4' | 'IFC4X3' | undefined {
    const family = schema === undefined ? undefined : schemaFromIdentifier(schema);
    return family === 'IFC2X3' || family === 'IFC4' || family === 'IFC4X3' ? family : undefined;
}

// A finite name snapshot already validated its registry. Keep an enumerable
// witness so repeated reads avoid recounting every class; removal/replacement
// still goes through the original empty-registry guard and its diagnostic.
const nameSnapshotRegistries = new WeakMap<SchemaEntityNameSnapshot, {
    family: NonNullable<ReturnType<typeof registryFamily>>;
    registry: SchemaEntityNameSnapshot['registry']; witness: string;
}>();

function registryForAttributeNames(family: NonNullable<ReturnType<typeof registryFamily>>, snapshot?: SchemaEntityNameSnapshot) {
    const cached = snapshot && nameSnapshotRegistries.get(snapshot);
    if (cached?.family === family && cached.registry === snapshot?.registry
        && Object.prototype.propertyIsEnumerable.call(cached.registry.entities, cached.witness)) return cached.registry;
    const registry = getSchemaRegistryForVersion(family);
    if (snapshot?.registry === registry) {
        nameSnapshotRegistries.set(snapshot, { family, registry, witness: Object.keys(registry.entities)[0]! });
    }
    return registry;
}

/** Like {@link getAttributeNamesForSchema}, returning `undefined` for unknown classes and `[]` for known 0-attribute classes (`IfcVertex`, #15086). */
export function resolveAttributeNamesForSchema(type: string, schema: string | undefined, snapshot?: SchemaEntityNameSnapshot): string[] | undefined {
    const family = registryFamily(schema);
    if (family) {
        const registry = registryForAttributeNames(family, snapshot);
        const canonical = getCanonicalEntityName(registry, type, snapshot);
        const attributes = canonical ? registry.entities[canonical]?.allAttributes : undefined;
        if (attributes) return attributes.map(attribute => attribute.name);
    }
    if (getEntityMetadata(type)) return getAllAttributesForEntity(type).map(a => a.name);
    const canonical = resolveEntityNameAlias(type);
    if (getNonEntityNamesUpper().has(canonical.toUpperCase())) return undefined;
    const bundled = resolveSchemaEntityAttributeNames(canonical, family);
    return bundled ? [...bundled] : undefined;
}

/** Attribute names in one model schema, falling back to the bundled union. */
export function getAttributeNamesForSchema(type: string, schema: string | undefined, snapshot?: SchemaEntityNameSnapshot): string[] {
    return resolveAttributeNamesForSchema(type, schema, snapshot) ?? [];
}

/**
 * The declared EXPRESS type of one attribute (`IfcDoorPanelProperties.PanelOperation`
 * → `IfcDoorPanelOperationEnum`) in one model schema, falling back to the IFC4
 * pin. `undefined` when the entity or attribute is unknown. IDS reads a
 * predefined property set's attributes as properties, and this is their dataType.
 */
export function getAttributeTypeForSchema(type: string, attribute: string, schema: string | undefined): string | undefined {
    const family = registryFamily(schema);
    let attributes: ReadonlyArray<{ name: string; type: string }> | undefined;
    if (family) {
        const registry = getSchemaRegistryForVersion(family);
        const canonical = getCanonicalEntityName(registry, type);
        attributes = canonical ? registry.entities[canonical]?.allAttributes : undefined;
    }
    attributes ??= getAllAttributesForEntity(type);
    return attributes.find(a => a.name === attribute)?.type;
}

/**
 * Check if a type is a real IFC entity class in any bundled schema.
 *
 * Answers for the union of every bundled IFC schema (2X3 + 4 + 4X3), falling
 * back to the parser's IFC4_ADD2_TC1 codegen pin — the same union-first,
 * pin-second order as {@link getInheritanceChain}. Answering from the pin alone
 * rejected roughly 251 perfectly valid classes: the IFC2X3 ones IFC4 dropped
 * (`IfcMove`, `IfcScheduleTimeControl`, `IfcSpaceProgram`, …) and the IFC4X3
 * infrastructure ones it never had (`IfcRoad`, `IfcSignal`, `IfcAlignment`, …).
 * That made `@ifc-lite/sdk`'s `addEntity` refuse to author them at all (#2003).
 *
 * Still a real guard, not a pass-through: a typo (`IfcWal`), a vendor extension
 * and an EXPRESS defined type (`IfcLengthMeasure`, `IfcArcIndex`) are all
 * rejected. So are `Object.prototype` member names (`constructor`, `toString`,
 * `__proto__`, ...): the union lookup is a `Map`, and the pin fallback's
 * own-property test — added in #3063/#3069, replacing an `in` that walked the
 * prototype chain and answered `true` for every one of them — keeps the second
 * lookup from re-admitting them. Callers of this predicate (`ofType()`,
 * `addEntity`) rely on that; the guard is only as good as `isKnownEntity`.
 *
 * Known-ness, not instantiability: abstract supertypes (`IfcProduct`,
 * `IfcRoot`) answer `true`, as they always have — that is a different
 * predicate, {@link isInstantiable}, and it belongs at the authoring
 * boundary, not in a name-registry check (#2035).
 */
export function isKnownType(type: string): boolean {
    if (getEntityInfoAcrossSchemas(type)) return true;
    return isKnownEntity(type);
}

/**
 * Check whether a type is a real IFC entity class that can actually be
 * instantiated — `known && !abstract`.
 *
 * {@link isKnownType} answers a different question ("is this a real EXPRESS
 * class name") and always has: `IfcProduct`, `IfcRoot` and `IfcRelationship`
 * are real classes and abstract EXPRESS supertypes, so `isKnownType` answers
 * `true` for them, and authoring code that only checked known-ness could
 * write `#N=IFCPRODUCT(...)` into an exported file, which is not valid IFC
 * (#2035).
 *
 * Same union-first, pin-second resolution order as {@link isKnownType}: the
 * bundled schema union's `abstract` flag and the codegen pin's `isAbstract`
 * flag agree on every class both know, so there is no reconciliation
 * question, only which table happens to carry the name.
 */
export function isInstantiable(type: string): boolean {
    const info = getEntityInfoAcrossSchemas(type);
    if (info) return !info.abstract;
    const metadata = getEntityMetadata(type);
    if (metadata) return !metadata.isAbstract;
    return false;
}

/**
 * Get the full inheritance chain for an IFC entity type.
 * Returns PascalCase names, leaf → root order (e.g. `['IfcAirTerminal',
 * 'IfcFlowTerminal', ..., 'IfcRoot']`).
 *
 * Walks the union of every bundled IFC schema (2X3 + 4 + 4X3) so that
 * IFC4x3 infrastructure leaves (IfcReferent, IfcSignal, IfcAlignment,
 * IfcPavement, IfcCourse, IfcSign, …) resolve their chain correctly even
 * though the parser's own codegen pin (`./generated/schema-registry.ts`)
 * is still on IFC4_ADD2_TC1. Falls back to the IFC4 registry for vendor
 * extensions that the union map doesn't know.
 */
export function getInheritanceChain(type: string): string[] {
    const fromUnion = getInheritanceChainFromSchemaUnion(type);
    if (fromUnion && fromUnion.length > 0) return fromUnion;
    return getInheritanceChainForEntity(type);
}

/**
 * Get attribute name at a specific index for a type.
 */
export function getAttributeNameAt(type: string, index: number): string | null {
    const names = getAttributeNames(type);
    return names[index] || null;
}

/**
 * Normalize an IFC entity type name to canonical EXPRESS PascalCase.
 *
 * - `'IFCWALL'` → `'IfcWall'`
 * - `'IfcWall'` → `'IfcWall'` (unchanged)
 * - `'IFCROAD'` → `'IfcRoad'` (IFC4X3, outside the codegen pin)
 * - `'ifcmove'` → `'IfcMove'` (IFC2X3, dropped in IFC4)
 * - `'IfcVendorExtensionFoo'` → `'IfcVendorExtensionFoo'` (unchanged — unknown to registry)
 *
 * Resolves against the bundled schema union first and the IFC4_ADD2_TC1 pin
 * second, matching {@link isKnownType} — the pin alone left every class outside
 * it falling through to "preserve as-is", so an IFC4X3 class kept whatever
 * casing the caller happened to type instead of being canonicalized (#2003).
 *
 * Used at user-facing API boundaries to keep the public contract on
 * canonical PascalCase regardless of how the caller spells the type.
 */
export function normalizeIfcTypeName(type: string): string {
    if (typeof type !== 'string' || type.length === 0) return type;
    const info = getEntityInfoAcrossSchemas(type);
    if (info) return info.name;
    const metadata = getEntityMetadata(type);
    if (metadata) return metadata.name;
    // Unknown to registry — preserve as-is (could be a vendor extension).
    return type;
}

/**
 * Is this class one an unfiltered entity query should answer with?
 *
 * `IfcObjectDefinition` is the exact line: it covers products, type objects,
 * groups and systems, and `IfcContext`, and excludes the other two `IfcRoot`
 * branches — `IfcPropertyDefinition` and `IfcRelationship`. Type objects are
 * then held back, so an unfiltered query answers with occurrences.
 *
 * Keying on `IfcTypeEnumFromString` instead — as the CLI and MCP backends both
 * did — gated on a curated subset of the schema, so every class outside it was
 * dropped from the result with nothing to say so: on an MEP model, every
 * `IfcAirTerminal`, `IfcDuctFitting` and `IfcDistributionPort`.
 *
 * `IFC_ENTITY_NAMES` is not the oracle either: it carries all ~880 classes, so
 * keying on "is a known IFC name" floods the same query with every
 * `IfcCartesianPoint` in the file.
 */
export function isQueryableObjectType(type: string): boolean {
    const chain = getInheritanceChain(type);
    if (!chain.includes('IfcObjectDefinition')) return false;
    return !chain.includes('IfcTypeObject');
}
