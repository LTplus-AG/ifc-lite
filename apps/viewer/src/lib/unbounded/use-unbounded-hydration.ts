/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useState } from 'react';
import { isUnboundedDataStore } from './unbounded-data-store.js';

/**
 * Hydrates the selected entity from OPFS + the raw File handle when the active
 * data store is an {@link UnboundedDataStore}, returning a revision counter
 * that triggers dependent memos in `PropertiesPanel` once data arrives.
 */
export function useUnboundedEntityHydration(
  dataStore: unknown,
  expressId: number | null | undefined,
): number {
  const [rev, setRev] = useState(0);
  useEffect(() => {
    if (!expressId || !isUnboundedDataStore(dataStore)) return;
    let cancelled = false;
    void dataStore.hydrateEntityAsync(expressId).then(
      () => { if (!cancelled) setRev((r) => r + 1); },
      () => { /* swallow-ok: failed hydration leaves selected entity unhydrated */ },
    );
    return () => { cancelled = true; };
  }, [dataStore, expressId]);
  return rev;
}
