/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Index building and type classification for columnar parsing.
 *
 * Pre-computed type sets for O(1) lookups, type-checking predicates,
 * and interface definitions for spatial and entity-by-ID indexes.
 */

import type { EntityRef } from './types.js';
import {
    RelationshipType,
    QuantityType,
} from '@ifc-lite/data';
import { getAllConcreteRelationshipTypes } from './relationship-schema-slots.js';
export { isRootDescendantType } from './worker-schema-facts.js';
export { SKIP_DISPLAY_ATTRS } from './attribute-helpers.js';

/**
 * Entity-by-ID lookup interface. Supports both Map<number, EntityRef> (legacy)
 * and CompactEntityIndex (memory-optimized typed arrays with LRU cache).
 */
export type EntityByIdIndex = {
    get(expressId: number): EntityRef | undefined;
    has(expressId: number): boolean;
    readonly size: number;
    keys(): IterableIterator<number>;
    values(): IterableIterator<EntityRef>;
    entries(): IterableIterator<[number, EntityRef]>;
    forEach(callback: (value: EntityRef, key: number) => void): void;
    [Symbol.iterator](): IterableIterator<[number, EntityRef]>;
};

// Pre-computed type sets for O(1) lookups.
//
// getCategory() in columnar-parser.ts matches this set against the FULL
// inheritance chain (isSubtypeOfAny), so IFCELEMENT below makes EVERY
// IfcElement subtype classify as CAT_GEOMETRY schema-driven. The previous
// hardcoded leaf enumeration drifted: IfcCovering (and IfcChimney,
// IfcShadingDevice, IfcElementAssembly, …) fell through to CAT_RELEVANT,
// skipped batchExtractGlobalIdAndName, and were stored with empty
// GlobalId/Name — picked coverings showed "IFCCOVERING" with no GUID
// (schependomlaan regression). Spatial types are unaffected because
// CAT_SPATIAL is checked first and none of them inherit from IfcElement.
export const GEOMETRY_TYPES = new Set([
    'IFCELEMENT',
    // Leaf names kept for direct O(1) hits on the common types (and as a
    // safety net for STEP files whose types miss the schema registry).
    'IFCWALL', 'IFCWALLSTANDARDCASE', 'IFCDOOR', 'IFCWINDOW', 'IFCSLAB',
    'IFCCOLUMN', 'IFCBEAM', 'IFCROOF', 'IFCSTAIR', 'IFCSTAIRFLIGHT',
    'IFCRAILING', 'IFCRAMP', 'IFCRAMPFLIGHT', 'IFCPLATE', 'IFCMEMBER',
    'IFCCURTAINWALL', 'IFCFOOTING', 'IFCPILE', 'IFCBUILDINGELEMENTPROXY',
    'IFCFURNISHINGELEMENT', 'IFCFLOWSEGMENT', 'IFCFLOWTERMINAL',
    'IFCFLOWCONTROLLER', 'IFCFLOWFITTING', 'IFCSPACE', 'IFCOPENINGELEMENT',
    'IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY', 'IFCCOVERING',
]);

// Map IFC relationship type strings to RelationshipType enum
// Every schema-resolvable concrete IfcRelationship class has an exact bucket.
// The schema-union completeness test below this module's callers prevents a
// newly generated class from silently falling through (#4205).
export const REL_TYPE_MAP: Record<string, RelationshipType> = {
    'IFCRELCONTAINEDINSPATIALSTRUCTURE': RelationshipType.ContainsElements,
    'IFCRELAGGREGATES': RelationshipType.Aggregates,
    // IfcRelNests is semantically a decomposition relationship; map it
    // onto the same edge bucket so partOf checks for either traverse
    // the same graph. This is the PRIMARY edge only — SECONDARY_REL_TYPE_MAP
    // below also records every IfcRelNests edge under the distinct
    // RelationshipType.Nests, so a caller that needs to tell "nested" apart
    // from "aggregated" can, without disturbing anything that already reads
    // the Aggregates bucket (#4205).
    'IFCRELNESTS': RelationshipType.Aggregates,
    'IFCRELDEFINESBYPROPERTIES': RelationshipType.DefinesByProperties,
    'IFCRELDEFINESBYTYPE': RelationshipType.DefinesByType,
    'IFCRELDEFINESBYOBJECT': RelationshipType.DefinesByObject,
    'IFCRELDEFINESBYTEMPLATE': RelationshipType.DefinesByTemplate,
    'IFCRELOVERRIDESPROPERTIES': RelationshipType.OverridesProperties,
    'IFCRELASSOCIATESMATERIAL': RelationshipType.AssociatesMaterial,
    'IFCRELASSOCIATESCLASSIFICATION': RelationshipType.AssociatesClassification,
    'IFCRELASSOCIATESDOCUMENT': RelationshipType.AssociatesDocument,
    'IFCRELASSOCIATESAPPLIEDVALUE': RelationshipType.AssociatesAppliedValue,
    'IFCRELASSOCIATESPROFILEDEF': RelationshipType.AssociatesProfileDef,
    'IFCRELASSOCIATESPROFILEPROPERTIES': RelationshipType.AssociatesProfileProperties,
    'IFCRELVOIDSELEMENT': RelationshipType.VoidsElement,
    'IFCRELFILLSELEMENT': RelationshipType.FillsElement,
    'IFCRELCONNECTSPATHELEMENTS': RelationshipType.ConnectsPathElements,
    'IFCRELCONNECTSELEMENTS': RelationshipType.ConnectsElements,
    'IFCRELCONNECTSPORTTOELEMENT': RelationshipType.ConnectsPortToElement,
    'IFCRELCONNECTSPORTS': RelationshipType.ConnectsPorts,
    'IFCRELCONNECTSSTRUCTURALACTIVITY': RelationshipType.ConnectsStructuralActivity,
    'IFCRELCONNECTSSTRUCTURALMEMBER': RelationshipType.ConnectsStructuralMember,
    'IFCRELCONNECTSWITHECCENTRICITY': RelationshipType.ConnectsWithEccentricity,
    'IFCRELCONNECTSWITHREALIZINGELEMENTS': RelationshipType.ConnectsWithRealizingElements,
    // IfcRelConnectsStructuralElement exists only in IFC2X3. Its distinct
    // structural-member endpoint and relationship identity must not be
    // folded into IfcRelConnectsStructuralMember.
    'IFCRELCONNECTSSTRUCTURALELEMENT': RelationshipType.ConnectsStructuralElement,
    'IFCRELSPACEBOUNDARY': RelationshipType.SpaceBoundary,
    'IFCRELSPACEBOUNDARY1STLEVEL': RelationshipType.SpaceBoundary1stLevel,
    'IFCRELSPACEBOUNDARY2NDLEVEL': RelationshipType.SpaceBoundary2ndLevel,
    'IFCRELINTERACTIONREQUIREMENTS': RelationshipType.InteractionRequirements,
    'IFCRELASSIGNSTOGROUP': RelationshipType.AssignsToGroup,
    // Subtype of IfcRelAssignsToGroup (adds a Factor); same RelatingGroup /
    // RelatedObjects membership semantics, so it shares this PRIMARY edge
    // type — existing group-membership traversal (extractGroupMembersOnDemand,
    // extractRelationshipsOnDemand) is unchanged. SECONDARY_REL_TYPE_MAP below
    // also records it under the distinct RelationshipType.AssignsToGroupByFactor
    // so a caller can tell it apart from a plain assignment and look its
    // Factor value up on the relationship entity itself (#4205).
    'IFCRELASSIGNSTOGROUPBYFACTOR': RelationshipType.AssignsToGroup,
    'IFCRELASSIGNSTOPRODUCT': RelationshipType.AssignsToProduct,
    'IFCRELASSIGNSTASKS': RelationshipType.AssignsTasks,
    'IFCRELASSIGNSTOPROJECTORDER': RelationshipType.AssignsToProjectOrder,
    'IFCRELSCHEDULESCOSTITEMS': RelationshipType.SchedulesCostItems,
    'IFCRELREFERENCEDINSPATIALSTRUCTURE': RelationshipType.ReferencedInSpatialStructure,
    'IFCRELOCCUPIESSPACES': RelationshipType.OccupiesSpaces,
    // Previously not indexed at all (#4205) — each gets its own dedicated
    // edge type since no existing consumer folded it into a broader bucket
    // to preserve; the slot positions come from `getRelationshipSlotPlan`,
    // not a hand-typed layout.
    'IFCRELASSOCIATESCONSTRAINT': RelationshipType.AssociatesConstraint,
    'IFCRELASSOCIATESAPPROVAL': RelationshipType.AssociatesApproval,
    'IFCRELASSOCIATESLIBRARY': RelationshipType.AssociatesLibrary,
    'IFCRELASSIGNSTOACTOR': RelationshipType.AssignsToActor,
    'IFCRELASSIGNSTORESOURCE': RelationshipType.AssignsToResource,
    'IFCRELASSIGNSTOPROCESS': RelationshipType.AssignsToProcess,
    'IFCRELASSIGNSTOCONTROL': RelationshipType.AssignsToControl,
    'IFCRELDECLARES': RelationshipType.Declares,
    'IFCRELINTERFERESELEMENTS': RelationshipType.InterferesElements,
    'IFCRELCOVERSBLDGELEMENTS': RelationshipType.CoversBldgElements,
    'IFCRELCOVERSSPACES': RelationshipType.CoversSpaces,
    'IFCRELSERVICESBUILDINGS': RelationshipType.ServicesBuildings,
    'IFCRELPROJECTSELEMENT': RelationshipType.ProjectsElement,
    'IFCRELFLOWCONTROLELEMENTS': RelationshipType.FlowControlElements,
    'IFCRELSEQUENCE': RelationshipType.Sequence,
    // IFC4X3-only concrete subtypes; absent from the IFC2X3/IFC4 registries,
    // so `getRelationshipSlotPlan` resolves them from the IFC4X3 registry
    // (checked first) and this map entry is simply unused when parsing an
    // older schema (its STEP keyword cannot occur in that file).
    'IFCRELPOSITIONS': RelationshipType.Positions,
    'IFCRELADHERESTOELEMENT': RelationshipType.AdheresToElement,
};

/**
 * A second, distinct edge recorded IN ADDITION TO the primary one above for
 * the two IfcRelationship subtypes that {@link REL_TYPE_MAP} intentionally
 * folds into a broader bucket for backward compatibility. Absent from this
 * map means "no second edge" — every STEP keyword handled here still gets
 * its primary edge from `REL_TYPE_MAP`. Consumed by the relationship-parsing
 * loop in `columnar-parser.ts` right after the primary-edge loop.
 *
 * Keeping both a broad bucket (existing consumers keep working unchanged)
 * and a precise one (a new consumer can ask for exactly this STEP class) is
 * cheaper and lower-risk than migrating every existing Aggregates/AssignsToGroup
 * consumer to also check the narrower type — see #4205, which named
 * `spatial-hierarchy-builder.ts`, `decomposition.ts`, `owning-project.ts` and
 * the IDS `partOf`/ancestors bridge as call sites that must keep seeing
 * IfcRelNests through the Aggregates bucket.
 */
export const SECONDARY_REL_TYPE_MAP: Record<string, RelationshipType> = {
    'IFCRELNESTS': RelationshipType.Nests,
    'IFCRELASSIGNSTOGROUPBYFACTOR': RelationshipType.AssignsToGroupByFactor,
};

export const QUANTITY_TYPE_MAP: Record<string, QuantityType> = {
    'IFCQUANTITYLENGTH': QuantityType.Length,
    'IFCQUANTITYAREA': QuantityType.Area,
    'IFCQUANTITYVOLUME': QuantityType.Volume,
    'IFCQUANTITYCOUNT': QuantityType.Count,
    'IFCQUANTITYWEIGHT': QuantityType.Weight,
    'IFCQUANTITYTIME': QuantityType.Time,
    // IFC4X3 added IfcQuantityNumber; older schemas never emit it.
    'IFCQUANTITYNUMBER': QuantityType.Number,
};

// Types needed for spatial hierarchy (small subset)
export const SPATIAL_TYPES = new Set([
    'IFCPROJECT', 'IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY', 'IFCSPACE',
    'IFCFACILITY', 'IFCFACILITYPART',
    'IFCBRIDGE', 'IFCBRIDGEPART',
    'IFCROAD', 'IFCROADPART',
    'IFCRAILWAY', 'IFCRAILWAYPART',
    'IFCMARINEFACILITY',
]);

// Relationship types for on-demand property loading
export const PROPERTY_REL_TYPES = new Set([
    'IFCRELDEFINESBYPROPERTIES',
]);

// Relationship types for on-demand classification/material loading
export const ASSOCIATION_REL_TYPES = new Set([
    'IFCRELASSOCIATESCLASSIFICATION', 'IFCRELASSOCIATESMATERIAL',
    'IFCRELASSOCIATESDOCUMENT',
]);

// Relationship types needed for hierarchy and structural relationships.
//
// Schema-derived (#4205): every concrete `IfcRelationship` subtype across
// every bundled schema version, minus the 4 STEP classes routed to their own
// specialized on-demand buckets above. Before #4205 this was a hand-written
// enumeration — #3964, #3237 and #1075 each landed because it forgot one
// more class, most recently `IFCRELCONNECTSPORTTOELEMENT`/`IFCRELCONNECTSPORTS`
// (ports invisible to the relationship graph even though the entities
// themselves were parsed) and `IFCRELASSIGNSTOGROUPBYFACTOR` (every
// group/zone/system membership assigned through it silently dropped). This
// set is the GATE — a relationship type missing here is never collected and
// so never reaches `extractRelFast`.
const NON_HIERARCHY_REL_TYPES: ReadonlySet<string> = new Set([
    ...PROPERTY_REL_TYPES,
    ...ASSOCIATION_REL_TYPES,
]);
//
// Built on first use, not when this module loads: the walk reads all three
// bundled schema registries, which are decoded on first use. Before, every
// bundle that loaded the parser decoded all three at start-up (the browser
// parser worker before it could accept a parse) whatever schema the file
// declared. `scripts/lib/server-browser-type-extractors.mjs` reads this
// builder's body to find what the gate admits; keep its shape.
function buildHierarchyRelTypes(): ReadonlySet<string> {
    return new Set(
        [...getAllConcreteRelationshipTypes()].filter(t => !NON_HIERARCHY_REL_TYPES.has(t)),
    );
}

let hierarchyRelTypes: ReadonlySet<string> | undefined;

/** The hierarchy relationship gate (see above); the same set on every call. */
export function getHierarchyRelTypes(): ReadonlySet<string> {
    if (hierarchyRelTypes === undefined) hierarchyRelTypes = buildHierarchyRelTypes();
    return hierarchyRelTypes;
}

// Attributes to skip in extractAllEntityAttributes (shown elsewhere or non-displayable)
// Non-display attribute names live in `attribute-helpers.ts` (re-exported above) so
// core/properties chunks can read `SKIP_DISPLAY_ATTRS` without pulling `parser-lazy`.

// Property-related entity types for on-demand extraction
export const PROPERTY_ENTITY_TYPES = new Set([
    'IFCPROPERTYSET', 'IFCELEMENTQUANTITY',
    'IFCPROPERTYSINGLEVALUE', 'IFCPROPERTYENUMERATEDVALUE',
    'IFCPROPERTYBOUNDEDVALUE', 'IFCPROPERTYTABLEVALUE',
    'IFCPROPERTYLISTVALUE', 'IFCPROPERTYREFERENCEVALUE',
    'IFCQUANTITYLENGTH', 'IFCQUANTITYAREA', 'IFCQUANTITYVOLUME',
    'IFCQUANTITYCOUNT', 'IFCQUANTITYWEIGHT', 'IFCQUANTITYTIME',
    'IFCQUANTITYNUMBER',
]);

export const PROPERTY_CONTAINER_TYPES = new Set([
    'IFCPROPERTYSET',
    'IFCELEMENTQUANTITY',
]);

/** Helper records the load only indexes, but still reports when they are too
 * wide to build: properties and quantities that group others (#14546), and what
 * only the georeferencing step reads. A direct parse leaves that step to its
 * caller, who runs it after the load has reported, so only a list can name
 * those here; the worker counts what the step refuses, of any type (#14738). */
export const REPORTED_HELPER_TYPES = new Set([
    'IFCCOMPLEXPROPERTY', 'IFCPHYSICALCOMPLEXQUANTITY',
    'IFCRIGIDOPERATION', 'IFCMAPCONVERSIONSCALED', 'IFCGEOGRAPHICCRS', 'IFCWELLKNOWNTEXT',
    'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCCONTEXTDEPENDENTUNIT', 'IFCMONETARYUNIT',
]);

export function isIfcTypeLikeEntity(typeUpper: string): boolean {
    return typeUpper.endsWith('TYPE') || typeUpper.endsWith('STYLE');
}
