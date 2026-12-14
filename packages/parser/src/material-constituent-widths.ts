/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getNumber, getReference } from './attribute-helpers.js';
import type { IfcDataStore } from './columnar-parser.js';
import { EntityExtractor } from './entity-extractor.js';
import type { MaterialRecordReader } from './material-overlay.js';
import type { MaterialInfo } from './material-resolver.js';
import { resolveUnitByRef } from './project-units.js';
import { resolveEntityLengthUnitScale } from './unit-extractor.js';

const constituentWidthKey = (value: unknown) => typeof value === 'string' ? value.trim().toLowerCase() : '';

export const constituentMemberKey = (memberName: unknown, materialName?: unknown) =>
    constituentWidthKey(memberName) || constituentWidthKey(materialName);

const isConstituentWidthDiscrimination = (discrimination: unknown) =>
    constituentWidthKey(discrimination) === 'layer';

const isConstituentWidthQuantityName = (name: unknown) => {
    const key = constituentWidthKey(name);
    return key === 'width' || key === 'thickness';
};

export function uniqueConstituentKeys(
    members: Iterable<{ name?: unknown; memberName?: unknown; materialName?: unknown }>,
): Set<string> {
    const seen = new Set<string>();
    const unique = new Set<string>();
    for (const member of members) {
        const key = constituentMemberKey(member.name ?? member.memberName, member.materialName);
        if (!key) continue;
        if (seen.has(key)) unique.delete(key);
        else {
            seen.add(key);
            unique.add(key);
        }
    }
    return unique;
}

export function selectSingleConstituentWidth<T>(
    children: Iterable<T>,
    isLength: (child: T) => boolean,
    childName: (child: T) => unknown,
    toMetres: (child: T) => number | undefined,
): number | 'none' | 'refused' {
    let result: number | 'none' | 'refused' = 'none';
    for (const child of children) {
        if (!isLength(child) || !isConstituentWidthQuantityName(childName(child))) continue;
        if (result !== 'none') return 'refused';
        result = toMetres(child) ?? 'refused';
    }
    return result;
}

export type ConstituentWidthEntry = number | 'no-width' | 'refused';

/**
 * Shared constituent Layer width collector: only a unique constituent matches a
 * unique Layer complex group by name. Distinct duplicate groups (by entity id)
 * refuse the slot; repeat references to one group count once.
 */
export function createConstituentWidthCollector(allowedKeys: ReadonlySet<string>) {
    const entries = new Map<string, ConstituentWidthEntry>();
    const seenGroups = new Set<number>();
    const visitGroup = (
        label: unknown,
        discrimination: unknown,
        readWidth: () => number | 'none' | 'refused',
        groupId?: number,
    ): void => {
        if (groupId !== undefined && seenGroups.has(groupId)) return;
        const key = constituentWidthKey(label);
        if (!key || !isConstituentWidthDiscrimination(discrimination) || !allowedKeys.has(key)) return;
        if (groupId !== undefined) seenGroups.add(groupId);
        if (entries.has(key)) {
            entries.set(key, 'refused');
            return;
        }
        const resolved = readWidth();
        entries.set(key, resolved === 'none' ? 'no-width' : resolved);
    };
    return { entries, visitGroup };
}

type ChildQuantity = ReturnType<MaterialRecordReader>;

function* readChildren(children: readonly unknown[], read: MaterialRecordReader): Iterable<ChildQuantity> {
    for (const child of children) {
        yield typeof child === 'number' ? read(child) : null;
    }
}

/**
 * Some reference-view exports keep layer widths in occurrence quantities.
 * Join only a unique constituent to a unique Layer complex by name. Never
 * flatten HasQuantities into the element's editable quantities or use the
 * element's overall Width. A duplicate or incomplete match has no width.
 */
export function attachConstituentWidths(
    store: IfcDataStore, entityId: number, materials: MaterialInfo[], read: MaterialRecordReader,
): void {
    const ids = store.onDemandQuantityMap?.get(entityId);
    if (!ids?.length || ids.length > 256) return;
    const perMaterial = materials
        .filter(info => info.constituents?.length)
        .map(info => ({ members: info.constituents!, unique: uniqueConstituentKeys(info.constituents!) }));
    const allowedKeys = new Set<string>();
    for (const { unique } of perMaterial) {
        for (const key of unique) allowedKeys.add(key);
    }
    const collector = createConstituentWidthCollector(allowedKeys);
    const extractor = new EntityExtractor(store.source);
    let remaining = 4096;
    let projectScale: number | undefined;
    let unitReads = 0;
    const readUnit = (id: number) => ++unitReads > 512 ? null : read(id);
    for (const id of new Set(ids)) {
        const set = read(id);
        if (set?.type.toUpperCase() !== 'IFCELEMENTQUANTITY') continue;
        const refs = set.attributes[5];
        if (!Array.isArray(refs) || (remaining -= refs.length) < 0) return;
        for (const ref of refs) {
            const complex = typeof ref === 'number' ? read(ref) : null;
            if (complex?.type.toUpperCase() !== 'IFCPHYSICALCOMPLEXQUANTITY') continue;
            const [label, , children, discrimination] = complex.attributes;
            let budgetExceeded = false;
            collector.visitGroup(label, discrimination, () => {
                if (!Array.isArray(children)) return 'refused';
                if ((remaining -= children.length) < 0) {
                    budgetExceeded = true;
                    return 'refused';
                }
                return selectSingleConstituentWidth(
                    readChildren(children, read),
                    quantity => quantity?.type.toUpperCase() === 'IFCQUANTITYLENGTH',
                    quantity => quantity!.attributes[0],
                    quantity => {
                        const [, , unit, length] = quantity!.attributes;
                        const value = getNumber(length);
                        if (value === undefined || value < 0) return undefined;
                        let scale: number;
                        if (unit == null) {
                            scale = projectScale ??= resolveEntityLengthUnitScale(store.source, store.entityIndex, store.relationships, entityId);
                        } else {
                            const unitId = getReference(unit);
                            const explicit = unitId ? resolveUnitByRef(extractor, store.entityIndex, unitId, readUnit) : null;
                            if (explicit?.unitType !== 'LENGTHUNIT') return undefined;
                            scale = explicit.resolved.siScale;
                        }
                        return scale > 0 && Number.isFinite(value * scale) ? value * scale : undefined;
                    },
                );
            }, ref);
            if (budgetExceeded) return;
        }
    }
    for (const { members, unique } of perMaterial) {
        for (const member of members) {
            const key = constituentMemberKey(member.name, member.materialName);
            if (!key || !unique.has(key)) continue;
            const width = collector.entries.get(key);
            if (typeof width === 'number') member.thickness = width;
        }
    }
}
