/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { iterateEffectiveEntities } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { effectiveMetadataRecord, type MetadataReadView } from './effective-metadata-record.js';
import { declaredProjectUnits } from './project-unit-set.js';
import { getReference } from './attribute-helpers.js';
import { extractProjectUnits, ProjectUnits, ProjectUnitReadError, type UnitEntityReader } from './project-units.js';
import { isOtherUnit } from './unit-record-type.js';
import { orderIdsByByteOffset } from './file-order.js';

export const MAX_PROJECTS = 256;

/** Keep one extra id for overflow detection when a caller limits its inventory. */
export function liveProjectIds(store: IfcDataStore, view?: MetadataReadView, limit = Infinity): number[] {
    const ids: number[] = [];
    for (const row of iterateEffectiveEntities(store, view, ['IfcProject'])) {
        ids.push(row.expressId);
        if (ids.length > limit) break;
    }
    // @raw-entity-enumeration-ok live IfcProject ids already came from iterateEffectiveEntities; byId only supplies immutable source byteOffset
    return ids.length > 1 ? orderIdsByByteOffset(ids, store.entityIndex?.byId) : ids;
}

/** Whether the view takes away a project the store holds or its unit assignment, or puts another assignment in its place. */
function unitContextEdited(store: IfcDataStore, view: MetadataReadView): boolean {
    const live = new Set(liveProjectIds(store, view));
    for (const { expressId } of iterateEffectiveEntities(store, undefined, ['IfcProject'])) {
        if (!live.has(expressId) || editsUnitContext(view, expressId)) return true;
    }
    return false;
}

function editsUnitContext(view: MetadataReadView, projectId: number): boolean {
    return view.getPositionalMutationsForEntity(projectId)?.has(8) === true
        || view.getAttributeMutationsForEntity(projectId).some(edit => edit.name === 'UnitsInContext');
}

export interface CurrentProjectUnitResult {
    status: 'available' | 'unavailable';
    reason: string | null;
    value: ProjectUnits | null;
}

/**
 * The members of a unit assignment that a read of only some unit types has to look at. A deleted unit has no current
 * record that says its type, so the one of the file does: a deleted angle unit is no reason to refuse lengths (#15039).
 * Only the list is shortened. A unit that is built from a deleted one stays unreadable.
 */
function neededMembers(store: IfcDataStore, view: MetadataReadView, members: readonly unknown[], types: ReadonlySet<string>): readonly unknown[] {
    const needed = members.filter(member => {
        const id = getReference(member);
        return id === undefined || !view.isDeleted(id) || !isOtherUnit(effectiveMetadataRecord(store, id), types);
    });
    return needed.length > 0 ? needed : members;
}

/** Strict native display context for the model and its optional overlay (#7353). */
export function readCurrentProjectUnits(
    store: IfcDataStore, view?: MetadataReadView, projectId?: number, types?: ReadonlySet<string>,
): CurrentProjectUnitResult {
    const stated = declaredProjectUnits(store.entityIndex);
    if (stated) return view && unitContextEdited(store, view)
        ? { status: 'unavailable', reason: 'Native project unit context was edited', value: null }
        : { status: 'available', reason: null, value: stated };
    if (!view && !store.source?.length) {
        return { status: 'unavailable', reason: 'Native project units require source or a surviving mutation view', value: null };
    }
    try {
        const projects = liveProjectIds(store, view, MAX_PROJECTS);
        if (projects.length > MAX_PROJECTS) throw new ProjectUnitReadError('Native project inventory exceeds the read limit');
        const selected = projectId ?? projects[0];
        if (selected === undefined) {
            // A source with no project keeps the canonical undeclared-unit convention.
            for (const _project of iterateEffectiveEntities(store, undefined, ['IfcProject'])) {
                throw new ProjectUnitReadError('Native project unit context was deleted or retyped');
            }
            return { status: 'available', reason: null, value: ProjectUnits.empty() };
        }
        if (!projects.includes(selected)) throw new ProjectUnitReadError('Native owning project is unavailable');
        const read: UnitEntityReader = id => {
            const record = effectiveMetadataRecord(store, id, view);
            if (!record) throw new ProjectUnitReadError('Native project unit dependency is unreadable');
            // A clear remains explicit in the session overlay, even when the saved slot was $.
            if (view && id === selected && record.attributes[8] === null && editsUnitContext(view, id)) {
                throw new ProjectUnitReadError('Native project unit context is unset');
            }
            const members = record.attributes[0];
            if (view && types && Array.isArray(members) && record.type.toUpperCase() === 'IFCUNITASSIGNMENT') {
                return { type: record.type, attributes: [neededMembers(store, view, members, types)] };
            }
            return record;
        };
        return { status: 'available', reason: null, value: extractProjectUnits(store.source, store.entityIndex, selected, read, types) };
    } catch (error) {
        if (error instanceof ProjectUnitReadError) return { status: 'unavailable', reason: error.message, value: null };
        console.warn('[project units] Native current unit context failed', error);
        return { status: 'unavailable', reason: 'Native current project units are unreadable', value: null };
    }
}
