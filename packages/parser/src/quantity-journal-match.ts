/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { QuantitySet } from '@ifc-lite/data';
import type { MetadataReadView } from './effective-metadata-record.js';
import type { CollectedQuantity, CollectedQuantitySet } from './quantity-collect.js';

// Existing concrete views expose canonical quantity claims; partial metadata
// providers retain their native-only contract. Export nomination is history-led.
export interface QuantityJournalView extends MetadataReadView {
    getMutationsForEntity?(entityId: number): readonly { type: string; entityId: number; psetName?: string; propName?: string }[];
    getMutations?(): readonly { type: string; entityId: number; psetName?: string; propName?: string }[];
    getQuantityMutation?(entityId: number, qsetName: string, quantityName: string): { unitRemoved?: boolean } | undefined;
    isQuantitySetDeleted?(entityId: number, qsetName: string): boolean;
    isSetRecordDeleted?(entityId: number, setId: number): boolean;
    getQuantitiesForEntity?(entityId: number, baseProvider: (id: number) => QuantitySet[], includeEmptyInstances?: boolean): QuantitySet[];
}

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
    const confirmed = () => lookup?.call(journal, entityId, setName, q.name)?.unitRemoved;
    const removed = q.unit === undefined && (original?.explicitUnitUnresolved ? confirmed()
        : original?.explicitUnit !== undefined && (!lookup || confirmed()));
    if (!removed && q.unit !== original?.explicitUnit) return undefined;
    return { ...(removed ? undefined : original), name: q.name, type: q.type, value: q.value };
}

/** Set names the journal deletes on one entity. History rows carry them; the views expose no direct query. */
export const journalRows = (journal: QuantityJournalView, entityId: number) =>
    journal.getMutationsForEntity?.(entityId) ?? journal.getMutations?.() ?? [];

export function deletedQuantitySets(
    journal: QuantityJournalView, entityId: number, rows = journalRows(journal, entityId),
): Set<string> {
    return new Set(rows.filter(row => row.entityId === entityId && row.type === 'DELETE_QUANTITY_SET'
        && typeof row.psetName === 'string' && (journal.isQuantitySetDeleted?.(entityId, row.psetName) ?? true))
        .map(row => row.psetName as string));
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
                        const member = { ...q, unit: q.explicitUnit };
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
