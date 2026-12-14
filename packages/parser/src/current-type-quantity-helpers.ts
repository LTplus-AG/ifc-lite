/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from './columnar-parser.js';
import type { EffectiveEntityRecord } from './effective-entity-record.js';
import { effectiveMetadataRecord, type MetadataReadView } from './effective-metadata-record.js';
import { CurrentQuantityRefusal, refIds } from './current-type-relationships.js';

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
