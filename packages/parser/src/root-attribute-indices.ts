/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker-safe IfcRoot display-attribute index lookup and extraction.
 *
 * Split out of `columnar-parser-root-attributes.ts` so the parser worker can
 * resolve GlobalId/Name/Description/ObjectType/Tag/LongName indices from
 * `worker-schema-facts.ts` without bundling the main-thread on-demand
 * attribute readers (`extractAllEntityAttributes`, `getRawNamedAttributes`,
 * `structural-step-values.ts`, and the full EXPRESS schema registries).
 */

import type { IfcEntity } from '@ifc-lite/data';
import { isDerivedAttr } from './decoded-step-kind.js';
import { lookupIfc4RootAttrTuple } from './worker-schema-facts.js';

export interface RootAttrIndices {
    known: boolean;
    globalId: number;
    name: number;
    description: number;
    objectType: number;
    tag: number;
    longName: number;
}

const UNKNOWN_ROOT_ATTR_INDICES: RootAttrIndices = {
    known: false,
    globalId: -1,
    name: -1,
    description: -1,
    objectType: -1,
    tag: -1,
    longName: -1,
};

const rootAttrIndexCache = new Map<string, RootAttrIndices>();

export function getRootAttrIndices(type: string): RootAttrIndices {
    const cached = rootAttrIndexCache.get(type);
    if (cached) return cached;
    const { tuple, cacheable } = lookupIfc4RootAttrTuple(type);
    const idx = tuple === undefined
        ? UNKNOWN_ROOT_ATTR_INDICES
        : {
            known: true,
            globalId: tuple[0],
            name: tuple[1],
            description: tuple[2],
            objectType: tuple[3],
            tag: tuple[4],
            longName: tuple[5],
        };
    if (cacheable) rootAttrIndexCache.set(type, idx);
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
    entity: IfcEntity
): { globalId: string; name: string; description: string; objectType: string; tag: string } {
    const attrs = entity.attributes || [];
    const enumIdx = entity.enumAttrIndices;
    const idx = getRootAttrIndices(entity.type);
    const pick = (schemaIndex: number, fallbackIndex: number): string => {
        const i = idx.known ? schemaIndex : fallbackIndex;
        const raw = i >= 0 ? attrs[i] : undefined;
        if (typeof raw !== 'string') return '';
        if (isDerivedAttr(attrs, i)) return '';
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
    const attrs = entity.attributes || [];
    const raw = attrs[idx.longName];
    return typeof raw === 'string' && !isDerivedAttr(attrs, idx.longName) ? raw : '';
}
