/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getInheritanceChain } from './ifc-schema.js';
import { getReference } from './attribute-helpers.js';
import { constituentMemberKey, uniqueConstituentKeys, type ConstituentWidthEntry } from './material-constituent-widths.js';
import { decodeConstituentFraction, isMaterialMemberOf, readTaperingProfileSetEndpoints } from './material-definitions.js';
import type { MaterialRecordReader } from './material-overlay.js';

interface MemberIdentity {
    materialId: number | null;
    materialName?: string;
    memberName?: string;
    kind: 'layer' | 'constituent' | 'profile' | 'list' | 'material';
    /** Zero-based position in the source definition, including repeated materials. */
    index: number;
}

export interface MaterialMember extends MemberIdentity {
    fraction: number;
    fractionSource: 'thickness' | 'fraction' | 'width-quantity' | 'equal' | 'single';
    /** Layer thickness or matching constituent Width, in metres. */
    width?: number;
}

type Mode = 'strict' | 'usage';
interface RawMember extends MemberIdentity {
    memberId?: number;
    category?: string;
    thickness?: number;
    fraction?: number;
}

export interface MaterialDefinition {
    /** Resolved set, including the target of a usage. A single member is never a set. */
    readonly setId?: number;
    readonly tapered?: boolean;
    readonly mode: Mode;
    readonly members: readonly RawMember[];
    readonly count: number;
    readonly needsWidths: boolean;
    readonly unresolved: boolean;
    readonly uniqueConstituentKeys: ReadonlySet<string>;
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();

interface Layout {
    kind: Exclude<MaterialMember['kind'], 'material'>;
    membersSlot: number | null;
    memberType: string;
    materialSlot: number | null;
    nameSlot: number | null;
}

const LAYER_LAYOUT: Layout = { kind: 'layer', membersSlot: 0, memberType: 'IFCMATERIALLAYER', materialSlot: 0, nameSlot: 3 };
const PROFILE_LAYOUT: Layout = { kind: 'profile', membersSlot: 2, memberType: 'IFCMATERIALPROFILE', materialSlot: 2, nameSlot: 0 };
const CONSTITUENT_LAYOUT: Layout = { kind: 'constituent', membersSlot: 2, memberType: 'IFCMATERIALCONSTITUENT', materialSlot: 2, nameSlot: 0 };

const layouts: Record<string, Layout> = {
    IFCMATERIALLAYERSET: LAYER_LAYOUT,
    IFCMATERIALLAYER: { ...LAYER_LAYOUT, membersSlot: null },
    IFCMATERIALLAYERWITHOFFSETS: { ...LAYER_LAYOUT, membersSlot: null },
    IFCMATERIALPROFILESET: PROFILE_LAYOUT,
    IFCMATERIALPROFILE: { ...PROFILE_LAYOUT, membersSlot: null },
    IFCMATERIALPROFILEWITHOFFSETS: { ...PROFILE_LAYOUT, membersSlot: null },
    IFCMATERIALCONSTITUENTSET: CONSTITUENT_LAYOUT,
    IFCMATERIALCONSTITUENT: { ...CONSTITUENT_LAYOUT, membersSlot: null },
    IFCMATERIALLIST: { kind: 'list', membersSlot: 0, memberType: 'IFCMATERIAL', materialSlot: null, nameSlot: null },
};

const FRACTION_EPSILON = 1e-9;

function usageTarget(typeUpper: string) {
    if (typeUpper === 'IFCMATERIALLAYERSETUSAGE') return 'IFCMATERIALLAYERSET';
    if (typeUpper === 'IFCMATERIALPROFILESETUSAGE') return 'IFCMATERIALPROFILESET';
    return undefined;
}

function nonnegative(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function name(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
}

/** Normalize in place, scaling first if summing finite measures overflowed. */
function normalize(rows: MaterialMember[], mode: Mode): boolean {
    let total = rows.reduce((sum, row) => sum + row.fraction, 0);
    // The usage index historically divides by the raw sum, even on overflow.
    if (mode === 'strict' && !Number.isFinite(total)) {
        const largest = rows.reduce((max, row) => Math.max(max, row.fraction), 0);
        for (const row of rows) row.fraction /= largest;
        total = rows.reduce((sum, row) => sum + row.fraction, 0);
    }
    if (!total) return false;
    for (const row of rows) row.fraction /= total;
    return true;
}

function splitConstituents(rows: MaterialMember[], mode: Mode): boolean {
    const missing = rows.filter(row => row.fractionSource !== 'fraction');
    let exhausted = false;
    if (missing.length) {
        const total = rows.reduce((sum, row) => sum + row.fraction, 0);
        // Fractions such as 0.7 + 0.2 + 0.1 sum to 1 only within rounding, in member order.
        const remaining = mode === 'strict' && total > 1 - FRACTION_EPSILON ? 0 : Math.max(0, 1 - total);
        exhausted = mode === 'strict' && remaining === 0;
        const byWidth = missing.every(row => row.width !== undefined) && missing.some(row => row.width);
        if (byWidth) {
            for (const row of missing) {
                row.fractionSource = 'width-quantity';
                row.fraction = row.width!;
            }
            normalize(missing, mode);
            for (const row of missing) row.fraction *= remaining;
        } else {
            // Definition-only totals historically give implicit siblings a provisional
            // share even when explicit fractions already exhaust the volume.
            const share = mode === 'usage' && !remaining ? 1 / rows.length : remaining / missing.length;
            for (const row of missing) row.fraction = share;
        }
    }
    // An explicit shortfall has no implicit member to receive the remainder.
    if (mode === 'strict' && !missing.length && rows.reduce((sum, row) => sum + row.fraction, 0) < 1 - FRACTION_EPSILON) return false;
    return normalize(rows, mode) && !exhausted;
}

function decodeLayoutMembers(
    read: MaterialRecordReader,
    definition: NonNullable<ReturnType<MaterialRecordReader>>,
    definitionId: number,
    layout: Layout,
    mode: Mode,
    indexOffset = 0,
) {
    const { kind, membersSlot, memberType, materialSlot, nameSlot } = layout;
    const direct = membersSlot === null;
    const source = direct ? [definitionId] : definition.attributes[membersSlot];
    const slots: readonly unknown[] = Array.isArray(source) ? source : [];
    const members: RawMember[] = [];
    let needsWidths = false;
    let unresolved = slots.length === 0;
    let count = 0;
    // Keep source positions: a skipped slot must not renumber later members.
    for (const [index, slot] of slots.entries()) {
        const ref = getReference(slot);
        if (ref === undefined) {
            unresolved = true;
            continue;
        }
        count++;
        const record = direct ? definition : read(ref);
        if (kind !== 'list' && (!record || (mode === 'strict' && !isMaterialMemberOf(record.type.toUpperCase(), memberType)))) {
            unresolved = true;
            continue;
        }
        const fields = record?.attributes ?? [];
        let materialId = materialSlot === null ? ref : getReference(fields[materialSlot]);
        let material = materialSlot === null ? record : materialId === undefined ? null : read(materialId);
        if (materialId !== undefined && material?.type.toUpperCase() !== 'IFCMATERIAL') {
            unresolved = true;
            if (mode === 'strict') {
                materialId = undefined;
                material = null;
            }
        }
        if (materialId === undefined && kind === 'constituent') unresolved = true;
        const rawFraction = kind === 'constituent' ? fields[3] : undefined;
        const fraction = decodeConstituentFraction(rawFraction);
        // Present invalid fractions (e.g. percent-style 70/30) fail strict resolution
        // rather than silently switching volumes to an equal or width-based split.
        if (mode === 'strict' && rawFraction != null && fraction === undefined) unresolved = true;
        if (kind === 'constituent' && fraction === undefined) needsWidths = true;
        const thickness = kind === 'layer' ? nonnegative(fields[1]) : undefined;
        members.push({
            kind, index: indexOffset + index, memberId: ref, materialId: materialId ?? null,
            memberName: nameSlot === null ? undefined : name(fields[nameSlot]),
            materialName: name(material?.attributes[0]), category: name(material?.attributes[2]),
            thickness, fraction,
        });
    }
    const uniqueKeys = kind === 'constituent' ? uniqueConstituentKeys(members) : EMPTY_KEYS;
    return { members, count, needsWidths, unresolved, slotCount: slots.length, uniqueConstituentKeys: uniqueKeys };
}

/** Decode only definition data. The same set can serve elements with different units and widths. */
export function readMaterialDefinition(
    read: MaterialRecordReader, definitionId: number, mode: Mode,
): MaterialDefinition {
    const visited = new Set<number>();
    const unavailable: MaterialDefinition = { mode, members: [], count: 0, needsWidths: false, unresolved: true, uniqueConstituentKeys: EMPTY_KEYS };
    let id = definitionId;
    while (!visited.has(id)) {
        visited.add(id);
        const definition = read(id);
        if (!definition) return unavailable;
        const typeUpper = definition.type.toUpperCase();
        const attrs = definition.attributes;
        if (typeUpper === 'IFCMATERIALPROFILESETUSAGETAPERING'
            || (mode === 'strict' && isMaterialMemberOf(typeUpper, 'IFCMATERIALPROFILESETUSAGETAPERING'))) {
            const { endpoints, unresolved: endpointUnresolved } = readTaperingProfileSetEndpoints(read, attrs);
            const members: RawMember[] = [];
            let count = 0;
            let indexOffset = 0;
            let unresolved = endpointUnresolved;
            for (const { setId } of endpoints) {
                const setRecord = read(setId);
                if (!setRecord) {
                    unresolved = true;
                    continue;
                }
                const part = decodeLayoutMembers(read, setRecord, setId, PROFILE_LAYOUT, mode, indexOffset);
                members.push(...part.members);
                count += part.count;
                indexOffset += part.slotCount;
                if (part.unresolved || part.members.length === 0) unresolved = true;
            }
            return { mode, members, count, tapered: true, needsWidths: false, unresolved, uniqueConstituentKeys: EMPTY_KEYS };
        }
        // Both modes dispatch the same usage kinds. Strict reads also admit schema subtypes.
        const expected = usageTarget(typeUpper) ?? (mode === 'strict'
            ? getInheritanceChain(typeUpper).map(type => usageTarget(type.toUpperCase())).find(Boolean)
            : undefined);
        if (expected) {
            const next = getReference(attrs[0]);
            if (next === undefined) return unavailable;
            // ForLayerSet and ForProfileSet must name a set, never a bare material.
            if (mode === 'strict' && read(next)?.type.toUpperCase() !== expected) return unavailable;
            id = next;
            continue;
        }

        const layout = layouts[typeUpper];
        if (!layout) {
            // The usage index groups unknown definitions under their own id.
            if (mode === 'strict' && typeUpper !== 'IFCMATERIAL') return unavailable;
            return { mode, count: 1, needsWidths: false, unresolved: false, uniqueConstituentKeys: EMPTY_KEYS, members: [{
                kind: 'material', index: 0, materialId: id, materialName: name(attrs[0]),
                category: typeUpper === 'IFCMATERIAL' ? name(attrs[2]) : undefined,
            }] };
        }

        const { members, count, needsWidths, unresolved, uniqueConstituentKeys: uniqueKeys } = decodeLayoutMembers(read, definition, id, layout, mode);
        const setId = layout.membersSlot !== null && layout.kind !== 'list' ? id : undefined;
        return { mode, members, count, needsWidths, unresolved, uniqueConstituentKeys: uniqueKeys, setId };
    }
    return unavailable;
}

/** Allocate fresh rows so per-occurrence normalization never mutates the cached definition. */
export function weightMaterialMembers(
    definition: MaterialDefinition, lengthScale?: number, widths?: ReadonlyMap<string, ConstituentWidthEntry>,
) {
    let widthRefused = false;
    const members = definition.members.map((raw): MaterialMember => {
        const { kind, index, materialId, materialName, memberName } = raw;
        const row: MaterialMember = {
            kind, index, materialId, materialName, memberName,
            fraction: 1 / definition.count, fractionSource: 'equal',
        };
        if (kind === 'material') {
            row.fractionSource = 'single';
        } else if (kind === 'layer') {
            row.fraction = raw.thickness ?? 0;
            row.fractionSource = 'thickness';
            if (raw.thickness !== undefined && lengthScale !== undefined) row.width = nonnegative(raw.thickness * lengthScale);
        } else if (kind === 'constituent') {
            row.fraction = raw.fraction ?? 0;
            if (raw.fraction !== undefined) row.fractionSource = 'fraction';
            if (widths?.size) {
                const key = constituentMemberKey(memberName, materialName);
                const entry = key && definition.uniqueConstituentKeys.has(key) ? widths.get(key) : undefined;
                if (entry === 'refused' && raw.fraction === undefined) widthRefused = true;
                if (typeof entry === 'number') row.width = entry;
            }
        }
        return row;
    });
    const kind = members[0]?.kind;
    const noThickness = kind === 'layer' && !normalize(members, definition.mode);
    if (noThickness) {
        const single = members.length === 1 && !definition.unresolved;
        for (const row of members) {
            row.fraction = 1 / members.length;
            row.fractionSource = single ? 'single' : 'equal';
        }
    }
    const allocated = kind !== 'constituent' || splitConstituents(members, definition.mode);
    const ambiguousLayers = noThickness && members.length > 1 && definition.mode === 'strict';
    // Missing thickness or a taper prevents splitting a volume, but does
    // not prevent identifying the materials for a common density (#16154).
    const unknownShares = definition.mode === 'strict' && (definition.tapered
        || definition.members.some(member => member.kind === 'layer' && member.thickness === undefined));
    return { members, widthRefused, unresolved: definition.unresolved || !allocated || ambiguousLayers || unknownShares };
}
