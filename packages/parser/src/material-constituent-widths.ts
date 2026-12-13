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

const key = (value: unknown) => typeof value === 'string' ? value.trim().toLowerCase() : '';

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
    const members = materials.flatMap(info => info.constituents ?? []);
    const counts = new Map<string, number>();
    for (const member of members) {
        const name = key(member.name) || key(member.materialName);
        if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const widths = new Map<string, number | undefined>();
    const extractor = new EntityExtractor(store.source);
    let remaining = 4096;
    let projectScale: number | undefined;
    let unitReads = 0;
    const readUnit = (id: number) => ++unitReads > 512 ? null : read(id);
    for (const id of ids) {
        const set = read(id);
        if (set?.type.toUpperCase() !== 'IFCELEMENTQUANTITY') continue;
        const refs = set.attributes[5];
        if (!Array.isArray(refs) || (remaining -= refs.length) < 0) return;
        for (const ref of refs) {
            const complex = typeof ref === 'number' ? read(ref) : null;
            if (complex?.type.toUpperCase() !== 'IFCPHYSICALCOMPLEXQUANTITY') continue;
            const [label, , children, discrimination] = complex.attributes;
            const name = key(label);
            if (key(discrimination) !== 'layer' || counts.get(name) !== 1) continue;
            const duplicate = widths.has(name);
            widths.set(name, undefined);
            if (duplicate || !Array.isArray(children)) continue;
            if ((remaining -= children.length) < 0) return;
            let found = false;
            for (const child of children) {
                const quantity = typeof child === 'number' ? read(child) : null;
                if (quantity?.type.toUpperCase() !== 'IFCQUANTITYLENGTH') continue;
                const [field, , unit, length] = quantity.attributes;
                if (!['width', 'thickness'].includes(key(field))) continue;
                if (found) { widths.set(name, undefined); break; }
                found = true;
                const value = getNumber(length);
                if (value === undefined || value < 0) continue;
                let scale: number;
                if (unit == null) {
                    scale = projectScale ??= resolveEntityLengthUnitScale(store.source, store.entityIndex, store.relationships, entityId);
                } else {
                    const unitId = getReference(unit);
                    const explicit = unitId ? resolveUnitByRef(extractor, store.entityIndex, unitId, readUnit) : null;
                    if (explicit?.unitType !== 'LENGTHUNIT') continue;
                    scale = explicit.resolved.siScale;
                }
                if (scale > 0 && Number.isFinite(value * scale)) widths.set(name, value * scale);
            }
        }
    }
    for (const member of members) {
        const width = widths.get(key(member.name) || key(member.materialName));
        if (width !== undefined) member.thickness = width;
    }
}
