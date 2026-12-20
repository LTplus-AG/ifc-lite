/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from './columnar-parser.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import type { EffectiveEntityRecord } from './effective-entity-record.js';
import {
    effectiveMetadataRecord, entityTypeMutation, retypedSourceType, viewNewEntity,
    type MetadataReadView,
} from './effective-metadata-record.js';
import { CurrentQuantityRefusal, refIds } from './current-type-relationships.js';

export type ViewTypeMutationMap = ReadonlyMap<number, { readonly newType: string }>;

/** Check indexed entity type without decoding source bytes unless the view edits,
 * creates or retypes `id`, or no indexed type is available. */
export function isQuantityOrUnreadable(
    store: IfcDataStore,
    id: number,
    view: MetadataReadView,
    retypes?: ViewTypeMutationMap,
): boolean {
    if (view.isDeleted(id)) return false;
    const edited = entityTypeMutation(view, id, retypes) !== undefined
        || Boolean(viewNewEntity(view, id))
        || view.getPositionalMutationsForEntity(id) !== null
        || view.getAttributeMutationsForEntity(id).length > 0;
    if (!edited) {
        const type = getEntityRefFromStore(store, id)?.type;
        if (type) return type.toUpperCase() === 'IFCELEMENTQUANTITY';
    }
    const record = effectiveMetadataRecord(store, id, view);
    if (record) return record.type.toUpperCase() === 'IFCELEMENTQUANTITY';
    const type = retypedSourceType(store, id, view);
    return !type || type.toUpperCase() === 'IFCELEMENTQUANTITY';
}

/** Call-scoped record memo shared within a single readCurrent invocation, so
 * unmemoized SOURCE_ONLY_VIEW reads decode each entity once without retaining
 * rows for the store's lifetime. */
export function createScopedMetadataReader(
    store: IfcDataStore,
    view: MetadataReadView,
): (id: number) => EffectiveEntityRecord | null {
    const cache = new Map<number, EffectiveEntityRecord | null>();
    return (id: number) => {
        if (cache.has(id)) return cache.get(id) ?? null;
        const record = effectiveMetadataRecord(store, id, view);
        cache.set(id, record);
        return record;
    };
}

// Only native reads have a revision-cached record lookup and tombstones.
// A missing live child must refuse the visit so the caller can retry flat.
export function nativeChildRefs(
    store: IfcDataStore,
    view: MetadataReadView,
    refs: unknown[],
    remaining: number,
    allowTokens = false,
    readRecord: (id: number) => EffectiveEntityRecord | null = id => effectiveMetadataRecord(store, id, view),
): number[] {
    const ids = refIds(refs, remaining, false, undefined, allowTokens);
    for (const id of new Set(ids)) {
        if (!view.isDeleted(id) && !readRecord(id)) {
            throw new CurrentQuantityRefusal('Native complex quantity child is unreadable');
        }
    }
    return ids;
}

const MAX_WARNED_READ_KEYS = 64;
const warnedReads = new WeakMap<IfcDataStore, WeakMap<MetadataReadView, {
    revision: number;
    source: IfcDataStore['source'];
    keys: Set<string>;
}>>();

function readFailureKey(error: unknown): string {
    try {
        return error instanceof Error ? `${error.name}:${error.message}` : String(error);
    } catch {
        // swallow-ok: hostile thrown values such as null-prototype objects cannot stringify and must not escape readCurrentSafely
        return 'unstringifiable-error';
    }
}

/** Log each distinct unexpected read failure once per store, view, revision, and source. */
export function warnTypeQuantityReadFailure(store: IfcDataStore, view: MetadataReadView, error: unknown): void {
    let byView = warnedReads.get(store);
    if (!byView) { byView = new WeakMap(); warnedReads.set(store, byView); }
    const revision = view.getMutationRevision();
    let entry = byView.get(view);
    if (!entry || entry.revision !== revision || entry.source !== store.source) {
        entry = { revision, source: store.source, keys: new Set() };
        byView.set(view, entry);
    }
    const key = readFailureKey(error);
    if (entry.keys.has(key) || entry.keys.size >= MAX_WARNED_READ_KEYS) return;
    entry.keys.add(key);
    console.warn('[type quantities] Native current quantity read failed', error);
}
