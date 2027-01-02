/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-derived relationship attribute slots (#4205).
 *
 * Carries the compact slot-plan table and concrete `IfcRelationship` lists
 * derived from the bundled IFC2X3, IFC4, and IFC4X3 EXPRESS registries so
 * `parser.worker.ts` does not need to bundle the 487 KB full registries just
 * to resolve relationship endpoints. `relationship-schema-slots.test.ts`
 * and `parser-worker-trim3-parity.test.ts` pin every row against the full
 * decoded registries and `apps/server/tests/golden/relationship-slots.json`.
 */

import type { SchemaVersionWithRegistry } from './generated/schema-registry-by-version.js';

/** One relating/related attribute's position and cardinality. */
interface RelationshipSlot {
    /** 0-based position AFTER the 4 shared IfcRoot+IfcRelationship attrs
     *  (GlobalId, OwnerHistory, Name, Description) that every
     *  `IfcRelationship` subtype starts with. */
    index: number;
    /** True when the attribute is a LIST/SET (read as a ref list); false
     *  for a single reference. Informational only — `readRefList` already
     *  accepts both forms, so callers may ignore this and always read a
     *  list, taking the first id for a known-single slot. */
    isList: boolean;
}

/** Where to find the relating (one) and related (one-or-many) object
 *  reference(s) inside a concrete `IfcRelationship` subtype's attributes. */
export interface RelationshipSlotPlan {
    relating: RelationshipSlot;
    related: RelationshipSlot;
}

/**
 * What the byte reader (`extractRelFast`) needs per class: the two slots in
 * the order they are written, and the position of the class's last declared
 * attribute. A slot there must be followed by the record's own `)`, not by
 * another value, or the record was misread (#9192).
 */
export interface RelationshipReadPlan {
    slots: RelationshipSlotPlan;
    /** The relating and related slots, sorted by attribute position. */
    order: readonly [RelationshipReadSlot, RelationshipReadSlot];
    /** Position of the last declared attribute, counted like `RelationshipSlot.index`. */
    lastIndex: number;
}
interface RelationshipReadSlot extends RelationshipSlot { relating: boolean }

/** [relatingIndex, relatingIsList, relatedIndex, relatedIsList, lastIndex] (post-IfcRoot 0-based). */
type CompactPlanTuple = readonly [number, 0 | 1, number, 0 | 1, number];

const VERSIONS: readonly SchemaVersionWithRegistry[] = ['IFC4X3', 'IFC4', 'IFC2X3'];

/** Relationship classes with identical slot plans across IFC2X3, IFC4, and IFC4X3. */
const COMMON_PLANS: Readonly<Record<string, CompactPlanTuple>> = {
    IFCRELAGGREGATES: [0, 0, 1, 1, 1],
    IFCRELASSIGNSTOACTOR: [2, 0, 0, 1, 3],
    IFCRELASSIGNSTOCONTROL: [2, 0, 0, 1, 2],
    IFCRELASSIGNSTOGROUP: [2, 0, 0, 1, 2],
    IFCRELASSIGNSTOPROCESS: [2, 0, 0, 1, 3],
    IFCRELASSIGNSTOPRODUCT: [2, 0, 0, 1, 2],
    IFCRELASSIGNSTORESOURCE: [2, 0, 0, 1, 2],
    IFCRELASSOCIATESAPPROVAL: [1, 0, 0, 1, 1],
    IFCRELASSOCIATESCLASSIFICATION: [1, 0, 0, 1, 1],
    IFCRELASSOCIATESCONSTRAINT: [2, 0, 0, 1, 2],
    IFCRELASSOCIATESDOCUMENT: [1, 0, 0, 1, 1],
    IFCRELASSOCIATESLIBRARY: [1, 0, 0, 1, 1],
    IFCRELASSOCIATESMATERIAL: [1, 0, 0, 1, 1],
    IFCRELCONNECTSELEMENTS: [1, 0, 2, 0, 2],
    IFCRELCONNECTSPATHELEMENTS: [1, 0, 2, 0, 6],
    IFCRELCONNECTSPORTS: [0, 0, 1, 0, 2],
    IFCRELCONNECTSPORTTOELEMENT: [0, 0, 1, 0, 1],
    IFCRELCONNECTSSTRUCTURALACTIVITY: [0, 0, 1, 0, 1],
    IFCRELCONNECTSSTRUCTURALMEMBER: [0, 0, 1, 0, 5],
    IFCRELCONNECTSWITHECCENTRICITY: [0, 0, 1, 0, 6],
    IFCRELCONNECTSWITHREALIZINGELEMENTS: [1, 0, 2, 0, 4],
    IFCRELCONTAINEDINSPATIALSTRUCTURE: [1, 0, 0, 1, 1],
    IFCRELCOVERSBLDGELEMENTS: [0, 0, 1, 1, 1],
    IFCRELCOVERSSPACES: [0, 0, 1, 1, 1],
    IFCRELDEFINESBYTYPE: [1, 0, 0, 1, 1],
    IFCRELFILLSELEMENT: [0, 0, 1, 0, 1],
    IFCRELFLOWCONTROLELEMENTS: [1, 0, 0, 1, 1],
    IFCRELNESTS: [0, 0, 1, 1, 1],
    IFCRELPROJECTSELEMENT: [0, 0, 1, 0, 1],
    IFCRELREFERENCEDINSPATIALSTRUCTURE: [1, 0, 0, 1, 1],
    IFCRELSERVICESBUILDINGS: [0, 0, 1, 1, 1],
    IFCRELSPACEBOUNDARY: [0, 0, 1, 0, 4],
    IFCRELVOIDSELEMENT: [0, 0, 1, 0, 1],
};

/** Relationship classes scoped to a subset of schemas or with version-specific layouts. */
const VERSION_PLANS: Readonly<Record<string, Partial<Record<SchemaVersionWithRegistry, CompactPlanTuple>>>> = {
    IFCRELADHERESTOELEMENT: { IFC4X3: [0, 0, 1, 1, 1] },
    IFCRELASSIGNSTASKS: { IFC2X3: [2, 0, 0, 1, 3] },
    IFCRELASSIGNSTOGROUPBYFACTOR: { IFC4X3: [2, 0, 0, 1, 3], IFC4: [2, 0, 0, 1, 3] },
    IFCRELASSIGNSTOPROJECTORDER: { IFC2X3: [2, 0, 0, 1, 2] },
    IFCRELASSOCIATESAPPLIEDVALUE: { IFC2X3: [1, 0, 0, 1, 1] },
    IFCRELASSOCIATESPROFILEDEF: { IFC4X3: [1, 0, 0, 1, 1] },
    IFCRELASSOCIATESPROFILEPROPERTIES: { IFC2X3: [1, 0, 0, 1, 3] },
    IFCRELCONNECTSSTRUCTURALELEMENT: { IFC2X3: [0, 0, 1, 0, 1] },
    IFCRELDECLARES: { IFC4X3: [0, 0, 1, 1, 1], IFC4: [0, 0, 1, 1, 1] },
    IFCRELDECOMPOSES: { IFC2X3: [0, 0, 1, 1, 1] },
    IFCRELDEFINESBYOBJECT: { IFC4X3: [1, 0, 0, 1, 1], IFC4: [1, 0, 0, 1, 1] },
    IFCRELDEFINESBYPROPERTIES: { IFC4X3: [1, 1, 0, 1, 1], IFC4: [1, 1, 0, 1, 1], IFC2X3: [1, 0, 0, 1, 1] },
    IFCRELDEFINESBYTEMPLATE: { IFC4X3: [1, 0, 0, 1, 1], IFC4: [1, 0, 0, 1, 1] },
    IFCRELINTERACTIONREQUIREMENTS: { IFC2X3: [4, 0, 3, 0, 4] },
    IFCRELINTERFERESELEMENTS: { IFC4X3: [0, 0, 1, 0, 5], IFC4: [0, 0, 1, 0, 4] },
    IFCRELOCCUPIESSPACES: { IFC2X3: [2, 0, 0, 1, 3] },
    IFCRELOVERRIDESPROPERTIES: { IFC2X3: [1, 0, 0, 1, 2] },
    IFCRELPOSITIONS: { IFC4X3: [0, 0, 1, 1, 1] },
    IFCRELSCHEDULESCOSTITEMS: { IFC2X3: [2, 0, 0, 1, 2] },
    IFCRELSEQUENCE: { IFC4X3: [0, 0, 1, 0, 4], IFC4: [0, 0, 1, 0, 4], IFC2X3: [0, 0, 1, 0, 3] },
    IFCRELSPACEBOUNDARY1STLEVEL: { IFC4X3: [0, 0, 1, 0, 5], IFC4: [0, 0, 1, 0, 5] },
    IFCRELSPACEBOUNDARY2NDLEVEL: { IFC4X3: [0, 0, 1, 0, 6], IFC4: [0, 0, 1, 0, 6] },
};

function buildReadPlan(tuple: CompactPlanTuple): RelationshipReadPlan {
    const relatingSlot: RelationshipSlot = { index: tuple[0], isList: tuple[1] === 1 };
    const relatedSlot: RelationshipSlot = { index: tuple[2], isList: tuple[3] === 1 };
    const relating: RelationshipReadSlot = { ...relatingSlot, relating: true };
    const related: RelationshipReadSlot = { ...relatedSlot, relating: false };
    return {
        slots: { relating: relatingSlot, related: relatedSlot },
        order: relating.index < related.index ? [relating, related] : [related, relating],
        lastIndex: tuple[4],
    };
}

const PLAN_CACHE = new Map<string, RelationshipReadPlan | undefined>();

/**
 * The relating/related attribute slots for a STEP relationship keyword
 * (e.g. `'IFCRELASSIGNSTOACTOR'`), or `undefined` if the type is unknown to
 * every bundled schema, or is an `IfcRelationship` subtype whose layout
 * this convention-based walk cannot resolve (only the non-binary, concrete
 * IFC2X3 base IfcRelAssociates — see `relationship-schema-slots.test.ts`).
 */
export function getRelationshipSlotPlan(
    typeUpper: string,
    schemaVersion?: SchemaVersionWithRegistry | string,
): RelationshipSlotPlan | undefined {
    return getRelationshipReadPlan(typeUpper, schemaVersion)?.slots;
}

/** {@link getRelationshipSlotPlan} with what the byte reader checks the record against. */
export function getRelationshipReadPlan(
    typeUpper: string,
    schemaVersion?: SchemaVersionWithRegistry | string,
): RelationshipReadPlan | undefined {
    const cacheKey = `${schemaVersion ?? '*'}:${typeUpper}`;
    const cached = PLAN_CACHE.get(cacheKey);
    if (cached !== undefined || PLAN_CACHE.has(cacheKey)) return cached;

    const key = typeUpper.toUpperCase();
    let tuple: CompactPlanTuple | undefined;
    if (Object.hasOwn(COMMON_PLANS, key)) {
        tuple = COMMON_PLANS[key];
    } else if (Object.hasOwn(VERSION_PLANS, key)) {
        const byVersion = VERSION_PLANS[key];
        const versions = VERSIONS.includes(schemaVersion as SchemaVersionWithRegistry)
            ? [schemaVersion as SchemaVersionWithRegistry]
            : VERSIONS;
        for (const version of versions) {
            const candidate = byVersion[version];
            if (candidate !== undefined) {
                tuple = candidate;
                break;
            }
        }
    }
    const plan = tuple !== undefined ? buildReadPlan(tuple) : undefined;
    PLAN_CACHE.set(cacheKey, plan);
    return plan;
}

/** Concrete (non-abstract) `IfcRelationship` subtype STEP keywords per schema, in registry order. */
const CONCRETE_TYPES_BY_VERSION: Record<SchemaVersionWithRegistry, readonly string[]> = {
    IFC2X3: ['IFCRELAGGREGATES', 'IFCRELASSIGNSTASKS', 'IFCRELASSIGNSTOACTOR', 'IFCRELASSIGNSTOCONTROL', 'IFCRELASSIGNSTOGROUP', 'IFCRELASSIGNSTOPROCESS', 'IFCRELASSIGNSTOPRODUCT', 'IFCRELASSIGNSTOPROJECTORDER', 'IFCRELASSIGNSTORESOURCE', 'IFCRELASSOCIATES', 'IFCRELASSOCIATESAPPLIEDVALUE', 'IFCRELASSOCIATESAPPROVAL', 'IFCRELASSOCIATESCLASSIFICATION', 'IFCRELASSOCIATESCONSTRAINT', 'IFCRELASSOCIATESDOCUMENT', 'IFCRELASSOCIATESLIBRARY', 'IFCRELASSOCIATESMATERIAL', 'IFCRELASSOCIATESPROFILEPROPERTIES', 'IFCRELCONNECTSELEMENTS', 'IFCRELCONNECTSPATHELEMENTS', 'IFCRELCONNECTSPORTTOELEMENT', 'IFCRELCONNECTSPORTS', 'IFCRELCONNECTSSTRUCTURALACTIVITY', 'IFCRELCONNECTSSTRUCTURALELEMENT', 'IFCRELCONNECTSSTRUCTURALMEMBER', 'IFCRELCONNECTSWITHECCENTRICITY', 'IFCRELCONNECTSWITHREALIZINGELEMENTS', 'IFCRELCONTAINEDINSPATIALSTRUCTURE', 'IFCRELCOVERSBLDGELEMENTS', 'IFCRELCOVERSSPACES', 'IFCRELDEFINESBYPROPERTIES', 'IFCRELDEFINESBYTYPE', 'IFCRELFILLSELEMENT', 'IFCRELFLOWCONTROLELEMENTS', 'IFCRELINTERACTIONREQUIREMENTS', 'IFCRELNESTS', 'IFCRELOCCUPIESSPACES', 'IFCRELOVERRIDESPROPERTIES', 'IFCRELPROJECTSELEMENT', 'IFCRELREFERENCEDINSPATIALSTRUCTURE', 'IFCRELSCHEDULESCOSTITEMS', 'IFCRELSEQUENCE', 'IFCRELSERVICESBUILDINGS', 'IFCRELSPACEBOUNDARY', 'IFCRELVOIDSELEMENT'],
    IFC4: ['IFCRELAGGREGATES', 'IFCRELASSIGNSTOACTOR', 'IFCRELASSIGNSTOCONTROL', 'IFCRELASSIGNSTOGROUP', 'IFCRELASSIGNSTOGROUPBYFACTOR', 'IFCRELASSIGNSTOPROCESS', 'IFCRELASSIGNSTOPRODUCT', 'IFCRELASSIGNSTORESOURCE', 'IFCRELASSOCIATESAPPROVAL', 'IFCRELASSOCIATESCLASSIFICATION', 'IFCRELASSOCIATESCONSTRAINT', 'IFCRELASSOCIATESDOCUMENT', 'IFCRELASSOCIATESLIBRARY', 'IFCRELASSOCIATESMATERIAL', 'IFCRELCONNECTSELEMENTS', 'IFCRELCONNECTSPATHELEMENTS', 'IFCRELCONNECTSPORTTOELEMENT', 'IFCRELCONNECTSPORTS', 'IFCRELCONNECTSSTRUCTURALACTIVITY', 'IFCRELCONNECTSSTRUCTURALMEMBER', 'IFCRELCONNECTSWITHECCENTRICITY', 'IFCRELCONNECTSWITHREALIZINGELEMENTS', 'IFCRELCONTAINEDINSPATIALSTRUCTURE', 'IFCRELCOVERSBLDGELEMENTS', 'IFCRELCOVERSSPACES', 'IFCRELDECLARES', 'IFCRELDEFINESBYOBJECT', 'IFCRELDEFINESBYPROPERTIES', 'IFCRELDEFINESBYTEMPLATE', 'IFCRELDEFINESBYTYPE', 'IFCRELFILLSELEMENT', 'IFCRELFLOWCONTROLELEMENTS', 'IFCRELINTERFERESELEMENTS', 'IFCRELNESTS', 'IFCRELPROJECTSELEMENT', 'IFCRELREFERENCEDINSPATIALSTRUCTURE', 'IFCRELSEQUENCE', 'IFCRELSERVICESBUILDINGS', 'IFCRELSPACEBOUNDARY', 'IFCRELSPACEBOUNDARY1STLEVEL', 'IFCRELSPACEBOUNDARY2NDLEVEL', 'IFCRELVOIDSELEMENT'],
    IFC4X3: ['IFCRELADHERESTOELEMENT', 'IFCRELAGGREGATES', 'IFCRELASSIGNSTOACTOR', 'IFCRELASSIGNSTOCONTROL', 'IFCRELASSIGNSTOGROUP', 'IFCRELASSIGNSTOGROUPBYFACTOR', 'IFCRELASSIGNSTOPROCESS', 'IFCRELASSIGNSTOPRODUCT', 'IFCRELASSIGNSTORESOURCE', 'IFCRELASSOCIATESAPPROVAL', 'IFCRELASSOCIATESCLASSIFICATION', 'IFCRELASSOCIATESCONSTRAINT', 'IFCRELASSOCIATESDOCUMENT', 'IFCRELASSOCIATESLIBRARY', 'IFCRELASSOCIATESMATERIAL', 'IFCRELASSOCIATESPROFILEDEF', 'IFCRELCONNECTSELEMENTS', 'IFCRELCONNECTSPATHELEMENTS', 'IFCRELCONNECTSPORTTOELEMENT', 'IFCRELCONNECTSPORTS', 'IFCRELCONNECTSSTRUCTURALACTIVITY', 'IFCRELCONNECTSSTRUCTURALMEMBER', 'IFCRELCONNECTSWITHECCENTRICITY', 'IFCRELCONNECTSWITHREALIZINGELEMENTS', 'IFCRELCONTAINEDINSPATIALSTRUCTURE', 'IFCRELCOVERSBLDGELEMENTS', 'IFCRELCOVERSSPACES', 'IFCRELDECLARES', 'IFCRELDEFINESBYOBJECT', 'IFCRELDEFINESBYPROPERTIES', 'IFCRELDEFINESBYTEMPLATE', 'IFCRELDEFINESBYTYPE', 'IFCRELFILLSELEMENT', 'IFCRELFLOWCONTROLELEMENTS', 'IFCRELINTERFERESELEMENTS', 'IFCRELNESTS', 'IFCRELPOSITIONS', 'IFCRELPROJECTSELEMENT', 'IFCRELREFERENCEDINSPATIALSTRUCTURE', 'IFCRELSEQUENCE', 'IFCRELSERVICESBUILDINGS', 'IFCRELSPACEBOUNDARY', 'IFCRELSPACEBOUNDARY1STLEVEL', 'IFCRELSPACEBOUNDARY2NDLEVEL', 'IFCRELVOIDSELEMENT'],
};

const CONCRETE_TYPES_CACHE = new Map<SchemaVersionWithRegistry, ReadonlySet<string>>();

/** Every concrete (non-abstract) `IfcRelationship` subtype STEP keyword in
 *  one schema version, upper-cased. */
export function getConcreteRelationshipTypes(version: SchemaVersionWithRegistry): ReadonlySet<string> {
    const cached = CONCRETE_TYPES_CACHE.get(version);
    if (cached) return cached;
    if (!Object.prototype.hasOwnProperty.call(CONCRETE_TYPES_BY_VERSION, version)) {
        throw new Error(
            `getSchemaRegistryForVersion(${JSON.stringify(version)}): no codegen-generated registry exists for ` +
                `this schema version. Supported versions: ${Object.keys(CONCRETE_TYPES_BY_VERSION).join(', ')}.`,
        );
    }
    const result: ReadonlySet<string> = new Set(CONCRETE_TYPES_BY_VERSION[version]);
    CONCRETE_TYPES_CACHE.set(version, result);
    return result;
}

let UNION_CACHE: ReadonlySet<string> | undefined;

/**
 * The schema-derived GATE: every concrete `IfcRelationship` subtype STEP
 * keyword across every bundled schema version, upper-cased. Replaces a
 * hand-written enumeration that #3964, #3237, #1075 and #4205 each found
 * missing one more class from.
 */
export function getAllConcreteRelationshipTypes(): ReadonlySet<string> {
    if (UNION_CACHE) return UNION_CACHE;
    const union = new Set<string>();
    for (const version of VERSIONS) {
        for (const t of getConcreteRelationshipTypes(version)) union.add(t);
    }
    UNION_CACHE = union;
    return union;
}
