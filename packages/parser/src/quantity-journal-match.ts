/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { QuantitySet } from '@ifc-lite/data';
import type { MetadataReadView } from './effective-metadata-record.js';
import { missingMeasurements, type CollectedQuantity, type CollectedQuantitySet } from './quantity-collect.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

function isMissingQuantity(q: CollectedQuantity): boolean {
    return Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) === true || missingMeasurements.has(q);
}

function markMissingQuantity<T extends CollectedQuantity>(target: T): T {
    missingMeasurements.add(target);
    Object.defineProperty(target, MISSING_MEASUREMENT_SYMBOL, { value: true, enumerable: false, configurable: true });
    return target;
}

function copyMissingQuantity<T extends CollectedQuantity>(source: CollectedQuantity, target: T): T {
    return isMissingQuantity(source) ? markMissingQuantity(target) : target;
}

/** What a session's edit says of a quantity's unit. */
export interface QuantityUnitEdit { unit?: string; unitRemoved?: boolean }

interface QuantityJournalRow { type: string; entityId: number; psetName?: string; propName?: string; setGlobalId?: string; setExpressId?: number; newValue?: unknown }

// Existing concrete views expose canonical quantity claims; partial metadata
// providers retain their native-only contract. Export nomination is history-led.
export interface QuantityJournalView extends MetadataReadView {
    getMutationsForCurrentSets?(entityId: number): readonly QuantityJournalRow[];
    getMutationsForEntity?(entityId: number): readonly QuantityJournalRow[];
    getMutations?(): readonly QuantityJournalRow[];
    /** `includeReplaced`: also an edit that a set created again hides while the view has no reader (#14735). */
    getQuantityMutation?(entityId: number, qsetName: string, quantityName: string, options?: { includeReplaced?: boolean }): QuantityUnitEdit | undefined;
    isQuantitySetDeleted?(entityId: number, qsetName: string): boolean;
    getQuantitiesForEntity?(entityId: number, baseProvider: (id: number) => QuantitySet[], includeEmptyInstances?: boolean): QuantitySet[];
}

/** These readers take the sets from the file, and know that it has them where a view without a reader does not (#14735). */
const FROM_FILE = { includeReplaced: true } as const;

/** Apply a validated edit, or undefined when its unit neither matches the
 * native unit nor is a removal. A refused native unit has no journal symbol, so
 * only a confirmed removal distinguishes it from an unchanged unit. A resolved
 * unit reaches the journal base, so its absence is a removal when the view
 * cannot confirm one. */
export function applyQuantityEdit(
    original: CollectedQuantity | undefined, q: QuantitySet['quantities'][number],
    journal: QuantityJournalView, entityId: number, setName: string,
): CollectedQuantity | undefined {
    const lookup = journal.getQuantityMutation;
    const confirmed = () => lookup?.call(journal, entityId, setName, q.name, FROM_FILE)?.unitRemoved;
    const removed = q.unit === undefined && (original?.explicitUnitUnresolved ? confirmed()
        : original?.explicitUnit !== undefined && (!lookup || confirmed()));
    if (!removed && q.unit !== original?.explicitUnit) return undefined;
    const result: CollectedQuantity = { ...(removed ? undefined : original), name: q.name, type: q.type, value: q.value };
    return isMissingQuantity(q) ? markMissingQuantity(result) : result;
}

/**
 * Reads the edits of one entity set by set. The view keeps an edit by set and
 * member name, and applies it to the first of several sets of that name that
 * has the member; `qsets` are the entity's sets in that order.
 */
export function editsInSets(
    view: Pick<QuantityJournalView, 'getQuantityMutation'> | null | undefined, entityId: number, qsets: readonly QuantitySet[],
): (qset: QuantitySet, name: string) => QuantityUnitEdit | undefined {
    const owners = new Map<string, Map<string, QuantitySet>>();
    for (const qset of qsets) {
        let members = owners.get(qset.name);
        if (!members) owners.set(qset.name, members = new Map());
        for (const { name } of qset.quantities) if (!members.has(name)) members.set(name, qset);
    }
    return (qset, name) => (owners.get(qset.name)?.get(name) ?? qset) === qset ? view?.getQuantityMutation?.(entityId, qset.name, name, FROM_FILE) : undefined;
}

/** Set names the journal deletes on one entity. History rows carry them; the views expose no direct query. */
export const journalRows = (journal: QuantityJournalView, entityId: number) =>
    journal.getMutationsForCurrentSets?.(entityId) ?? journal.getMutationsForEntity?.(entityId) ?? journal.getMutations?.() ?? [];

/** The quantities a row edits. One that writes a whole set lists them as its value. */
const editedNames = (row: QuantityJournalRow): string[] => row.propName !== undefined ? [row.propName]
    : Array.isArray(row.newValue) ? row.newValue.map((member: { name?: unknown } | null) => member?.name).filter(name => typeof name === 'string') : [];

/** Names of the sets the session edits. A row stays when its edit is undone, so the view has to confirm it. */
export function editedQuantitySets(journal: QuantityJournalView, entityId: number, rows: readonly QuantityJournalRow[]): Set<string> {
    const edited = new Set<string>();
    for (const row of rows) {
        const name = row.psetName;
        if (row.entityId !== entityId || name === undefined || edited.has(name)
            || !['CREATE_QUANTITY', 'UPDATE_QUANTITY', 'DELETE_QUANTITY', 'DELETE_QUANTITY_SET'].includes(row.type)) continue;
        if (!journal.getQuantityMutation || journal.isQuantitySetDeleted?.(entityId, name)
            || editedNames(row).some(member => journal.getQuantityMutation?.(entityId, name, member, FROM_FILE))) edited.add(name);
    }
    return edited;
}

export function deletedQuantitySets(
    journal: QuantityJournalView, entityId: number, rows = journalRows(journal, entityId),
): Set<string> {
    return new Set(rows.filter(row => row.entityId === entityId && row.type === 'DELETE_QUANTITY_SET'
        && typeof row.psetName === 'string' && (journal.isQuantitySetDeleted?.(entityId, row.psetName) ?? true))
        .map(row => row.psetName as string));
}

/**
 * Whether the sets of one name say what the file says. An undone edit keeps its
 * row in the view, with the value and the unit of the file, and a set that is
 * not changed any more needs no identity to write it by (#15006).
 */
export function quantitySetsUnchanged(
    view: Pick<QuantityJournalView, 'getQuantityMutation' | 'isQuantitySetDeleted'>, entityId: number, name: string, base: readonly QuantitySet[], current: readonly QuantitySet[],
): boolean {
    // A deleted set may have no quantity to compare, and a view that cannot tell is not trusted.
    if (!view.getQuantityMutation || (view.isQuantitySetDeleted?.(entityId, name) ?? true)) return false;
    const members = (sets: readonly QuantitySet[]) => JSON.stringify(sets.filter(set => set.name === name && set.quantities.length)
        .map(set => [set.globalId ?? null, set.quantities.map(q => [q.name, q.type, q.value, q.unit ?? null, isMissingQuantity(q)])]));
    return members(base) === members(current)
        // A unit that cannot be read has no symbol to compare, so its removal shows in the edit only (#14672).
        // The undo of an edit also says "removed" of a quantity that never had a unit of its own.
        && !base.some(set => set.name === name && set.quantities.some(q => q.explicitUnitUnresolved && view.getQuantityMutation?.(entityId, name, q.name, FROM_FILE)?.unitRemoved));
}

/** Whether the session took one set off the entity by its GlobalId. Other sets of its name stay. */
export function detachedQuantitySets(entityId: number, rows: readonly QuantityJournalRow[]): (id: number, name: unknown, globalId: unknown) => boolean {
    const detached = rows.filter(row => row.entityId === entityId && row.type === 'DETACH_QUANTITY_SET');
    return (id, name, globalId) => detached.some(row => row.setExpressId !== undefined ? row.setExpressId === id : row.psetName === name && row.setGlobalId === globalId);
}

/** Match projected journal rows back to native collected quantities by identity first, then name order. */
export function createQuantityJournalIndex() {
    const nativeMembers = new WeakMap<object, CollectedQuantity>();
    return {
        toJournalSets(sets: readonly CollectedQuantitySet[]): QuantitySet[] {
            return sets.map(set => {
                const projected = {
                    name: set.name,
                    globalId: set.globalId,
                    quantities: set.quantities.map(q => {
                        const member = copyMissingQuantity(q, { ...q, unit: q.explicitUnit });
                        nativeMembers.set(member, q);
                        return member;
                    }),
                };
                if ('expressId' in set) Object.defineProperty(projected, 'expressId', { value: set.expressId });
                return projected;
            });
        },
        matchSet(native: CollectedQuantitySet | undefined, projected: readonly QuantitySet['quantities'][number][]) {
            if (!native) return () => undefined as CollectedQuantity | undefined;
            const queue = [...native.quantities];
            const claimed = new Set(projected
                .map(q => nativeMembers.get(q))
                .filter((member): member is CollectedQuantity => member !== undefined));
            return (q: QuantitySet['quantities'][number]): CollectedQuantity | undefined => {
                const direct = nativeMembers.get(q);
                const index = direct !== undefined
                    ? queue.indexOf(direct)
                    : queue.findIndex(candidate => candidate.name === q.name && !claimed.has(candidate));
                return index < 0 ? undefined : queue.splice(index, 1)[0];
            };
        },
    };
}
